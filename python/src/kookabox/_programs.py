from __future__ import annotations

import base64
import codecs
import time
from collections.abc import Callable, Generator, Iterator, Sequence
from typing import Any, List, Literal
from urllib.parse import quote

from ._errors import KookaBoxError
from ._http import Http
from ._types import CommandResult, ProgramData, ProgramOutput, fill

Stream = Literal["stdout", "stderr"]
Signal = Literal["TERM", "INT", "KILL"]
STREAMS: Sequence[Stream] = ("stdout", "stderr")

MOST_INPUT = 256 * 1024
"""How much input fits in one call."""
MOST_KEPT = 4 * 1024 * 1024
"""As much as a normal answer has of each stream."""
TRIES = 6
"""So many times in a row the output may be lost before the caller hears of it."""


def _decoders() -> dict[Stream, codecs.IncrementalDecoder]:
    # A letter can come in two pieces.
    return {stream: codecs.getincrementaldecoder("utf-8")("replace") for stream in STREAMS}


class LiveRun:
    """A command whose output is shown while it runs."""

    def __init__(self, on_stdout: Callable[[str], object] | None, on_stderr: Callable[[str], object] | None) -> None:
        self._show = {"stdout": on_stdout, "stderr": on_stderr}
        self._decoders = _decoders()
        self._kept = {"stdout": bytearray(), "stderr": bytearray()}
        self._cut = False
        self._end: dict[str, Any] | None = None

    def add(self, line: dict[str, Any]) -> list[tuple[Callable[[str], object], str]]:
        """Which functions to call now, and with what."""
        if line["type"] == "end":
            self._end = line
            return self._calls({stream: d.decode(b"", True) for stream, d in self._decoders.items()})
        for stream in STREAMS:
            if line["type"] == stream:
                data = base64.b64decode(line.get("data", ""))
                room = MOST_KEPT - len(self._kept[stream])
                self._cut = self._cut or len(data) > room
                self._kept[stream] += data[:room]
                return self._calls({stream: self._decoders[stream].decode(data)})
        return []

    def _calls(self, texts: dict[Stream, str]) -> list[tuple[Callable[[str], object], str]]:
        return [(show, text) for stream, text in texts.items() if text and (show := self._show[stream])]

    def result(self) -> CommandResult:
        if self._end is None:
            raise KookaBoxError("connection_failed", "The connection to the box was lost, and the command was stopped.", 200)
        out, err = (bytes(self._kept[stream]).decode("utf-8", "replace") for stream in STREAMS)
        return CommandResult(self._end["exit_code"], out, err, self._end["ended_by"] == "time_limit", True if self._cut else None)


class Reading:
    """Someone who reads a program's output: where they are, and when to try again."""

    def __init__(self, cursor: str | None, follow: bool) -> None:
        self._cursor = cursor
        self._follow = follow
        self._decoders = _decoders()
        self._skipped = 0
        self._lost = 0
        self.done = False

    def begin(self) -> dict[str, str | None]:
        """The question to ask now."""
        self._began = time.monotonic()
        self._last: str | None = None
        self._moved = False
        return {"cursor": self._cursor, "follow": "true" if self._follow else None, "encoding": "base64"}

    def part(self, line: dict[str, Any]) -> ProgramOutput | None:
        self._last = line["type"]
        self._cursor = line.get("cursor") or self._cursor
        if self._last == "skipped":
            self._skipped += line.get("bytes", 0)
        for stream in STREAMS:
            if self._last == stream:
                self._moved = True
                data = base64.b64decode(line.get("data", ""))
                return self._output(stream, self._decoders[stream].decode(data), data)
        return None

    def _output(self, stream: Stream, text: str, data: bytes) -> ProgramOutput:
        skipped, self._skipped = self._skipped, 0
        return ProgramOutput(stream, text, data, self._cursor or "", skipped)

    def after(self, err: KookaBoxError | None) -> float:
        """How many seconds to wait before asking again, unless it is done now. Raises when there is no use in it."""
        if err and not (err.code in ("connection_failed", "timeout") or err.status in (502, 503)):
            raise err
        if not err and (self._last == "end" or (self._last == "more" and not self._follow)):
            self.done = True
            return 0
        # "more" also comes after 15 minutes. Without an end, the connection was lost.
        fine = self._last is not None and (self._moved or time.monotonic() - self._began > 5)
        self._lost = 0 if fine else self._lost + 1
        if self._lost >= TRIES:
            raise err or KookaBoxError("connection_failed", "The connection to KookaBox was lost during the output.")
        return 0 if fine and self._last == "more" and not err else min(0.5 * 2**self._lost, 8)

    def rest(self) -> list[ProgramOutput]:
        """Half a letter, at the very end."""
        texts = [(stream, d.decode(b"", True)) for stream, d in self._decoders.items()]
        return [self._output(stream, text, b"") for stream, text in texts if text or self._skipped]


def input_calls(data: str | bytes) -> Iterator[dict[str, Any]]:
    raw = data.encode() if isinstance(data, str) else bytes(data)
    for at in range(0, len(raw), MOST_INPUT):
        yield {"data": base64.b64encode(raw[at : at + MOST_INPUT]).decode(), "encoding": "base64"}


def input_wait(err: KookaBoxError, end: float) -> float:
    """The program hasn't read its earlier input yet, and nothing of this call was taken. Raises any other error."""
    if err.code != "input_full" or time.monotonic() >= end:
        raise err
    return 1


class ProgramBase(ProgramData):
    """What `Program` and `AsyncProgram` have in common."""

    def __init__(self, programs_path: str, data: dict[str, Any]) -> None:
        fill(self, ProgramData, data)
        self._path = programs_path + "/" + quote(self.id, safe="")

    def __repr__(self) -> str:
        return f"<{type(self).__name__} {self.id} {self.status}>"

    def _end_wait(self, waited: float, end: float | None, timeout_seconds: float | None) -> float:
        """How many seconds until the next look. 0 when it has ended."""
        if self.status == "ended":
            return 0
        left = 5.0 if end is None else end - time.monotonic()
        if left <= 0:
            raise KookaBoxError("timeout", f"The program didn't end within {timeout_seconds:g} seconds. It still runs.")
        return min(waited * 1.5 or 0.25, left, 5)


class Program(ProgramBase):
    """A program in the background, with its details as they were at the last call: `program.status`, `program.exit_code` and so on.
    Use `box.programs` to get one."""

    def __init__(self, http: Http, programs_path: str, data: dict[str, Any]) -> None:
        super().__init__(programs_path, data)
        self._http = http

    def refresh(self) -> Program:
        """Reads the program's details again."""
        fill(self, ProgramData, self._http.json("GET", self._path, timeout=60))
        return self

    def output(self, *, follow: bool = True, cursor: str | None = None) -> Generator[ProgramOutput, None, None]:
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
                for line in self._http.lines("GET", self._path + "/output", params=reading.begin()):
                    if part := reading.part(line):
                        yield part
            except KookaBoxError as err:
                lost = err
            if wait := reading.after(lost):
                time.sleep(wait)
        yield from reading.rest()

    def write(self, data: str | bytes) -> None:
        """Sends input to a program that was started with `stdin=True`. Returns when the program can read it."""
        for body in input_calls(data):
            self._input(body)

    def close_input(self) -> None:
        """The program sees the end of its input."""
        self._input({"close": True})

    def _input(self, body: dict[str, Any]) -> None:
        end = time.monotonic() + 30
        while True:
            try:
                self._http.json("POST", self._path + "/input", body=body, timeout=60)
                return
            except KookaBoxError as err:
                wait = input_wait(err, end)
            time.sleep(wait)

    def stop(self, signal: Signal | None = None) -> Program:
        """Asks the program, and everything it started, to end.

        signal: `TERM` (default) forces it after 10 seconds, so `status` can still be `running` here: use `wait()`.
            `INT` is like Ctrl+C, and many programs ignore it. `KILL` ends it at once.
        """
        fill(self, ProgramData, self._http.json("POST", self._path + "/stop", body={"signal": signal}, timeout=90))
        return self

    def wait(self, *, timeout_seconds: float | None = None) -> Program:
        """Waits until the program has ended, however long that takes. With `timeout_seconds` it raises `timeout` after that, and the program goes on."""
        end = None if timeout_seconds is None else time.monotonic() + timeout_seconds
        wait = 0.0
        while wait := self.refresh()._end_wait(wait, end, timeout_seconds):
            time.sleep(wait)
        return self


class BoxPrograms:
    """Programs that run in the background."""

    def __init__(self, http: Http, box_path: str) -> None:
        self._http = http
        self._path = box_path + "/programs"

    def start(
        self, command: str, *, cwd: str | None = None, user: Literal["sandbox", "root"] | None = None, env: dict[str, str] | None = None, stdin: bool | None = None,
        timeout_seconds: int | None = None,
    ) -> Program:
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
        return Program(self._http, self._path, self._http.json("POST", self._path, body=body, timeout=120))

    def get(self, id: str) -> Program:
        return Program(self._http, self._path, self._http.json("GET", self._path + "/" + quote(id, safe=""), timeout=60))

    def list(self) -> List[Program]:
        """The programs that run, and the last ones that ended. It works while the box is off, too."""
        return [Program(self._http, self._path, p) for p in self._http.json("GET", self._path, timeout=60)["data"]]
