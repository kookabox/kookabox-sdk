"""What only the async client has: other tasks go on meanwhile, and a call can be cancelled. All other behaviour is in test_sdk.py, for both clients."""

from __future__ import annotations

import asyncio
import inspect
import io
import json
import os
import threading
import time
from collections.abc import Coroutine
from typing import Any

import pytest
from fake import Answer, sample, schemas, soon

import kookabox
from kookabox import AsyncKookaBox, KookaBox

KEY = "kb_live_test"
DONE = json.dumps({"exit_code": 0, "stdout": "done", "stderr": "", "timed_out": False})


def box_answer(**changes: Any) -> Answer:
    return Answer(body=json.dumps({**sample(schemas["Box"]), **changes}))


async def longest_stop(work: Coroutine[Any, Any, Any]) -> float:
    """The longest time that other tasks had to wait while this ran."""
    longest = 0.0
    task = asyncio.ensure_future(work)
    while not task.done():
        start = time.monotonic()
        await asyncio.sleep(0.01)
        longest = max(longest, time.monotonic() - start)
    await task
    return longest


def test_two_calls_run_at_once(fake: Any) -> None:
    barrier = threading.Barrier(2)
    api = fake(box_answer(), Answer(body=DONE, together=barrier), Answer(body=DONE, together=barrier))

    async def main() -> None:
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.get("text")
            both = await asyncio.gather(box.run("one"), box.run("two"))
            assert [r.stdout for r in both] == ["done", "done"]

    asyncio.run(main())
    assert not barrier.broken


@pytest.mark.parametrize("how", ["cancel", "wait_for"])
def test_cancelling_closes_the_request(fake: Any, how: str) -> None:
    api = fake(box_answer(), Answer(beats=0.05))

    async def main() -> None:
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.get("text")
            if how == "wait_for":
                with pytest.raises(asyncio.TimeoutError):
                    await asyncio.wait_for(box.run("sleep 60"), 0.3)
            else:
                task = asyncio.ensure_future(box.run("sleep 60"))
                await asyncio.sleep(0.3)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
            # While the client is still open, so it was the cancelling that hung up.
            assert await asyncio.to_thread(soon, api.hung_up.is_set)
            assert len(api.seen) == 2
            assert (await kooka.balance()).currency == "aud"

    asyncio.run(main())


def test_cancelling_works_while_a_file_gives_nothing(fake: Any) -> None:
    api = fake(box_answer())
    out, into = os.pipe()

    async def main() -> None:
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.get("text")
            with open(out, "rb") as pipe:
                start = time.monotonic()
                with pytest.raises(asyncio.TimeoutError):
                    await asyncio.wait_for(box.files.write("/a", pipe), 0.3)
                assert time.monotonic() - start < 2
                os.close(into)  # Ends the read that is still going on in the thread.

    asyncio.run(main())


def test_waiting_for_packages_lets_other_tasks_go_on(fake: Any) -> None:
    def packages(status: str) -> Answer:
        return box_answer(packages={"npm": [], "pip": ["x"], "status": status, "error": None})

    async def main() -> None:
        api = fake(packages("installing"), packages("installed"))
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.create()
            start = time.monotonic()
            assert await longest_stop(box.wait_for_packages()) < 0.5
            assert time.monotonic() - start > 1.5
            assert len(api.seen) == 2
        api = fake(packages("installing"))
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.create()
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(box.wait_for_packages(), 0.2)
            assert len(api.seen) == 1

    asyncio.run(main())


def test_a_slow_file_lets_other_tasks_go_on(fake: Any) -> None:
    class Slow(io.BytesIO):
        def seek(self, *where: int) -> int:
            time.sleep(0.6)
            return super().seek(*where)

        def read(self, size: int | None = -1) -> bytes:
            time.sleep(0.6)
            return super().read(size)

    api = fake()

    async def main() -> None:
        async with AsyncKookaBox(KEY, base_url=api.url) as kooka:
            box = await kooka.boxes.get("text")
            assert await longest_stop(box.files.write("/a", Slow(b"slow"))) < 0.5

    asyncio.run(main())
    assert api.seen[1].body == b"slow"


def public(thing: Any) -> dict[str, Any]:
    names = {"__aenter__": "__enter__", "__aexit__": "__exit__"}
    return {names.get(k, k): v for k, v in inspect.getmembers(thing) if not k.startswith("_") or k in ("__init__", "__enter__", "__exit__", *names)}


def test_both_clients_have_the_same_methods() -> None:
    """Fails when a class, method, option, default, type or explanation is in one client and not in the other."""
    names = {n for n in kookabox.__all__ if inspect.isclass(getattr(kookabox, n)) and not hasattr(getattr(kookabox, n), "__dataclass_fields__")}
    names -= {"KookaBoxError", "PackagesToInstall", "RepoToDownload", "NetworkToSet"}
    plain = {n for n in names if not n.startswith("Async")}
    assert {n for n in names if n.startswith("Async")} == {"Async" + n for n in plain}
    assert len(plain) == 11

    def text(value: Any) -> str:
        return str(value).replace("Async", "")

    for name in plain:
        one, two = public(getattr(kookabox, name)), public(getattr(kookabox, "Async" + name))
        assert set(one) == set(two), name
        for method, call in one.items():
            where = f"{name}.{method}"
            assert text(inspect.signature(two[method]).replace(return_annotation="")) == str(inspect.signature(call).replace(return_annotation="")), where
            if method not in ("__init__", "close"):
                assert two[method].__doc__ == call.__doc__, where
            if method == "output":  # `async for` instead of `await`
                assert inspect.isasyncgenfunction(two[method]) and inspect.isgeneratorfunction(call)
                continue
            assert text(inspect.signature(two[method]).return_annotation) == str(inspect.signature(call).return_annotation), where
            assert inspect.iscoroutinefunction(two[method]) == (method not in ("__init__", "preview_url")), where

    # What an object has besides its methods, such as `kooka.boxes` and `box.files`.
    kooka, other = KookaBox(KEY), AsyncKookaBox(KEY)
    data = sample(schemas["Box"])
    for a, b in ((kooka, other), (kookabox.Box(kooka._http, data), kookabox.AsyncBox(other._http, data))):
        assert {k: type(v).__name__ for k, v in vars(a).items()} == {k: text(type(v).__name__) for k, v in vars(b).items()}
    kooka.close()
