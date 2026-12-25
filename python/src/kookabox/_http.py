from __future__ import annotations

import io
import json as jsonlib
import os
import stat
import time
from collections.abc import Callable, Iterator
from typing import IO, Any, Union

import httpx

from ._errors import KookaBoxError
from ._version import __version__

Data = Union[str, bytes, bytearray, IO[bytes]]

TRIES = 3
LONGEST_WAIT = 30.0
"""Longer than this isn't waited for: the caller gets the error."""
FILES = 900.0
"""A big file takes long, so files have no `timeout`. This is how long nothing at all may arrive."""


class Http:
    def __init__(self, key: str, base: str, client: httpx.Client | None) -> None:
        # Not an attribute with a readable value, so that logging a client or a box never shows the key.
        self._headers: Callable[[], dict[str, str]] = lambda: {"authorization": "Bearer " + key, "user-agent": "kookabox-python/" + __version__}
        self._base = base
        self._ours = client is None
        self._client = client or httpx.Client()

    def close(self) -> None:
        if self._ours:
            self._client.close()

    def json(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None) -> Any:
        status, content = self.send(method, path, timeout=timeout, body=body, params=params, data=data)
        try:
            answer = jsonlib.loads(content)
        except ValueError as err:
            raise KookaBoxError("connection_failed", "The answer from KookaBox couldn't be read.", status) from err
        # The answer to a long command starts before the command is done, so a late error comes with status 200.
        error = _error_in(answer, status)
        if error:
            raise error
        return answer

    def send(self, method: str, path: str, *, timeout: float | None, body: dict[str, Any] | None = None, params: dict[str, str | None] | None = None, data: Data | None = None) -> tuple[int, bytes]:
        """Only reading is repeated after a failure. Another call may have worked, and would then happen twice."""
        headers = self._headers()
        content: bytes | _File | None = None
        if body is not None:
            content = jsonlib.dumps({k: v for k, v in body.items() if v is not None}).encode()
            headers["content-type"] = "application/json"
        elif data is not None:
            content = data.encode() if isinstance(data, str) else bytes(data) if isinstance(data, (bytes, bytearray)) else _File(data)
            headers["content-type"] = "application/octet-stream"
        if isinstance(content, _File) and content.size is not None:
            headers["content-length"] = str(content.size)
        query = {k: v for k, v in (params or {}).items() if v is not None}

        tries = 0
        while True:
            tries += 1
            res: httpx.Response | None = None
            try:
                # No redirects: the key goes to our address only.
                with self._client.stream(
                    method, self._base + path, params=query, headers=headers, content=content.parts() if isinstance(content, _File) else content, follow_redirects=False,
                    timeout=httpx.Timeout(timeout or FILES, connect=30),
                ) as res:
                    answer = _read_all(res, timeout)
            except (httpx.ReadTimeout, httpx.WriteTimeout) as err:
                raise KookaBoxError("timeout", "KookaBox didn't answer in time.") from err
            except httpx.TransportError as err:
                if method == "GET" and tries < TRIES:
                    time.sleep(0.5 * tries)
                    continue
                if res is None:
                    raise KookaBoxError("connection_failed", "KookaBox couldn't be reached.") from err
                raise KookaBoxError("connection_failed", "The connection to KookaBox was lost during the answer.", res.status_code) from err
            if res.is_success:
                return res.status_code, answer

            error = _error_of(res.status_code, answer)
            # After a 429 the call never ran, so any call may be repeated.
            again = res.status_code == 429 or (method == "GET" and res.status_code in (502, 503))
            wait = _seconds(res.headers.get("retry-after"), 0.5 * tries)
            if not again or tries >= TRIES or wait > LONGEST_WAIT or (isinstance(content, _File) and content.size is None):
                raise error
            time.sleep(wait)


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
        while part := self._file.read(65536 if left is None else min(65536, left)):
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


def _read_all(res: httpx.Response, timeout: float | None) -> bytes:
    # httpx only limits the time between two pieces, and the answer to a long command sends a space now and then.
    end = time.monotonic() + timeout if timeout else None
    parts = []
    for part in res.iter_bytes():
        parts.append(part)
        if end and time.monotonic() > end:
            raise httpx.ReadTimeout("The answer took too long.")
    return b"".join(parts)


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
