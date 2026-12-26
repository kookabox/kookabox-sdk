"""The SDK against the real API. Makes one small box with each client, one after the other, and deletes it.

    KOOKABOX_API_KEY=... python -m pytest tests/live.py

Add `-k async` or `-k "not async"` for one client.

KOOKABOX_API_URL is for another address. LONG=600 also runs a command of that many seconds.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from both import Sync

from kookabox import AsyncKookaBox, KookaBoxError

LONG = int(os.environ.get("LONG", "0"))


@pytest.fixture(scope="module")
def kooka(sdk: Any) -> Iterator[Any]:
    with sdk.KookaBox() as kooka:
        yield kooka


@pytest.fixture(scope="module")
def box(kooka: Any) -> Iterator[Any]:
    box = kooka.boxes.create(name="sdk-test", metadata={"made_by": "sdk test"}, cpu=0.25, memory_mb=256, sleep_after_seconds=900, secrets={"SDK_TEST": "s3"})
    yield box
    box.delete()


def test_runs_commands(box: Any) -> None:
    assert (box.status, box.metadata) == ("running", {"made_by": "sdk test"})
    ok = box.run("echo one\necho two >&2; pwd; echo $SDK_TEST")
    assert (ok.exit_code, ok.stdout, ok.stderr) == (0, "one\n/workspace\ns3\n", "two\n")
    assert box.run("exit 7").exit_code == 7
    assert box.run("sleep 5", timeout_seconds=1).timed_out


def test_keeps_files_text_and_bytes(box: Any, tmp_path: object) -> None:
    raw = bytes(i * 7 % 256 for i in range(100_000))
    assert box.files.write("/workspace/a/b & c.bin", raw).size == len(raw)
    assert box.files.read_bytes("/workspace/a/b & c.bin") == raw
    with open(__file__, "rb") as file:
        box.files.write("/workspace/live.py", file)
    with open(__file__, "rb") as file:
        assert box.files.read_bytes("/workspace/live.py") == file.read()
    with subprocess.Popen([sys.executable, "-c", "print('from a pipe', end='')"], stdout=subprocess.PIPE) as program:
        assert program.stdout
        box.files.write("/workspace/pipe.txt", program.stdout)
    assert box.files.read("/workspace/pipe.txt") == "from a pipe"
    box.files.write("/workspace/h.txt", "h\u00e9llo\n")
    assert box.files.read("/workspace/h.txt") == "h\u00e9llo\n"
    tar = box.files.read_bytes("/workspace/a", format="tar")
    assert (box.files.write("/workspace/copy", tar, format="tar").entries or 0) >= 1
    with pytest.raises(KookaBoxError) as err:
        box.files.read("/workspace/none")
    assert err.value.code == "not_found"


def test_shows_a_web_app(box: Any) -> None:
    box.files.write("/workspace/site/index.html", "from the sdk")
    box.run("nohup python3 -m http.server 8000 --bind 0.0.0.0 --directory site > /tmp/web.log 2>&1 &")
    text = ""
    for _ in range(10):
        time.sleep(0.5)
        text = httpx.get(box.preview_url(8000), headers={"X-Kookabox-Skip-Warning": "1"}).text
        if text == "from the sdk":
            break
    assert text == "from the sdk"


def test_changes_settings(box: Any) -> None:
    box.set_timeout(3600, on_timeout="delete")
    assert (box.timeout_seconds, box.on_timeout) == (3600, "delete")
    assert box.remove_timeout().timeout_seconds is None
    box.set_start_command("echo started; sleep 100")
    box.set_sleep(600, wake_on_visit=True)
    assert (box.sleep_after_seconds, box.wake_on_visit) == (600, True)
    box.restart_start_command()
    assert box.start_command and box.start_command.command == "echo started; sleep 100"
    time.sleep(1.5)
    assert "started" in box.start_command_output()
    box.set_sleep(600, wake_on_visit=False)
    assert box.remove_start_command().start_command is None
    assert sorted(s.name for s in box.secrets.set({"OTHER": "x"})) == ["OTHER", "SDK_TEST"]
    box.secrets.delete("OTHER")
    assert [s.name for s in box.secrets.list()] == ["SDK_TEST"]


def test_lists_pauses_stops_and_starts(kooka: Any, box: Any) -> None:
    assert box.id in [b.id for b in kooka.boxes.list()]
    assert kooka.boxes.get(box.id).name == "sdk-test"
    assert "base" in [i.name for i in kooka.images.list()]
    assert kooka.images.get("base").name == "base"
    assert kooka.balance().currency == "aud"
    assert box.pause().status == "paused"
    assert box.resume().status == "running"
    assert box.stop().status == "stopped"
    assert box.start().status == "running"
    assert box.files.read("/workspace/h.txt") == "h\u00e9llo\n"


def test_gives_the_apis_errors(sdk: Any, kooka: Any) -> None:
    with pytest.raises(KookaBoxError) as err:
        kooka.boxes.get("000000000000")
    assert (err.value.code, err.value.status) == ("not_found", 404)
    with pytest.raises(KookaBoxError) as err:
        sdk.KookaBox("kb_live_wrong").boxes.list()
    assert err.value.code == "unauthorized"


def test_runs_two_at_once_and_cancelling_ends_the_command(sdk: Any, box: Any) -> None:
    if isinstance(sdk, Sync):
        pytest.skip("only for the async client")

    async def main() -> None:
        async with AsyncKookaBox() as kooka:
            same = await kooka.boxes.get(box.id)
            start = time.monotonic()
            both = await asyncio.gather(same.run("sleep 4; echo one"), same.run("sleep 4; echo two"))
            assert [r.stdout for r in both] == ["one\n", "two\n"]
            assert time.monotonic() - start < 7
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(same.run("touch /tmp/began; sleep 8; touch /tmp/late"), 4)
            await asyncio.sleep(8)
            assert (await same.run("ls /tmp/began /tmp/late")).stdout == "/tmp/began\n"

    asyncio.run(main())


@pytest.mark.skipif(not LONG, reason="only with LONG=600")
def test_waits_for_a_long_command(box: Any) -> None:
    assert box.run(f"sleep {LONG}; echo done", timeout_seconds=LONG + 20).stdout == "done\n"
