from __future__ import annotations

import shlex
from typing import Literal, cast, get_args

from deepagents.backends.protocol import ExecuteResponse, FileDownloadResponse, FileOperationError, FileUploadResponse
from deepagents.backends.sandbox import BaseSandbox
from kookabox import Box, KookaBoxError

LONGEST = 900
"""The most seconds that KookaBox gives one command."""

# Says what is wrong with a path. Prints nothing when it finds no problem.
_CHECK = """
import os, sys
path, use = sys.argv[1:]
def problem():
    if os.path.isdir(path):
        return "is_directory"
    try:
        os.stat(path)
    except FileNotFoundError:
        if use == "read":
            return "file_not_found"
    except PermissionError:
        return "permission_denied"
    except OSError:
        return "invalid_path"
    if use == "read":
        return "" if os.access(path, os.R_OK) else "permission_denied"
    folder = os.path.dirname(path)
    while not os.path.exists(folder):
        folder = os.path.dirname(folder)
    return "" if os.access(folder, os.W_OK | os.X_OK) else "permission_denied"
print(problem())
"""


class KookaBoxSandbox(BaseSandbox):
    """A KookaBox box as the backend of a deep agent.

    The box stays yours: this class never stops or deletes it.
    """

    def __init__(self, *, box: Box, timeout: int = LONGEST) -> None:
        """timeout: stop a command after this many seconds when the agent gives no time itself. At most 900."""
        self._box = box
        self._timeout = timeout

    @property
    def id(self) -> str:
        return self._box.id

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        """Runs a shell command in `/workspace`, as the user `sandbox`.

        timeout: in seconds. 0, or more than 900, becomes 900. A command that takes longer is stopped, with exit code 124.
        """
        seconds = min((self._timeout if timeout is None else timeout) or LONGEST, LONGEST)
        result = self._box.run(command, timeout_seconds=seconds)
        parts = [f"Command timed out after {seconds} seconds"] if result.timed_out else []
        if result.stdout:
            parts.append(result.stdout)
        if result.stderr.strip():
            parts.append(f"<stderr>{result.stderr.strip()}</stderr>")
        return ExecuteResponse(output="\n".join(parts), exit_code=result.exit_code, truncated=bool(result.truncated))

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        """Writes files. Makes missing folders, and replaces files that are there."""
        responses = []
        for path, content in files:
            error: FileOperationError | None = None
            if _is_absolute(path):
                try:
                    self._box.files.write(path, content)
                except KookaBoxError as err:
                    error = self._path_error(err, path, "write")
            else:
                error = "invalid_path"
            responses.append(FileUploadResponse(path=path, error=error))
        return responses

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        responses = []
        for path in paths:
            content: bytes | None = None
            error: FileOperationError | None = None
            if _is_absolute(path):
                try:
                    content = self._box.files.read_bytes(path)
                except KookaBoxError as err:
                    error = self._path_error(err, path, "read")
            else:
                error = "invalid_path"
            responses.append(FileDownloadResponse(path=path, content=content, error=error))
        return responses

    def _path_error(self, err: KookaBoxError, path: str, use: Literal["read", "write"]) -> FileOperationError:
        """What is wrong with the path. Raises `err` when the path isn't the problem.

        One API code can mean several things: `not_found` is a missing file or a missing box, and a file that may not be
        read ends the answer halfway. So this looks in the box.
        """
        halfway = err.code == "connection_failed" and err.status == 200
        if err.code not in ("invalid_request", "not_found", "upstream_error") and not halfway:
            raise err
        found = self._box.run(f"python3 -c {shlex.quote(_CHECK)} {shlex.quote(path)} {use}").stdout.strip()
        if found in get_args(FileOperationError):
            return cast(FileOperationError, found)
        if err.code == "invalid_request":
            return "invalid_path"  # Such as a path with `..` or through a symlink, which the API refuses.
        raise err


def _is_absolute(path: str) -> bool:
    return path.startswith("/") and "\0" not in path
