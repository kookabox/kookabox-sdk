from __future__ import annotations

import asyncio
import io
import json as jsonlib
import os
import stat
import time
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Generator, Iterator
from typing import IO, Any, Union

import httpx

from ._errors import KookaBoxError
from ._version import __version__

Data = Union[str, bytes, bytearray, IO[bytes]]

TRIES = 3
LONGEST_WAIT = 30.0
"""Longer than this isn't waited for: the caller gets the error."""
STILL_BUSY = 180.0
"""How long to ask again while the API still works on the first request."""
QUIET = 60.0
"""A live answer sends something at least every 20 seconds. After this long without anything, the connection is lost."""
PART = 65536
FILES = 900.0
"""A big file takes long, so files have no `timeout`. This is how long nothing at all may arrive."""


class _HttpBase:
    """What the two clients have in common: everything but the sending and the waiting."""

    def __init__(self, key: str, base: str) -> None:
        # Not an attribute with a readable value, so that logging a client or a box never shows the key.
        self._headers: Callable[[], dict[str, str]] = lambda: {"authorization": "Bearer " + key, "user-agent": "kookabox-python/" + __version__}
        self._base = base

    def _call(self, method: str, path: str, timeout: float | None, body: dict[str, Any] | None, params: dict[str, str | None] | None, data: Data | None, once: str | None = None) -> _Call:
        return _Call(method, self._base + path, self._headers(), timeout, body, params, data, once)


class Http(_HttpBase):
    def __init__(self, key: str, base: str, client: httpx.Client | None) -> None:
        super().__init__(key, base)
        self._ours = client is None
        self._client = client or httpx.Client()

    def close(self) -> None:
        if self._ours:
            self._client.close()

    def json(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None, once: str | None = None) -> Any:
        return _read_json(*self.send(method, path, timeout=timeout, body=body, params=params, data=data, once=once))

    def send(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None, once: str | None = None) -> tuple[int, bytes]:
        call = self._call(method, path, timeout, body, params, data, once)
        while True:
            res: httpx.Response | None = None
            try:
                with self._client.stream(content=call.content.parts() if isinstance(call.content, _File) else call.content, **call.options) as res:
                    answer = _Answer(timeout)
                    for part in res.iter_bytes():
                        answer.add(part)
            except httpx.TransportError as err:
                wait = call.after_failure(err, res)
            else:
                if res.is_success:
                    return res.status_code, answer.whole()
                wait = call.after_error(res, answer.whole())
            time.sleep(wait)

    def lines(self, method: str, path: str, *, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None) -> Generator[dict[str, Any], None, None]:
        """An answer with one JSON object per line, as they come. It raises when the connection is lost, but an answer can also just stop:
        only the last line tells that it is complete."""
        call = self._call(method, path, QUIET, body, params, None)
        while True:
            res: httpx.Response | None = None
            try:
                with self._client.stream(content=call.content if isinstance(call.content, bytes) else None, **call.options) as res:
                    if res.is_success:
                        lines = _Lines(res.status_code)
                        for part in res.iter_bytes():
                            yield from lines.add(part)
                        return
                    wait = call.after_error(res, res.read())
            except httpx.TransportError as err:
                raise _lost(err, res) from err
            time.sleep(wait)


class AsyncHttp(_HttpBase):
    def __init__(self, key: str, base: str, client: httpx.AsyncClient | None) -> None:
        super().__init__(key, base)
        self._ours = client is None
        self._client = client or httpx.AsyncClient()

    async def close(self) -> None:
        if self._ours:
            await self._client.aclose()

    async def json(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None, once: str | None = None) -> Any:
        return _read_json(*await self.send(method, path, timeout=timeout, body=body, params=params, data=data, once=once))

    async def send(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None, once: str | None = None) -> tuple[int, bytes]:
        if data is None:
            call = self._call(method, path, timeout, body, params, data, once)
        else:  # In a thread: finding the size of a compressed file reads all of it.
            call = await asyncio.to_thread(self._call, method, path, timeout, body, params, data, once)
        while True:
            res: httpx.Response | None = None
            try:
                async with self._client.stream(content=_async_content(call.content), **call.options) as res:
                    answer = _Answer(timeout)
                    async for part in res.aiter_bytes():
                        answer.add(part)
            except httpx.TransportError as err:
                wait = call.after_failure(err, res)
            else:
                if res.is_success:
                    return res.status_code, answer.whole()
                wait = call.after_error(res, answer.whole())
            await asyncio.sleep(wait)

    async def lines(self, method: str, path: str, *, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None) -> AsyncGenerator[dict[str, Any], None]:
        """An answer with one JSON object per line, as they come. It raises when the connection is lost, but an answer can also just stop:
        only the last line tells that it is complete."""
        call = self._call(method, path, QUIET, body, params, None)
        while True:
            res: httpx.Response | None = None
            try:
                async with self._client.stream(content=_async_content(call.content), **call.options) as res:
                    if res.is_success:
                        lines = _Lines(res.status_code)
                        async for part in res.aiter_bytes():
                            for line in lines.add(part):
                                yield line
                        return
                    wait = call.after_error(res, await res.aread())
            except httpx.TransportError as err:
                raise _lost(err, res) from err
            await asyncio.sleep(wait)


class _Call:
    """One call: what to send, and whether to try again. Only reading is repeated after a failure, and a call with `once`: it is sent as
    Idempotency-Key, and the API then does it only once. Another call may have worked, and would then happen twice."""

    def __init__(
        self, method: str, url: str, headers: dict[str, str], timeout: float | None, body: dict[str, Any] | None, params: dict[str, str | None] | None, data: Data | None, once: str | None = None
    ) -> None:
        if once is not None:
            headers["idempotency-key"] = once
        self.content: bytes | _File | None = None
        if body is not None:
            self.content = jsonlib.dumps({k: v for k, v in body.items() if v is not None}).encode()
            headers["content-type"] = "application/json"
        elif data is not None:
            self.content = data.encode() if isinstance(data, str) else bytes(data) if isinstance(data, (bytes, bytearray)) else _File(data)
            headers["content-type"] = "application/octet-stream"
        size = self.content.size if isinstance(self.content, _File) else None if self.content is None else len(self.content)
        if size is not None:
            headers["content-length"] = str(size)
        self.options: dict[str, Any] = {
            "method": method,
            "url": url,
            "params": {k: v for k, v in (params or {}).items() if v is not None},
            "headers": headers,
            "follow_redirects": False,  # The key goes to our address only.
            "timeout": httpx.Timeout(timeout or FILES, connect=30),
        }
        self._reads = method == "GET"
        self._once = once is not None
        self._busy_until = time.monotonic() + STILL_BUSY
        self._tries = 0

    def after_failure(self, err: httpx.TransportError, res: httpx.Response | None) -> float:
        """How many seconds to wait before the next try. Raises when there is none."""
        self._tries += 1
        if (self._reads or self._once) and self._tries < TRIES and not isinstance(err, _LATE):
            return 0.5 * self._tries
        raise _lost(err, res) from err

    def after_error(self, res: httpx.Response, answer: bytes) -> float:
        """The same, for an answer that is an error."""
        if self._once and res.status_code == 409 and time.monotonic() < self._busy_until and _error_of(409, answer).code == "create_in_progress":
            return min(_seconds(res.headers.get("retry-after"), 1.0), LONGEST_WAIT)
        self._tries += 1
        # After a 429 the call never ran, so any call may be repeated.
        again = res.status_code == 429 or (self._reads and res.status_code in (502, 503))
        wait = _seconds(res.headers.get("retry-after"), 0.5 * self._tries)
        if not again or self._tries >= TRIES or wait > LONGEST_WAIT or (isinstance(self.content, _File) and self.content.size is None):
            raise _error_of(res.status_code, answer)
        return wait


_LATE = (httpx.ReadTimeout, httpx.WriteTimeout)


def _lost(err: httpx.TransportError, res: httpx.Response | None) -> KookaBoxError:
    if isinstance(err, _LATE):
        return KookaBoxError("timeout", "KookaBox didn't answer in time.")
    if res is None:
        return KookaBoxError("connection_failed", "KookaBox couldn't be reached.")
    return KookaBoxError("connection_failed", "The connection to KookaBox was lost during the answer.", res.status_code)


class _Lines:
    def __init__(self, status: int) -> None:
        self._status = status
        self._rest: list[bytes] = []

    def add(self, part: bytes) -> list[dict[str, Any]]:
        first, *more = part.split(b"\n")
        self._rest.append(first)
        if not more:
            return []
        whole = [b"".join(self._rest), *more[:-1]]
        self._rest = [more[-1]]
        try:
            return [jsonlib.loads(line) for line in whole if line]
        except ValueError as err:
            raise KookaBoxError("connection_failed", "The answer from KookaBox couldn't be read.", self._status) from err


class _File:
    """An open file, sent from where it is now. Something that can't go back, such as a pipe, has no size and is sent only once."""

    def __init__(self, file: IO[bytes]) -> None:
        if isinstance(file, io.TextIOBase) or not hasattr(file, "read"):
            raise KookaBoxError("invalid_options", 'data must be text, bytes, or a file opened with open(..., "rb").')
        self._file = file
        self.size: int | None = None
        try:
            if file.seekable() and _is_real(file):
                self._start = file.tell()
                self.size = max(0, file.seek(0, io.SEEK_END) - self._start)
        except (AttributeError, OSError, ValueError):
            pass

    def parts(self) -> Iterator[bytes]:
        if self.size is not None:
            self._file.seek(self._start)
        left = self.size
        while part := self._file.read(PART if left is None else min(PART, left)):
            if left is not None:
                left -= len(part)
            yield part


def _is_real(file: IO[bytes]) -> bool:
    """Windows says that a pipe can go back, but it can't."""
    try:
        number = file.fileno()
    except (AttributeError, OSError):
        return True  # In memory, such as io.BytesIO.
    return stat.S_ISREG(os.fstat(number).st_mode)


def _async_content(content: bytes | _File | None) -> bytes | AsyncIterator[bytes] | None:
    return content if content is None or (isinstance(content, bytes) and len(content) <= PART) else _async_parts(content)


async def _async_parts(content: bytes | _File) -> AsyncIterator[bytes]:
    """In small parts, so that other tasks get their turn. A file is read in a thread, because a slow disk or a pipe can take long."""
    if isinstance(content, _File):
        parts = content.parts()
        while part := await asyncio.to_thread(next, parts, b""):
            yield part
    else:
        for start in range(0, len(content), PART):
            yield content[start : start + PART]


class _Answer:
    # httpx only limits the time between two pieces, and the answer to a long command sends a space now and then.
    def __init__(self, timeout: float | None) -> None:
        self._end = time.monotonic() + timeout if timeout else None
        self._parts: list[bytes] = []

    def add(self, part: bytes) -> None:
        self._parts.append(part)
        if self._end and time.monotonic() > self._end:
            raise httpx.ReadTimeout("The answer took too long.")

    def whole(self) -> bytes:
        return b"".join(self._parts)


def _read_json(status: int, content: bytes) -> Any:
    if status == 204:
        return None
    try:
        answer = jsonlib.loads(content)
    except ValueError as err:
        raise KookaBoxError("connection_failed", "The answer from KookaBox couldn't be read.", status) from err
    # The answer to a long command starts before the command is done, so a late error comes with status 200.
    error = _error_in(answer, status)
    if error:
        raise error
    return answer


def _seconds(value: str | None, otherwise: float) -> float:
    try:
        seconds = float(value) if value else otherwise
    except ValueError:
        return otherwise
    return seconds if seconds >= 0 else otherwise


def _error_in(answer: Any, status: int) -> KookaBoxError | None:
    error = answer.get("error") if isinstance(answer, dict) else None
    if isinstance(error, dict) and isinstance(error.get("code"), str) and isinstance(error.get("message"), str):
        return KookaBoxError(error["code"], error["message"], status)
    return None


def _error_of(status: int, content: bytes) -> KookaBoxError:
    try:
        error = _error_in(jsonlib.loads(content), status)
    except ValueError:
        error = None  # Not from our API, but from something in between.
    return error or KookaBoxError(f"http_{status}", f"KookaBox answered with status {status}.", status)
