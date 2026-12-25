from __future__ import annotations

from collections.abc import Callable, Iterator

import pytest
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
