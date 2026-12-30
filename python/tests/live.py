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
from both import Sync, inside

from kookabox import AsyncKookaBox, KookaBoxError

LONG = int(os.environ.get("LONG", "0"))


@pytest.fixture(scope="module")
def kooka(sdk: Any) -> Iterator[Any]:
    with sdk.KookaBox() as kooka:
        yield kooka


@pytest.fixture(scope="module")
def box(kooka: Any) -> Iterator[Any]:
    box = kooka.boxes.create(name="sdk-test", metadata={"made_by": "sdk test"}, cpu=0.25, memory_mb=256, repo={"name": "octocat/Hello-World"}, sleep_after_seconds=900, secrets={"SDK_TEST": "s3"})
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
    box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site")
    text = ""
    for _ in range(10):
        time.sleep(0.5)
        text = httpx.get(box.preview_url(8000), headers={"X-Kookabox-Skip-Warning": "1"}).text
        if text == "from the sdk":
            break
    assert text == "from the sdk"


def test_makes_its_links_private(box: Any) -> None:
    def get(url: str) -> tuple[int, str]:
        answer = httpx.get(url, headers={"X-Kookabox-Skip-Warning": "1"})
        return answer.status_code, answer.text if answer.status_code == 200 else ""

    works, refused = (200, "from the sdk"), (403, "")
    public = box.preview_url(8000)
    box.set_private_previews(True)
    first = box.preview_url(8000)
    assert (get(public), get(first)) == (refused, works)
    box.new_preview_key()
    assert (get(first), get(box.preview_url(8000))) == (refused, works)
    box.set_private_previews(False)
    assert box.preview_url(8000) == public
    assert get(public) == works


def test_limits_which_websites_it_can_reach(box: Any) -> None:
    def get(url: str) -> str:
        return str(box.run("curl -s -m 10 -o /dev/null -w '%{http_code}' " + url).stdout)

    box.set_network("list", ["example.com"])
    assert (get("https://example.com"), get("https://pypi.org")) == ("200", "000")
    details = box.get_network()
    assert (details.mode, details.allow, [r.name for r in details.refused]) == ("list", ["example.com"], ["pypi.org"])
    box.set_network("open")
    assert get("https://pypi.org") == "200"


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


def test_shows_output_while_a_command_runs(box: Any) -> None:
    seen: list[str] = []
    at: list[float] = []

    def show(text: str) -> None:
        seen.append(text)
        at.append(time.monotonic())

    result = box.run('for i in 1 2 3; do echo "$WHO $i"; sleep 1; done; echo oh >&2; exit 4', env={"WHO": "h\u00e9"}, on_stdout=show, on_stderr=seen.append)
    assert (result.exit_code, result.stdout, result.stderr, result.timed_out) == (4, "h\u00e9 1\nh\u00e9 2\nh\u00e9 3\n", "oh\n", False)
    assert "".join(seen) == result.stdout + result.stderr
    assert at[-1] - at[0] > 1.2
    assert box.run("echo a; sleep 9", timeout_seconds=1, on_stdout=len).timed_out


def test_runs_programs_in_the_background(box: Any) -> None:
    echo = box.programs.start("while read -r x; do echo got $x; done; echo bye; exit 5", stdin=True)
    assert (echo.status, echo.exit_code) == ("running", None)
    echo.write("one\n")
    echo.write(b"two\n")
    echo.close_input()
    assert "".join(p.text for p in echo.output()) == "got one\ngot two\nbye\n"
    assert (echo.wait().exit_code, echo.ended_by) == (5, "itself")
    with pytest.raises(KookaBoxError) as err:
        echo.write("x")
    assert err.value.code == "program_ended"

    # Reading stops and goes on: no gap, no doubles.
    count = box.programs.start("i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo $i; sleep 0.1; done")
    cursor, text = None, ""
    for pieces in (5, 5, 1000):
        reading = count.output(cursor=cursor)
        for n, part in enumerate(reading, 1):
            text += part.text
            cursor = part.cursor
            if n == pieces:
                break
        reading.close()
    assert text == "".join(f"{i}\n" for i in range(1, 41))

    forever = box.programs.start("echo up; sleep 1000", env={"A": "secret-7391"})
    assert (forever.id, "running") in [(p.id, p.status) for p in box.programs.list()]
    assert "7391" not in str(vars(inside(box.programs.get(forever.id))))
    now = ""
    for _ in range(10):
        now = now or "".join(p.text for p in forever.output(follow=False))
    assert now == "up\n"
    with pytest.raises(KookaBoxError) as err:
        forever.wait(timeout_seconds=1)
    assert err.value.code == "timeout"
    forever.stop()
    assert (forever.wait().ended_by, forever.exit_code) == ("stop", 143)
    assert box.programs.start("sleep 1000", timeout_seconds=1).wait().ended_by == "time_limit"


def test_saves_a_snapshot_and_starts_a_box_from_it(kooka: Any, box: Any) -> None:
    twin = box.copy(name="sdk-test-twin")
    try:
        assert (twin.name, twin.snapshot_id, twin.sleep_after_seconds) == ("sdk-test-twin", None, 600)
        assert twin.run("echo $SDK_TEST").stdout != "\n"
    finally:
        twin.delete()
    snapshot = box.save_snapshot(name="sdk-test")
    copy = None
    try:
        snapshot.wait()
        assert (snapshot.name, snapshot.box_id, snapshot.sleep_after_seconds, snapshot.secret_names) == ("sdk-test", box.id, 600, ["SDK_TEST"])
        assert snapshot.id in [s.id for s in kooka.snapshots.list()]
        copy = kooka.boxes.create(name="sdk-test-copy", snapshot=snapshot.id, cpu=0.25, memory_mb=256, sleep_after_seconds=0)
        assert (copy.snapshot_id, copy.sleep_after_seconds) == (snapshot.id, None)
        assert copy.run("cat h.txt; echo $SDK_TEST").stdout == "h\u00e9llo\n\n"
        with pytest.raises(KookaBoxError) as err:
            snapshot.delete()
        assert err.value.code == "snapshot_conflict"
    finally:
        if copy:
            copy.delete()
        snapshot.delete()
    with pytest.raises(KookaBoxError) as err:
        kooka.snapshots.get(snapshot.id)
    assert err.value.code == "not_found"


def test_makes_a_full_linux_box(kooka: Any, box: Any) -> None:
    assert box.isolation == "gvisor"
    full = kooka.boxes.create(name="sdk-test-full", isolation="microvm", cpu=0.5, memory_mb=512, timeout_seconds=300, on_timeout="delete")
    try:
        assert (full.isolation, full.run("sudo id -u").stdout) == ("microvm", "0\n")
    finally:
        full.delete()


def test_gets_a_github_repo(box: Any) -> None:
    box.wait_for_repo(timeout_seconds=60)
    assert (box.repo.name, box.repo.status) == ("octocat/Hello-World", "ready")
    assert "README" in box.run("find /workspace -name README").stdout


def test_lists_pauses_stops_and_starts(kooka: Any, box: Any) -> None:
    assert box.id in [b.id for b in kooka.boxes.list()]
    assert kooka.boxes.get(box.id).name == "sdk-test"
    assert "base" in [i.name for i in kooka.images.list()]
    assert kooka.images.get("base").name == "base"
    assert kooka.balance().currency == "aud"
    program = box.programs.start("sleep 500")
    assert (box.pause().status, box.programs_saved) == ("paused", True)
    assert (box.resume().status, box.programs_saved) == ("running", False)
    assert box.programs.get(program.id).status == "running"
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
