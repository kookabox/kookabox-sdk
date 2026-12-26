from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import Any, List, Literal
from urllib.parse import quote

from ._errors import KookaBoxError
from ._http import AsyncHttp
from ._programs import ProgramBase, Reading, Signal, input_calls, input_wait
from ._types import ProgramData, ProgramOutput, fill


class AsyncProgram(ProgramBase):
    """A program in the background, with its details as they were at the last call: `program.status`, `program.exit_code` and so on.
    Use `box.programs` to get one."""

    def __init__(self, http: AsyncHttp, programs_path: str, data: dict[str, Any]) -> None:
        super().__init__(programs_path, data)
        self._http = http
        self._writing = asyncio.Lock()

    async def refresh(self) -> AsyncProgram:
        """Reads the program's details again."""
        fill(self, ProgramData, await self._http.json("GET", self._path, timeout=60))
        return self

    async def output(self, *, follow: bool = True, cursor: str | None = None) -> AsyncGenerator[ProgramOutput, None]:
        """The output, piece by piece: what is kept, and then what comes, until the program ends. A lost connection is picked up where it was.
        In the async client: `async for part in program.output()`, without `await`.

        We keep the last 2 MB of each program.
        follow: `False` stops after what is there now.
        cursor: goes on after an earlier piece.
        """
        reading = Reading(cursor, follow)
        while not reading.done:
            lost = None
            try:
                async with aclosing(self._http.lines("GET", self._path + "/output", params=reading.begin())) as lines:
                    async for line in lines:
                        if part := reading.part(line):
                            yield part
            except KookaBoxError as err:
                lost = err
            if wait := reading.after(lost):
                await asyncio.sleep(wait)
        for part in reading.rest():
            yield part

    async def write(self, data: str | bytes) -> None:
        """Sends input to a program that was started with `stdin=True`. Returns when the program can read it."""
        async with self._writing:
            for body in input_calls(data):
                await self._input(body)

    async def close_input(self) -> None:
        """The program sees the end of its input."""
        async with self._writing:
            await self._input({"close": True})

    async def _input(self, body: dict[str, Any]) -> None:
        end = time.monotonic() + 30
        while True:
            try:
                await self._http.json("POST", self._path + "/input", body=body, timeout=60)
                return
            except KookaBoxError as err:
                wait = input_wait(err, end)
            await asyncio.sleep(wait)

    async def stop(self, signal: Signal | None = None) -> AsyncProgram:
        """Asks the program, and everything it started, to end.

        signal: `TERM` (default) forces it after 10 seconds, so `status` can still be `running` here: use `wait()`.
            `INT` is like Ctrl+C, and many programs ignore it. `KILL` ends it at once.
        """
        fill(self, ProgramData, await self._http.json("POST", self._path + "/stop", body={"signal": signal}, timeout=90))
        return self

    async def wait(self, *, timeout_seconds: float | None = None) -> AsyncProgram:
        """Waits until the program has ended, however long that takes. With `timeout_seconds` it raises `timeout` after that, and the program goes on."""
        end = None if timeout_seconds is None else time.monotonic() + timeout_seconds
        wait = 0.0
        while wait := (await self.refresh())._end_wait(wait, end, timeout_seconds):
            await asyncio.sleep(wait)
        return self


class AsyncBoxPrograms:
    """Programs that run in the background."""

    def __init__(self, http: AsyncHttp, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/programs"

    async def start(
        self, command: str, *, cwd: str | None = None, user: Literal["sandbox", "root"] | None = None, env: dict[str, str] | None = None, stdin: bool | None = None,
        timeout_seconds: int | None = None,
    ) -> AsyncProgram:
        """Starts a program in the background and returns at once. It runs until it ends, you stop it, or the box stops or falls asleep.
        A quiet program doesn't keep a box awake.

        command: we keep it and show it, so never put keys in it.
        cwd: the folder to run in. Default: `/workspace`.
        user: default `sandbox`.
        env: environment variables for this program only. They win over the box's secrets of the same name. We don't keep them.
        stdin: let it take input later, with `write()`. Without it, the program sees the end of its input at once.
        timeout_seconds: end the program after this long, up to 24 hours. No limit unless you set one.
        """
        body = {"command": command, "cwd": cwd, "user": user, "env": env, "stdin": stdin, "timeout_seconds": timeout_seconds}
        return AsyncProgram(self._http, self._path, await self._http.json("POST", self._path, body=body, timeout=120))

    async def get(self, id: str) -> AsyncProgram:
        return AsyncProgram(self._http, self._path, await self._http.json("GET", self._path + "/" + quote(id, safe=""), timeout=60))

    async def list(self) -> List[AsyncProgram]:
        """The programs that run, and the last ones that ended. It works while the box is off, too."""
        return [AsyncProgram(self._http, self._path, p) for p in (await self._http.json("GET", self._path, timeout=60))["data"]]
