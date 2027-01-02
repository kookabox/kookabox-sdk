from __future__ import annotations

import gzip
import io
import json
import subprocess
import sys
import time
import traceback
from datetime import datetime, timezone
from typing import Any

import pytest
from both import inside
from fake import Answer, sample, schemas, soon

import kookabox
from kookabox import KookaBoxError

KEY = "kb_live_do_not_show"


@pytest.fixture
def client(sdk: Any) -> Any:
    return lambda url: sdk.KookaBox(KEY, base_url=url)


def problem(status: int, code: str, before: str = "", **headers: str) -> Answer:
    return Answer(status, before + json.dumps({"error": {"code": code, "message": "Why."}}), {k.replace("_", "-"): v for k, v in headers.items()})


def box_with(**changes: Any) -> Answer:
    return Answer(body=json.dumps({**sample(schemas["Box"]), **changes}))


class Fails:
    """Expects this error, without the key anywhere in it."""

    def __init__(self, code: str, status: int | None = None) -> None:
        self.want = (code, status)

    def __enter__(self) -> None: ...

    def __exit__(self, kind: Any, err: Any, trace: Any) -> bool:
        assert isinstance(err, KookaBoxError), err
        assert (err.code, err.status) == self.want
        assert KEY not in "".join(traceback.format_exception(err)) + repr(err) + str(err)
        return True


pytestmark = pytest.mark.usefixtures("quick")


def test_sends_the_key_and_never_shows_it(fake: Any, client: Any) -> None:
    api = fake()
    kooka = client(api.url + "/")
    box = kooka.boxes.get("text")
    assert api.seen[0].headers["authorization"] == "Bearer " + KEY
    assert api.seen[0].headers["user-agent"] == "kookabox-python/" + kookabox.__version__
    for thing in (kooka, box, kooka._http, box.files, box.secrets):
        assert KEY not in repr(thing) + repr(vars(inside(thing))) + str(thing)


def test_refuses_to_start_without_a_key_or_over_plain_http(monkeypatch: pytest.MonkeyPatch, client: Any, sdk: Any) -> None:
    monkeypatch.delenv("KOOKABOX_API_KEY", raising=False)
    monkeypatch.delenv("KOOKABOX_API_URL", raising=False)
    for key in (None, "", "  "):
        with Fails("invalid_options"):
            sdk.KookaBox(key)
    monkeypatch.setenv("KOOKABOX_API_KEY", KEY + "\n")
    with sdk.KookaBox() as kooka:
        assert kooka._http._headers()["authorization"] == "Bearer " + KEY
        assert kooka._http._base == "https://api.kookabox.dev"
    for url in ("http://api.example.com", "nonsense", "ftp://localhost", "http://[", "http://localhost.example.com"):
        with Fails("invalid_options"):
            client(url)


def test_does_not_take_the_key_to_another_address(fake: Any, client: Any, sdk: Any) -> None:
    other = fake()
    for method in ("GET", "POST"):
        api = fake(Answer(307, "", {"location": other.url + "/v1/boxes"}))
        with Fails("http_307", 307):
            client(api.url)._http.json(method, "/v1/boxes", timeout=5)
    own = sdk.httpx_client(follow_redirects=True)
    api = fake(Answer(302, "", {"location": other.url + "/v1/boxes"}))
    with Fails("http_302", 302):
        sdk.KookaBox(KEY, base_url=api.url, http_client=own).boxes.list()
    assert other.seen == []
    own.close()


def test_gives_the_apis_code_and_message(fake: Any, client: Any) -> None:
    with Fails("not_found", 404):
        client(fake(problem(404, "not_found")).url).boxes.get("x")
    with Fails("http_500", 500):
        client(fake(Answer(500, "<html>")).url).boxes.create()
    with Fails("connection_failed", 200):
        client(fake(Answer(200, "<html>")).url).boxes.create()


def test_understands_the_answer_to_a_long_command(fake: Any, client: Any) -> None:
    result = json.dumps({"exit_code": 0, "stdout": "done", "stderr": "", "timed_out": False})
    api = fake(box_with(), Answer(body="   " + result), problem(200, "upstream_error", before="   "))
    box = client(api.url).boxes.get("text")
    done = box.run("sleep 60")
    assert (done.stdout, done.truncated) == ("done", None)
    with Fails("upstream_error", 200):
        box.run("sleep 60")
    assert len(api.seen) == 3


def test_stops_waiting_when_it_takes_too_long(fake: Any, client: Any) -> None:
    for answer in (Answer(beats=0.05), Answer(silent=True)):
        api = fake(answer)
        start = time.monotonic()
        with Fails("timeout"):
            client(api.url)._http.json("POST", "/v1/boxes/x/exec", body={}, timeout=0.5)
        assert 0.4 < time.monotonic() - start < 2
        if answer.beats:
            assert soon(api.hung_up.is_set)  # The API sees that we hung up, and stops the command.
        assert len(api.seen) == 1


def test_repeats_reading_and_nothing_that_could_happen_twice(fake: Any, quick: list[float], client: Any) -> None:
    lost = Answer(hang_up=True)
    api = fake(lost, problem(503, "sandbox_service_unavailable"))
    assert client(api.url).boxes.get("text").name == "text"
    assert (len(api.seen), quick) == (3, [0.5, 1.0])
    api = fake(lost, lost, lost)
    with Fails("connection_failed"):
        client(api.url).boxes.list()
    assert len(api.seen) == 3
    api = fake(box_with(), lost, problem(503, "sandbox_service_unavailable"))
    box = client(api.url).boxes.get("text")
    with Fails("connection_failed"):
        box.run("ls")
    with Fails("sandbox_service_unavailable", 503):
        box.run("ls")
    assert len(api.seen) == 3


def test_makes_a_box_only_once_and_asks_again_with_the_same_key(fake: Any, quick: list[float], client: Any) -> None:
    lost = Answer(hang_up=True)
    busy = [problem(409, "create_in_progress", retry_after="3")] * 5
    api = fake(lost, *busy, lost, box_with(name="first"))
    assert client(api.url).boxes.create(name="first").name == "first"
    assert (len(api.seen), quick) == (8, [0.5, 3, 3, 3, 3, 3, 1.0])
    keys = {s.headers["idempotency-key"] for s in api.seen}
    assert len(keys) == 1 and len(keys.pop()) == 36
    assert len({s.body for s in api.seen}) == 1

    api = fake()
    kooka = client(api.url)
    kooka.boxes.create()
    kooka.boxes.create()
    kooka.boxes.create(idempotency_key="order-7")
    kooka.boxes.get("text")
    first, second, own, read = (s.headers.get("idempotency-key") for s in api.seen)
    assert first != second
    assert (own, read) == ("order-7", None)

    # An error from the API is final: the box may have been made, and the key is free again.
    for status, code in ((503, "sandbox_service_unavailable"), (502, "upstream_error"), (409, "machine_full"), (410, "box_deleted")):
        api = fake(problem(status, code))
        with Fails(code, status):
            client(api.url).boxes.create()
        assert len(api.seen) == 1
    api = fake(lost, lost, lost)
    with Fails("connection_failed"):
        client(api.url).boxes.create()
    assert len(api.seen) == 3


def test_waits_after_too_many_requests_but_not_for_long(fake: Any, quick: list[float], client: Any) -> None:
    api = fake(problem(429, "rate_limited", retry_after="7"))
    client(api.url).boxes.create(name="a")
    assert (len(api.seen), quick) == (2, [7])
    assert api.seen[0].body == api.seen[1].body
    for wait in ("31", "nan", "inf"):
        api = fake(problem(429, "rate_limited", retry_after=wait), problem(429, "rate_limited"), problem(429, "rate_limited"))
        with Fails("rate_limited", 429):
            client(api.url).boxes.create()
        assert len(api.seen) == (3 if wait == "nan" else 1)


def test_keeps_the_customers_own_names_and_what_the_last_call_said(fake: Any, client: Any) -> None:
    api = fake(box_with(metadata={"my_key": "a_b"}, warnings=["w"]), box_with(status="stopped", warnings=None))
    box = client(api.url).boxes.create(metadata={"my_key": "a_b"}, secrets={"MY_KEY": "x"})
    assert (box.metadata, box.warnings) == ({"my_key": "a_b"}, ["w"])
    assert json.loads(api.seen[0].body) == {"metadata": {"my_key": "a_b"}, "secrets": {"MY_KEY": "x"}}
    assert box.stop() is box
    assert (box.status, box.warnings) == ("stopped", None)
    assert repr(box) in ("<Box text 'text' stopped>", "<AsyncBox text 'text' stopped>")


def test_sends_false_and_leaves_out_what_was_not_given(fake: Any, client: Any) -> None:
    api = fake(box_with())
    client(api.url).boxes.get("text").set_sleep(600, wake_on_visit=False)
    assert json.loads(api.seen[1].body) == {"sleep_after_seconds": 600, "wake_on_visit": False}


def test_makes_preview_links(fake: Any, client: Any) -> None:
    box = client(fake(box_with(preview_url_template="https://{port}-x.kookabox.app/", preview_key=None)).url).boxes.get("text")
    assert box.preview_url(8000) == "https://8000-x.kookabox.app/"
    for port in (0, 65536, "80"):
        with Fails("invalid_options"):
            box.preview_url(port)  # type: ignore[arg-type]


def test_makes_private_preview_links_and_follows_a_new_key(fake: Any, client: Any) -> None:
    api = fake(*(box_with(preview_url_template="https://{port}-x.kookabox.app/", preview_key=key) for key in (None, "aa11", "bb22", None)))
    box = client(api.url).boxes.get("text")
    assert box.set_private_previews(True) is box
    assert box.preview_url(8000) == "https://8000-x.kookabox.app/?kookabox_key=aa11"
    assert "aa11" not in repr(box)
    box.new_preview_key()
    assert box.preview_url(3000) == "https://3000-x.kookabox.app/?kookabox_key=bb22"
    box.set_private_previews(False)
    assert box.preview_url(3000) == "https://3000-x.kookabox.app/"
    assert [json.loads(s.body) for s in api.seen[1:]] == [{"private": True}, {"new_key": True}, {"private": False}]


def test_limits_which_websites_it_can_reach(fake: Any, client: Any) -> None:
    api = fake(box_with(network={"mode": "open", "allow": []}), box_with(network={"mode": "list", "allow": ["a.com"]}), box_with(network=None))
    box = client(api.url).boxes.create(network={"mode": "open"})
    assert box.set_network("list", ["a.com"]) is box
    assert (box.network.mode, box.network.allow) == ("list", ["a.com"])
    box.set_network("none")
    assert box.network is None
    assert [json.loads(s.body) for s in api.seen] == [{"network": {"mode": "open"}}, {"mode": "list", "allow": ["a.com"]}, {"mode": "none"}]


def test_saves_a_box_and_starts_another_from_it(fake: Any, client: Any) -> None:
    def snapshot_with(**changes: Any) -> Answer:
        return Answer(body=json.dumps({**sample(schemas["Snapshot"]), "id": "snap_1", **changes}))

    api = fake(box_with(), snapshot_with(status="saving"), snapshot_with(status="ready", secret_names=["MY_KEY"]), box_with(snapshot_id="snap_1"))
    kooka = client(api.url)
    snapshot = kooka.boxes.get("text").save_snapshot()
    assert snapshot.status == "saving"
    assert snapshot.wait() is snapshot
    assert (snapshot.status, snapshot.secret_names) == ("ready", ["MY_KEY"])
    snapshot.wait()  # ready already: no call
    assert kooka.boxes.create(snapshot=snapshot.id, start_command="", sleep_after_seconds=0).snapshot_id == "snap_1"
    assert [(s.method, s.path) for s in api.seen] == [
        ("GET", "/v1/boxes/text"), ("POST", "/v1/boxes/text/snapshots"), ("GET", "/v1/snapshots/snap_1"), ("POST", "/v1/boxes")]
    assert json.loads(api.seen[3].body) == {"snapshot": "snap_1", "start_command": "", "sleep_after_seconds": 0}
    with Fails("snapshot_failed"):
        client(fake(snapshot_with(status="failed", error="The disk is full.")).url).snapshots.get("a").wait()
    with Fails("timeout"):
        client(fake(snapshot_with(status="saving")).url).snapshots.get("a").wait(timeout_seconds=0)


def test_gets_older_audit_log_entries_until_there_are_enough(fake: Any, client: Any) -> None:
    def page(first: int, count: int, has_more: bool) -> Answer:
        entries = [{"id": f"log_{first + i}", "action": "command.run", "exit_code": 3, "by": {"type": "agent", "api_key": None}, "details": {"from": None}} for i in range(count)]
        return Answer(body=json.dumps({"object": "list", "data": entries, "has_more": has_more}))

    api = fake(page(0, 100, True), page(100, 20, True), page(0, 3, False))
    log = client(api.url).audit_log
    assert [e.id for e in log.list(limit=120)] == [f"log_{i}" for i in range(120)]
    assert [s.query for s in api.seen] == [{"limit": ["100"]}, {"limit": ["20"], "starting_after": ["log_99"]}]
    at = datetime.fromtimestamp(1.5, timezone.utc)
    first, *rest = log.list(since=at, until=at)
    assert (first.exit_code, first.by.type, first.by.person, first.details, len(rest)) == (3, "agent", None, {"from": None}, 2)
    assert api.seen[2].query == {"from": ["1"], "to": ["2"], "limit": ["50"]}


def test_waits_for_packages(fake: Any, client: Any) -> None:
    def packages(status: str, error: str | None = None) -> Answer:
        return box_with(packages={"npm": [], "pip": ["x"], "status": status, "error": error})

    api = fake(packages("installing"), packages("installing"), packages("installed"))
    box = client(api.url).boxes.create()
    assert box.wait_for_packages() is box
    assert len(api.seen) == 3
    with Fails("packages_failed"):
        client(fake(packages("failed", "No such package")).url).boxes.create().wait_for_packages()
    with Fails("timeout"):
        client(fake(packages("installing")).url).boxes.create().wait_for_packages(timeout_seconds=0)
    assert client(fake(box_with(packages=None)).url).boxes.create().wait_for_packages().packages is None


def test_waits_for_a_repo(fake: Any, client: Any) -> None:
    def repo(status: str, error: str | None = None) -> Any:
        return box_with(repo={"name": "a/b", "branch": None, "status": status, "error": error})

    api = fake(repo("downloading"), repo("ready"))
    box = client(api.url).boxes.create(repo={"name": "a/b"})
    assert json.loads(api.seen[0].body)["repo"] == {"name": "a/b"}
    assert box.wait_for_repo() is box
    assert box.repo.status == "ready"
    with Fails("repo_failed"):
        client(fake(repo("failed", "No such repo")).url).boxes.create().wait_for_repo()
    with Fails("timeout"):
        client(fake(repo("downloading")).url).boxes.create().wait_for_repo(timeout_seconds=0)


def test_sends_files_as_they_are(fake: Any, tmp_path: Any, client: Any) -> None:
    raw = bytes(range(256)) * 1000
    path = tmp_path / "a.bin"
    path.write_bytes(raw)
    for data, sent in ((raw, raw), (bytearray(raw), raw), ("h\u00e9", "h\u00e9".encode()), ("", b""), (io.BytesIO(raw), raw)):
        api = fake()
        client(api.url).boxes.get("text").files.write("/a b&c.txt", data)
        assert (api.seen[1].body, api.seen[1].query) == (sent, {"path": ["/a b&c.txt"]})
        assert api.seen[1].headers["content-type"] == "application/octet-stream"
    # An open file, sent again from where it was after a 429.
    api = fake(box_with(), problem(429, "rate_limited"))
    with path.open("rb") as file:
        file.seek(10)
        client(api.url).boxes.get("text").files.write("/a", file)
    assert [s.body == raw[10:] for s in api.seen[1:]] == [True, True]
    assert int(api.seen[1].headers["content-length"]) == len(raw) - 10

    # Something that can only be read once isn't sent again: half of it could be missing.
    class Once(io.BytesIO):
        def seekable(self) -> bool:
            return False

    api = fake(box_with(), problem(429, "rate_limited"))
    with Fails("rate_limited", 429):
        client(api.url).boxes.get("text").files.write("/a", Once(raw))
    assert len(api.seen) == 2
    assert api.seen[1].body == raw

    # The output of a program, and a compressed file: sent whole, without a size known before.
    with subprocess.Popen([sys.executable, "-c", "print('from a pipe', end='')"], stdout=subprocess.PIPE) as program:
        api = fake()
        client(api.url).boxes.get("text").files.write("/a", program.stdout)  # type: ignore[arg-type]
        assert api.seen[1].body == b"from a pipe"
    with gzip.open(tmp_path / "a.gz", "wb") as packed:
        packed.write(raw)
    with gzip.open(tmp_path / "a.gz", "rb") as packed:
        api = fake()
        client(api.url).boxes.get("text").files.write("/a", packed)  # type: ignore[arg-type]
        assert api.seen[1].body == raw

    with path.open("r", encoding="latin-1") as text:
        with Fails("invalid_options"):
            client(fake().url).boxes.get("text").files.write("/a", text)  # type: ignore[arg-type]
    with Fails("invalid_options"):
        client(fake().url).boxes.get("text").files.write("/a", 5)  # type: ignore[arg-type]


def test_reads_files_as_they_are(fake: Any, client: Any) -> None:
    api = fake(box_with(), Answer(body=b"\xff\x00\r\n"), Answer(body="h\u00e9\r\n"), problem(200, "looks_like_an_error"))
    files = client(api.url).boxes.get("text").files
    assert files.read_bytes("/a") == b"\xff\x00\r\n"
    assert files.read("/a") == "h\u00e9\r\n"
    assert "looks_like_an_error" in files.read("/a")


def test_closes_only_its_own_connections(fake: Any, sdk: Any) -> None:
    own = sdk.httpx_client()
    with sdk.KookaBox(KEY, base_url=fake().url, http_client=own) as kooka:
        kooka.balance()
    assert not own.is_closed
    own.close()
