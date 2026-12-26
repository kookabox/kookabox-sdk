"""The backend with a fake box: nothing here talks to KookaBox."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Any, cast

import pytest
from deepagents.backends.protocol import ExecuteResponse, FileDownloadResponse, FileUploadResponse
from kookabox import Box, CommandResult, KookaBoxError

from langchain_kookabox import KookaBoxSandbox
from langchain_kookabox._sandbox import _CHECK

OK = CommandResult(exit_code=0, stdout="", stderr="", timed_out=False)


class FakeBox:
    """Keeps files in a dict. `error` is raised for every file, and `result` answers every command."""

    id = "box1"

    def __init__(self, result: CommandResult = OK, error: KookaBoxError | None = None) -> None:
        self.result = result
        self.error = error
        self.saved: dict[str, bytes] = {}
        self.ran: list[tuple[str, int | None]] = []
        self.files = self

    def run(self, command: str, *, timeout_seconds: int | None = None) -> CommandResult:
        self.ran.append((command, timeout_seconds))
        return self.result

    def write(self, path: str, data: bytes) -> None:
        if self.error:
            raise self.error
        self.saved[path] = data

    def read_bytes(self, path: str) -> bytes:
        if self.error:
            raise self.error
        return self.saved[path]


def backend(box: FakeBox, **options: Any) -> KookaBoxSandbox:
    return KookaBoxSandbox(box=cast(Box, box), **options)


def says(stdout: str) -> CommandResult:
    return CommandResult(exit_code=0, stdout=stdout, stderr="", timed_out=False)


def test_has_the_boxs_id() -> None:
    assert backend(FakeBox()).id == "box1"


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        (CommandResult(0, "out\n", "", False), ExecuteResponse("out\n", 0, False)),
        (CommandResult(2, "", "bad\n", False), ExecuteResponse("<stderr>bad</stderr>", 2, False)),
        (CommandResult(1, "out", "bad", False), ExecuteResponse("out\n<stderr>bad</stderr>", 1, False)),
        (CommandResult(0, "out", "", False, truncated=True), ExecuteResponse("out", 0, True)),
        (CommandResult(124, "half", "", True), ExecuteResponse("Command timed out after 5 seconds\nhalf", 124, False)),
    ],
)
def test_gives_a_commands_result(result: CommandResult, expected: ExecuteResponse) -> None:
    assert backend(FakeBox(result)).execute("x", timeout=5) == expected


@pytest.mark.parametrize(("asked", "sent"), [(None, 300), (5, 5), (900, 900), (3600, 900), (0, 900)])
def test_keeps_the_time_within_what_the_api_takes(asked: int | None, sent: int) -> None:
    box = FakeBox()
    backend(box, timeout=300).execute("x", timeout=asked)
    assert box.ran == [("x", sent)]


def test_gives_a_command_900_seconds_by_default() -> None:
    box = FakeBox()
    backend(box).execute("x")
    assert box.ran == [("x", 900)]


def test_moves_files_in_order() -> None:
    sandbox = backend(FakeBox())
    assert sandbox.upload_files([("/a", b"1"), ("b", b"2"), ("/c", b"\xff")]) == [
        FileUploadResponse("/a"),
        FileUploadResponse("b", "invalid_path"),
        FileUploadResponse("/c"),
    ]
    assert sandbox.download_files(["/c", "b", "/a\0"]) == [
        FileDownloadResponse("/c", b"\xff"),
        FileDownloadResponse("b", error="invalid_path"),
        FileDownloadResponse("/a\0", error="invalid_path"),
    ]


@pytest.mark.parametrize(
    ("code", "status", "found", "expected"),
    [
        ("not_found", 404, "file_not_found\n", "file_not_found"),
        ("invalid_request", 400, "is_directory\n", "is_directory"),
        ("invalid_request", 400, "permission_denied\n", "permission_denied"),
        ("invalid_request", 400, "\n", "invalid_path"),
        ("upstream_error", 502, "permission_denied\n", "permission_denied"),
        ("connection_failed", 200, "permission_denied\n", "permission_denied"),
    ],
)
def test_says_what_is_wrong_with_a_path(code: str, status: int, found: str, expected: str) -> None:
    sandbox = backend(FakeBox(says(found), KookaBoxError(code, "x", status)))
    assert sandbox.download_files(["/a"]) == [FileDownloadResponse("/a", error=expected)]
    assert sandbox.upload_files([("/a", b"")]) == [FileUploadResponse("/a", expected)]


@pytest.mark.parametrize(
    ("code", "status"),
    [("not_found", 404), ("upstream_error", 502), ("connection_failed", 200), ("connection_failed", None), ("unauthorized", 401), ("payload_too_large", 413)],
)
def test_raises_what_is_not_about_the_path(code: str, status: int | None) -> None:
    error = KookaBoxError(code, "x", status)
    sandbox = backend(FakeBox(says("\n"), error))
    with pytest.raises(KookaBoxError) as read:
        sandbox.download_files(["/a"])
    with pytest.raises(KookaBoxError) as write:
        sandbox.upload_files([("/a", b"")])
    assert read.value is error and write.value is error


def check(path: Path | str, use: str) -> str:
    return subprocess.run([sys.executable, "-c", _CHECK, str(path), use], capture_output=True, text=True, check=True).stdout.strip()


def test_the_check_in_the_box(tmp_path: Path) -> None:
    file = tmp_path / "file"
    file.write_text("x")
    for use in ("read", "write"):
        assert check(tmp_path, use) == "is_directory"
        assert check(file, use) == ""
    assert check(tmp_path / "no" / "file", "read") == "file_not_found"
    assert check(tmp_path / "no" / "file", "write") == ""


@pytest.mark.skipif(sys.platform == "win32" or getattr(os, "geteuid", lambda: 0)() == 0, reason="needs Linux or macOS, and not root")
def test_the_check_sees_permissions(tmp_path: Path) -> None:
    secret = tmp_path / "secret"
    secret.write_text("x")
    secret.chmod(0)
    assert check(secret, "read") == "permission_denied"
    assert check(secret / "below", "read") == "invalid_path"
    closed = tmp_path / "closed"
    closed.mkdir(mode=0o500)
    assert check(closed / "new", "write") == "permission_denied"
    closed.chmod(0)
    assert check(closed / "file", "read") == check(closed / "file", "write") == "permission_denied"
