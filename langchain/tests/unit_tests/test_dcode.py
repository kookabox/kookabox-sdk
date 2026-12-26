"""The provider for Deep Agents Code, which needs Python 3.14."""

from __future__ import annotations

from typing import Any

import pytest
from kookabox import KookaBoxError

pytest.importorskip("deepagents_code")

from deepagents_code.integrations.sandbox_provider import SandboxNotFoundError
from deepagents_code.integrations.sandbox_registry import SandboxRegistry

from langchain_kookabox import dcode


class FakeBox:
    def __init__(self, id: str) -> None:
        self.id = id
        self.deleted = False

    def delete(self) -> None:
        self.deleted = True


class FakeKookaBox:
    boxes: FakeKookaBox

    def __init__(self) -> None:
        self.boxes = self
        self.options: dict[str, Any] = {}
        self.there = {"old": FakeBox("old")}

    def __enter__(self) -> FakeKookaBox:
        return self

    def __exit__(self, *error: object) -> None:
        pass

    def create(self, **options: Any) -> FakeBox:
        self.options = options
        return FakeBox("new")

    def get(self, id: str) -> FakeBox:
        if id == "locked":
            raise KookaBoxError("unauthorized", "x", 401)
        if id not in self.there:
            raise KookaBoxError("not_found", "x", 404)
        return self.there[id]


@pytest.fixture
def kooka(monkeypatch: pytest.MonkeyPatch) -> FakeKookaBox:
    fake = FakeKookaBox()
    monkeypatch.setattr(dcode, "KookaBox", lambda: fake)
    return fake


def test_deep_agents_code_finds_it_without_a_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("KOOKABOX_API_KEY", raising=False)
    found = SandboxRegistry().get_metadata("kookabox")
    assert found and (found.name, found.working_dir) == ("kookabox", "/workspace")


def test_makes_finds_and_deletes_boxes(kooka: FakeKookaBox) -> None:
    provider = dcode.KookaBoxProvider()
    assert provider.get_or_create(image="data").id == "new"
    assert kooka.options == {"image": "data"}
    assert provider.get_or_create(sandbox_id="old").id == "old"
    provider.delete(sandbox_id="old")
    assert kooka.there["old"].deleted


def test_says_when_there_is_no_such_box(kooka: FakeKookaBox) -> None:
    provider = dcode.KookaBoxProvider()
    with pytest.raises(SandboxNotFoundError):
        provider.get_or_create(sandbox_id="gone")
    with pytest.raises(KookaBoxError):
        provider.get_or_create(sandbox_id="locked")
