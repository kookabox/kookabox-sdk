from __future__ import annotations

import asyncio
import inspect
import time
from collections.abc import Callable
from contextlib import aclosing
from typing import Any, List, Literal
from urllib.parse import quote

from ._async_programs import AsyncBoxPrograms
from ._async_snapshots import AsyncSnapshot
from ._box import LIVE, BoxBase, command_body, command_timeout
from ._http import AsyncHttp, Data
from ._programs import LiveRun
from ._types import BoxData, CommandResult, NetworkDetails, NetworkMode, OnTimeout, SecretInfo, UploadedFile, fill, read


class AsyncBox(BoxBase):
    """A box, with its details as they were at the last call: `box.status`, `box.name` and so on. Use `kooka.boxes` to get one."""

    files: AsyncBoxFiles
    secrets: AsyncBoxSecrets
    programs: AsyncBoxPrograms
    """Programs that run in the background."""

    def __init__(self, http: AsyncHttp, data: dict[str, Any]) -> None:
        super().__init__(data)
        self._http = http
        self.files = AsyncBoxFiles(http, self._path)
        self.secrets = AsyncBoxSecrets(http, self._path)
        self.programs = AsyncBoxPrograms(http, self._path)

    async def _update(self, method: str, rest: str, body: dict[str, Any] | None = None) -> AsyncBox:
        fill(self, BoxData, await self._http.json(method, self._path + rest, body=body, timeout=120))
        return self

    async def run(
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
            return read(CommandResult, await self._http.json("POST", self._path + "/exec", body=body, timeout=command_timeout(timeout_seconds)))
        live = LiveRun(on_stdout, on_stderr)
        async with aclosing(self._http.lines("POST", self._path + "/exec", body={**body, **LIVE})) as lines:
            async for line in lines:
                for show, text in live.add(line):
                    shown = show(text)
                    if inspect.isawaitable(shown):
                        await shown
        return live.result()

    async def wait_for_repo(self, *, timeout_seconds: float = 600) -> AsyncBox:
        """Waits until the repo from `create()` is downloaded. Raises `repo_failed` when it can't be."""
        end = time.monotonic() + timeout_seconds
        while wait := self._repo_wait(end, timeout_seconds):
            await asyncio.sleep(wait)
            await self.refresh()
        return self

    async def wait_for_packages(self, *, timeout_seconds: float = 600) -> AsyncBox:
        """Waits until the packages from `create()` are installed. Raises `packages_failed` when they can't be."""
        end = time.monotonic() + timeout_seconds
        while wait := self._packages_wait(end, timeout_seconds):
            await asyncio.sleep(wait)
            await self.refresh()
        return self

    async def refresh(self) -> AsyncBox:
        """Reads the box's details again."""
        return await self._update("GET", "")

    async def start(self) -> AsyncBox:
        return await self._update("POST", "/start")

    async def stop(self) -> AsyncBox:
        """Ends the programs and keeps the files."""
        return await self._update("POST", "/stop")

    async def pause(self) -> AsyncBox:
        """Freezes the programs and saves them, so usually only disk costs: see `programs_saved`."""
        return await self._update("POST", "/pause")

    async def resume(self) -> AsyncBox:
        return await self._update("POST", "/resume")

    async def set_timeout(self, timeout_seconds: int, *, on_timeout: OnTimeout | None = None) -> AsyncBox:
        """Ends the box after this long, whatever it is doing. `on_timeout="delete"` also removes its files."""
        return await self._update("POST", "/timeout", {"timeout_seconds": timeout_seconds, "on_timeout": on_timeout})

    async def remove_timeout(self) -> AsyncBox:
        return await self._update("DELETE", "/timeout")

    async def set_delete_after_stop(self, seconds: int) -> AsyncBox:
        """Deletes the box and its files for good once it has been stopped for this long, from 3600. Starting it cancels that, and the next
        stop counts anew. If it is stopped now, the time starts now. A paused or sleeping box isn't stopped."""
        return await self._update("POST", "/delete-after-stop", {"delete_after_stopped_seconds": seconds})

    async def remove_delete_after_stop(self) -> AsyncBox:
        """A stopped box then stays until you delete it."""
        return await self._update("DELETE", "/delete-after-stop")

    async def set_sleep(self, sleep_after_seconds: int, *, wake_on_visit: bool | None = None) -> AsyncBox:
        """Puts the box to sleep after this long without use, from 60 seconds, or from 300 while visitors can wake it.

        `wake_on_visit` gives visitors of a preview link a Start button, and needs a start command."""
        return await self._update("POST", "/sleep", {"sleep_after_seconds": sleep_after_seconds, "wake_on_visit": wake_on_visit})

    async def remove_sleep(self) -> AsyncBox:
        return await self._update("DELETE", "/sleep")

    async def set_private_previews(self, on: bool) -> AsyncBox:
        """`True`: only people with the full link from `preview_url()` can open the box's preview links, on every port.

        `False`: anyone with a link can, and the key is forgotten. Names under your own domain are always open."""
        return await self._update("POST", "/preview-access", {"private": on})

    async def new_preview_key(self) -> AsyncBox:
        """Gives the box a new preview key. Every private link from before stops working. The previews must be private already."""
        return await self._update("POST", "/preview-access", {"new_key": True})

    async def set_network(self, mode: NetworkMode, allow: List[str] | None = None) -> AsyncBox:
        """Limits which websites the box can reach. It works at once, and ends connections that aren't allowed any more.

        mode: `open` for every website, `list` for only those in `allow`, `none` for no website. With a limit, databases and SSH don't work.
        allow: for `list`, up to 100: `api.example.com`, `*.example.com` for every name under it, or `packages` for the sites of npm, pip and apt.
            It replaces the whole list."""
        return await self._update("POST", "/network", {"mode": mode, "allow": allow})

    async def get_network(self) -> NetworkDetails:
        """Where the box can connect, and the last websites it was refused: what may be missing from your list."""
        return read(NetworkDetails, await self._http.json("GET", self._path + "/network", timeout=60))

    async def set_start_command(self, command: str) -> AsyncBox:
        """A command that runs each time the box starts."""
        return await self._update("POST", "/start-command", {"command": command})

    async def remove_start_command(self) -> AsyncBox:
        return await self._update("DELETE", "/start-command")

    async def restart_start_command(self) -> AsyncBox:
        return await self._update("POST", "/start-command/restart")

    async def start_command_output(self) -> str:
        """The last output of the start command."""
        return str((await self._http.json("GET", self._path + "/start-command/output", timeout=60))["output"])

    async def set_spend_limit(self, spend_limit: float) -> AsyncBox:
        """The most this box may cost in its whole life, in Australian dollars."""
        return await self._update("POST", "/spend-limit", {"spend_limit": spend_limit})

    async def remove_spend_limit(self) -> AsyncBox:
        return await self._update("DELETE", "/spend-limit")

    async def save_snapshot(self, *, name: str | None = None) -> AsyncSnapshot:
        """Saves the box's files, packages and settings, so that new boxes can start from them. It returns at once: `snapshot.wait()` until it is ready.

        A running box stands still meanwhile, then goes on. Secrets aren't saved, but a key that you wrote into a file is.

        name: a name for you to recognise the snapshot by."""
        return AsyncSnapshot(self._http, await self._http.json("POST", self._path + "/snapshots", body={"name": name}, timeout=120))

    async def copy(self, *, name: str | None = None) -> AsyncBox:
        """Makes a new box that is the same: files, packages, size, settings and secrets. This box can go on running, and stands still while its files are copied.

        Programs aren't copied: the start command runs in the copy, and you start the others there yourself. It can take a minute.

        name: a name for the copy. Without it, the name of this box with "-copy" after it."""
        return AsyncBox(self._http, await self._http.json("POST", self._path + "/copy", body={"name": name}, timeout=180))

    async def delete(self) -> None:
        """Deletes the box and every file in it, for good."""
        await self._http.json("DELETE", self._path, timeout=120)


class AsyncBoxFiles:
    def __init__(self, http: AsyncHttp, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/files"

    async def read(self, path: str) -> str:
        """Reads a text file in UTF-8. `path` is absolute, such as `/workspace/notes.txt`."""
        return (await self.read_bytes(path)).decode()

    async def read_bytes(self, path: str, *, format: Literal["tar"] | None = None) -> bytes:
        """`format="tar"`: a whole folder as a tar archive."""
        return (await self._http.send("GET", self._path, params={"path": path, "format": format}, timeout=None))[1]

    async def write(self, path: str, data: Data, *, format: Literal["tar"] | None = None) -> UploadedFile:
        """Writes a file, up to 100 MB. Makes missing folders, and replaces a file that is there.

        data: text, bytes, or a file opened with `open(..., "rb")`. With `format="tar"` it unpacks an archive into a folder."""
        return read(UploadedFile, await self._http.json("PUT", self._path, params={"path": path, "format": format}, data=data, timeout=None))


class AsyncBoxSecrets:
    """Environment variables for the programs in the box. Their values can't be read back."""

    def __init__(self, http: AsyncHttp, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/secrets"

    async def set(self, secrets: dict[str, str], *, protected_sites: dict[str, List[str]] | None = None) -> List[SecretInfo]:
        """Adds secrets, or replaces the ones with the same name. Returns the names of all of them.

        protected_sites: protects some of them: the sites each may go to. Programs in the box then get a stand-in, and the real value is put in
            on the way to those sites. Without it, a secret keeps the sites it has. An empty list turns protection off."""
        body: dict[str, Any] = {"secrets": secrets}
        if protected_sites is not None:
            body["protected_sites"] = protected_sites
        return [read(SecretInfo, s) for s in (await self._http.json("POST", self._path, body=body, timeout=60))["data"]]

    async def delete(self, name: str) -> None:
        await self._http.json("DELETE", self._path + "/" + quote(name, safe=""), timeout=60)

    async def list(self) -> List[SecretInfo]:
        return [read(SecretInfo, s) for s in (await self._http.json("GET", self._path, timeout=60))["data"]]
