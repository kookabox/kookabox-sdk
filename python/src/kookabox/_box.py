from __future__ import annotations

import time
from collections.abc import Callable
from contextlib import closing
from typing import Any, List, Literal
from urllib.parse import quote

from ._errors import KookaBoxError
from ._http import Data, Http
from ._programs import BoxPrograms, LiveRun
from ._snapshots import Snapshot
from ._types import BoxData, CommandResult, NetworkDetails, NetworkMode, OnTimeout, SecretInfo, UploadedFile, fill, read


class BoxBase(BoxData):
    """What `Box` and `AsyncBox` have in common: everything that needs no call."""

    def __init__(self, data: dict[str, Any]) -> None:
        fill(self, BoxData, data)
        self._path = "/v1/boxes/" + quote(self.id, safe="")

    def __repr__(self) -> str:
        return f"<{type(self).__name__} {self.id} {self.name!r} {self.status}>"

    def preview_url(self, port: int) -> str:
        """The public address of a web server in the box. Anyone with the link can open it. The server must listen on 0.0.0.0.

        With private previews the link has the secret key in it, so send it only to people who may see the app."""
        if not isinstance(port, int) or not 1 <= port <= 65535:
            raise KookaBoxError("invalid_options", "A port is a whole number from 1 to 65535.")
        return self.preview_url_template.replace("{port}", str(port)) + (f"?kookabox_key={self.preview_key}" if self.preview_key else "")

    def _packages_wait(self, end: float, timeout_seconds: float) -> float:
        """How many seconds until the next look at the packages. 0 when they are there."""
        if self.packages and self.packages.status == "installing":
            left = end - time.monotonic()
            if left <= 0:
                raise KookaBoxError("timeout", f"The packages weren't installed within {timeout_seconds:g} seconds.")
            return min(2, left)
        if self.packages and self.packages.status == "failed":
            raise KookaBoxError("packages_failed", self.packages.error or "The packages couldn't be installed.")
        return 0

    def _repo_wait(self, end: float, timeout_seconds: float) -> float:
        """The same for the repo."""
        if self.repo and self.repo.status == "downloading":
            left = end - time.monotonic()
            if left <= 0:
                raise KookaBoxError("timeout", f"The repo wasn't downloaded within {timeout_seconds:g} seconds.")
            return min(2, left)
        if self.repo and self.repo.status == "failed":
            raise KookaBoxError("repo_failed", self.repo.error or "The repo couldn't be downloaded.")
        return 0


def command_body(command: str, cwd: str | None, timeout_seconds: int | None, user: str | None, env: dict[str, str] | None) -> dict[str, Any]:
    return {"command": command, "cwd": cwd, "timeout_seconds": timeout_seconds, "user": user, "env": env}


LIVE = {"stream": True, "encoding": "base64"}


def command_timeout(timeout_seconds: int | None) -> float:
    # The API stops the command. The longer time here is for when no answer comes at all.
    return (timeout_seconds or 60) + 60


class Box(BoxBase):
    """A box, with its details as they were at the last call: `box.status`, `box.name` and so on. Use `kooka.boxes` to get one."""

    files: BoxFiles
    secrets: BoxSecrets
    programs: BoxPrograms
    """Programs that run in the background."""

    def __init__(self, http: Http, data: dict[str, Any]) -> None:
        super().__init__(data)
        self._http = http
        self.files = BoxFiles(http, self._path)
        self.secrets = BoxSecrets(http, self._path)
        self.programs = BoxPrograms(http, self._path)

    def _update(self, method: str, rest: str, body: dict[str, Any] | None = None) -> Box:
        fill(self, BoxData, self._http.json(method, self._path + rest, body=body, timeout=120))
        return self

    def run(
        self, command: str, *, cwd: str | None = None, timeout_seconds: int | None = None, user: Literal["sandbox", "root"] | None = None,
        env: dict[str, str] | None = None, on_stdout: Callable[[str], object] | None = None, on_stderr: Callable[[str], object] | None = None,
    ) -> CommandResult:
        """Runs a shell command and waits until it is done. It doesn't raise when the command fails: look at `exit_code`.

        cwd: the folder to run in. Default: `/workspace`.
        timeout_seconds: stop the command after this long, up to 900. Default: 60.
        user: default `sandbox`.
        env: environment variables for this command only. They win over the box's secrets of the same name. We don't keep them.
        on_stdout, on_stderr: called with the output while the command runs. The command waits when your function is slow. With the async client it can be async.
        """
        body = command_body(command, cwd, timeout_seconds, user, env)
        if on_stdout is None and on_stderr is None:
            return read(CommandResult, self._http.json("POST", self._path + "/exec", body=body, timeout=command_timeout(timeout_seconds)))
        live = LiveRun(on_stdout, on_stderr)
        with closing(self._http.lines("POST", self._path + "/exec", body={**body, **LIVE})) as lines:
            for line in lines:
                for show, text in live.add(line):
                    show(text)
        return live.result()

    def wait_for_repo(self, *, timeout_seconds: float = 600) -> Box:
        """Waits until the repo from `create()` is downloaded. Raises `repo_failed` when it can't be."""
        end = time.monotonic() + timeout_seconds
        while wait := self._repo_wait(end, timeout_seconds):
            time.sleep(wait)
            self.refresh()
        return self

    def wait_for_packages(self, *, timeout_seconds: float = 600) -> Box:
        """Waits until the packages from `create()` are installed. Raises `packages_failed` when they can't be."""
        end = time.monotonic() + timeout_seconds
        while wait := self._packages_wait(end, timeout_seconds):
            time.sleep(wait)
            self.refresh()
        return self

    def refresh(self) -> Box:
        """Reads the box's details again."""
        return self._update("GET", "")

    def start(self) -> Box:
        return self._update("POST", "/start")

    def stop(self) -> Box:
        """Ends the programs and keeps the files."""
        return self._update("POST", "/stop")

    def pause(self) -> Box:
        """Freezes the programs and saves them, so usually only disk costs: see `programs_saved`."""
        return self._update("POST", "/pause")

    def resume(self) -> Box:
        return self._update("POST", "/resume")

    def set_timeout(self, timeout_seconds: int, *, on_timeout: OnTimeout | None = None) -> Box:
        """Ends the box after this long, whatever it is doing. `on_timeout="delete"` also removes its files."""
        return self._update("POST", "/timeout", {"timeout_seconds": timeout_seconds, "on_timeout": on_timeout})

    def remove_timeout(self) -> Box:
        return self._update("DELETE", "/timeout")

    def set_delete_after_stop(self, seconds: int) -> Box:
        """Deletes the box and its files for good once it has been stopped for this long, from 3600. Starting it cancels that, and the next
        stop counts anew. If it is stopped now, the time starts now. A paused or sleeping box isn't stopped."""
        return self._update("POST", "/delete-after-stop", {"delete_after_stopped_seconds": seconds})

    def remove_delete_after_stop(self) -> Box:
        """A stopped box then stays until you delete it."""
        return self._update("DELETE", "/delete-after-stop")

    def set_sleep(self, sleep_after_seconds: int, *, wake_on_visit: bool | None = None) -> Box:
        """Puts the box to sleep after this long without use, from 60 seconds, or from 300 while visitors can wake it.

        `wake_on_visit` gives visitors of a preview link a Start button, and needs a start command."""
        return self._update("POST", "/sleep", {"sleep_after_seconds": sleep_after_seconds, "wake_on_visit": wake_on_visit})

    def remove_sleep(self) -> Box:
        return self._update("DELETE", "/sleep")

    def set_private_previews(self, on: bool) -> Box:
        """`True`: only people with the full link from `preview_url()` can open the box's preview links, on every port.

        `False`: anyone with a link can, and the key is forgotten. Names under your own domain are always open."""
        return self._update("POST", "/preview-access", {"private": on})

    def new_preview_key(self) -> Box:
        """Gives the box a new preview key. Every private link from before stops working. The previews must be private already."""
        return self._update("POST", "/preview-access", {"new_key": True})

    def set_network(self, mode: NetworkMode, allow: List[str] | None = None) -> Box:
        """Limits which websites the box can reach. It works at once, and ends connections that aren't allowed any more.

        mode: `open` for every website, `list` for only those in `allow`, `none` for no website. With a limit, databases and SSH don't work.
        allow: for `list`, up to 100: `api.example.com`, `*.example.com` for every name under it, or `packages` for the sites of npm, pip and apt.
            It replaces the whole list."""
        return self._update("POST", "/network", {"mode": mode, "allow": allow})

    def get_network(self) -> NetworkDetails:
        """Where the box can connect, and the last websites it was refused: what may be missing from your list."""
        return read(NetworkDetails, self._http.json("GET", self._path + "/network", timeout=60))

    def set_start_command(self, command: str) -> Box:
        """A command that runs each time the box starts."""
        return self._update("POST", "/start-command", {"command": command})

    def remove_start_command(self) -> Box:
        return self._update("DELETE", "/start-command")

    def restart_start_command(self) -> Box:
        return self._update("POST", "/start-command/restart")

    def start_command_output(self) -> str:
        """The last output of the start command."""
        return str(self._http.json("GET", self._path + "/start-command/output", timeout=60)["output"])

    def set_spend_limit(self, spend_limit: float) -> Box:
        """The most this box may cost in its whole life, in Australian dollars."""
        return self._update("POST", "/spend-limit", {"spend_limit": spend_limit})

    def remove_spend_limit(self) -> Box:
        return self._update("DELETE", "/spend-limit")

    def save_snapshot(self, *, name: str | None = None) -> Snapshot:
        """Saves the box's files, packages and settings, so that new boxes can start from them. It returns at once: `snapshot.wait()` until it is ready.

        A running box stands still meanwhile, then goes on. Secrets aren't saved, but a key that you wrote into a file is.

        name: a name for you to recognise the snapshot by."""
        return Snapshot(self._http, self._http.json("POST", self._path + "/snapshots", body={"name": name}, timeout=120))

    def copy(self, *, name: str | None = None) -> Box:
        """Makes a new box that is the same: files, packages, size, settings and secrets. This box can go on running, and stands still while its files are copied.

        Programs aren't copied: the start command runs in the copy, and you start the others there yourself. It can take a minute.

        name: a name for the copy. Without it, the name of this box with "-copy" after it."""
        return Box(self._http, self._http.json("POST", self._path + "/copy", body={"name": name}, timeout=180))

    def delete(self) -> None:
        """Deletes the box and every file in it, for good."""
        self._http.json("DELETE", self._path, timeout=120)


class BoxFiles:
    def __init__(self, http: Http, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/files"

    def read(self, path: str) -> str:
        """Reads a text file in UTF-8. `path` is absolute, such as `/workspace/notes.txt`."""
        return self.read_bytes(path).decode()

    def read_bytes(self, path: str, *, format: Literal["tar"] | None = None) -> bytes:
        """`format="tar"`: a whole folder as a tar archive."""
        return self._http.send("GET", self._path, params={"path": path, "format": format}, timeout=None)[1]

    def write(self, path: str, data: Data, *, format: Literal["tar"] | None = None) -> UploadedFile:
        """Writes a file, up to 100 MB. Makes missing folders, and replaces a file that is there.

        data: text, bytes, or a file opened with `open(..., "rb")`. With `format="tar"` it unpacks an archive into a folder."""
        return read(UploadedFile, self._http.json("PUT", self._path, params={"path": path, "format": format}, data=data, timeout=None))


class BoxSecrets:
    """Environment variables for the programs in the box. Their values can't be read back."""

    def __init__(self, http: Http, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/secrets"

    def set(self, secrets: dict[str, str], *, protected_sites: dict[str, List[str]] | None = None) -> List[SecretInfo]:
        """Adds secrets, or replaces the ones with the same name. Returns the names of all of them.

        protected_sites: protects some of them: the sites each may go to. Programs in the box then get a stand-in, and the real value is put in
            on the way to those sites. Without it, a secret keeps the sites it has. An empty list turns protection off."""
        body: dict[str, Any] = {"secrets": secrets}
        if protected_sites is not None:
            body["protected_sites"] = protected_sites
        return [read(SecretInfo, s) for s in self._http.json("POST", self._path, body=body, timeout=60)["data"]]

    def delete(self, name: str) -> None:
        self._http.json("DELETE", self._path + "/" + quote(name, safe=""), timeout=60)

    def list(self) -> List[SecretInfo]:
        return [read(SecretInfo, s) for s in self._http.json("GET", self._path, timeout=60)["data"]]
