"""LangChain's own tests for sandboxes, against the real API. Makes one small box and deletes it.

KOOKABOX_API_URL is for another address.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Iterator

import httpx
import pytest
from kookabox import KookaBox
from langchain_tests.integration_tests import SandboxIntegrationTests

from langchain_kookabox import KookaBoxSandbox

pytestmark = pytest.mark.skipif(not os.environ.get("KOOKABOX_API_KEY"), reason="KOOKABOX_API_KEY is not set")

one_at_a_time = threading.Lock()


def slowly(_: httpx.Request) -> None:
    """These tests make about 400 calls, and the API takes 120 a minute for each key."""
    with one_at_a_time:
        time.sleep(0.55)


class TestKookaBoxSandbox(SandboxIntegrationTests):
    @pytest.fixture(scope="class")
    def sandbox(self) -> Iterator[KookaBoxSandbox]:
        with httpx.Client(event_hooks={"request": [slowly]}) as http, KookaBox(http_client=http) as kooka:
            box = kooka.boxes.create(name="langchain-test", sleep_after_seconds=900)
            try:
                # Two tests call `python`, and our images only have `python3`.
                assert box.run("ln -sf /usr/bin/python3 /usr/local/bin/python", user="root").exit_code == 0
                yield KookaBoxSandbox(box=box)
            finally:
                box.delete()
