from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from both import Async, Sync
from fake import Answer, FakeApi


@pytest.fixture
def fake() -> Iterator[Callable[..., FakeApi]]:
    made: list[FakeApi] = []

    def make(*answers: Answer) -> FakeApi:
        made.append(FakeApi(*answers))
        return made[-1]

    yield make
    for api in made:
        api.close()


@pytest.fixture(scope="module", params=[Sync, Async], ids=["sync", "async"])
def sdk(request: pytest.FixtureRequest) -> Iterator[Any]:
    """The same test, once with each client."""
    sdk = request.param()
    yield sdk
    sdk.close()
