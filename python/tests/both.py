"""Lets one test run for both clients: `Blocking` is an async client, or something it returned, that waits by itself."""

from __future__ import annotations

import asyncio
import inspect
from typing import Any

import httpx

from kookabox import AsyncKookaBox, KookaBox


class Sync:
    KookaBox: Any = KookaBox
    httpx_client: Any = httpx.Client

    def close(self) -> None: ...


class Async:
    def __init__(self) -> None:
        self.loop = asyncio.new_event_loop()
        self.seen: dict[int, Blocking] = {}

    def KookaBox(self, *args: Any, **options: Any) -> Any:
        return self.blocking(AsyncKookaBox(*args, **options))

    def httpx_client(self, **options: Any) -> Any:
        return self.blocking(httpx.AsyncClient(**options))

    def blocking(self, value: Any) -> Any:
        if inspect.iscoroutine(value):
            return self.blocking(self.loop.run_until_complete(value))
        if inspect.isasyncgen(value):
            return self.each(value)
        if inspect.ismethod(value):
            return lambda *args, **options: self.blocking(value(*args, **{k: inside(v) for k, v in options.items()}))
        if isinstance(value, list):
            return [self.blocking(v) for v in value]
        if type(value).__name__.startswith("Async"):  # The same one again for the same thing, so that `is` works.
            return self.seen.setdefault(id(value), Blocking(self, value))
        return value

    def each(self, values: Any) -> Any:
        try:
            while True:
                try:
                    yield self.loop.run_until_complete(anext(values))
                except StopAsyncIteration:
                    return
        finally:
            self.loop.run_until_complete(values.aclose())

    def close(self) -> None:
        self.loop.run_until_complete(self.loop.shutdown_asyncgens())
        self.loop.run_until_complete(self.loop.shutdown_default_executor())
        self.loop.close()


class Blocking:
    def __init__(self, sdk: Async, thing: Any) -> None:
        self._sdk = sdk
        self._thing = thing

    def __getattr__(self, name: str) -> Any:
        return self._sdk.blocking(getattr(self._thing, name))

    def __repr__(self) -> str:
        return repr(self._thing)

    def __enter__(self) -> Any:
        return self._sdk.blocking(self._thing.__aenter__())

    def __exit__(self, *error: Any) -> None:
        self._sdk.blocking(self._thing.__aexit__(*error))

    def close(self) -> None:
        self._sdk.blocking(self._thing.aclose() if isinstance(self._thing, httpx.AsyncClient) else self._thing.close())


def inside(thing: Any) -> Any:
    return thing._thing if isinstance(thing, Blocking) else thing
