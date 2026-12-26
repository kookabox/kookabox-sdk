from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

import asyncio
import time

import pytest
from both import Async, Sync
from fake import Answer, FakeApi

from kookabox import _async_box, _async_programs, _box, _http, _programs


@pytest.fixture
def fake() -> Iterator[Callable[..., FakeApi]]:
    made: list[FakeApi] = []

    def make(*answers: Answer) -> FakeApi:
        made.append(FakeApi(*answers))
        return made[-1]

    yield make
    for api in made:
        api.close()


@pytest.fixture
def quick(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The SDK doesn't really wait, and the times are listed here."""
    waits: list[float] = []
    clock = type("Clock", (), {"sleep": staticmethod(waits.append), "monotonic": staticmethod(time.monotonic)})

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    for module in (_http, _box, _programs):
        monkeypatch.setattr(module, "time", clock)
    for module in (_http, _async_box, _async_programs):
        monkeypatch.setattr(module, "asyncio", type("Asyncio", (), {"sleep": staticmethod(sleep), "to_thread": staticmethod(asyncio.to_thread), "Lock": asyncio.Lock}))
    return waits


@pytest.fixture(scope="module", params=[Sync, Async], ids=["sync", "async"])
def sdk(request: pytest.FixtureRequest) -> Iterator[Any]:
    """The same test, once with each client."""
    sdk = request.param()
    yield sdk
    sdk.close()
