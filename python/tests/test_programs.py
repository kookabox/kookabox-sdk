from __future__ import annotations

import asyncio
import base64
import json
from typing import Any

import pytest
from fake import Answer, FakeApi, sample, schemas, soon

from kookabox import AsyncKookaBox, KookaBoxError

pytestmark = pytest.mark.usefixtures("quick")
END = {"type": "end", "exit_code": 0, "ended_by": "itself"}


def out(data: str | bytes, cursor: str | None = None, kind: str = "stdout") -> dict[str, Any]:
    raw = data.encode() if isinstance(data, str) else data
    return {"type": kind, "data": base64.b64encode(raw).decode(), **({"cursor": cursor} if cursor else {})}


def lines(*all: dict[str, Any], **how: Any) -> Answer:
    return Answer(body="".join(json.dumps(line) + "\n" for line in ({"type": "ping"}, *all)), **how)


def problem(status: int, code: str) -> Answer:
    return Answer(status, json.dumps({"error": {"code": code, "message": "Why."}}))


def program(**changes: Any) -> Answer:
    return Answer(body=json.dumps({**sample(schemas["Program"]), "id": "prg_1", **changes}))


@pytest.fixture
def box_with(fake: Any, sdk: Any) -> Any:
    def make(*answers: Answer) -> tuple[FakeApi, Any]:
        api = fake(Answer(body=json.dumps(sample(schemas["Box"]))), *answers)
        box = sdk.KookaBox("kb_live_test", base_url=api.url).boxes.get("b")
        api.seen.clear()
        return api, box

    return make


@pytest.fixture
def running(box_with: Any) -> Any:
    def make(*answers: Answer) -> tuple[FakeApi, Any]:
        api, box = box_with(program(), *answers)
        started = box.programs.start("x", stdin=True)
        api.seen.clear()
        return api, started

    return make


def fails(code: str, call: Any) -> None:
    with pytest.raises(KookaBoxError) as err:
        call()
    assert err.value.code == code


def test_live_output_comes_in_whole_letters_and_is_in_the_result_too(box_with: Any) -> None:
    smile = "\U0001f600".encode()
    api, box = box_with(lines(out("a\n"), out("oh\n", kind="stderr"), out(smile[:2]), {"type": "ping"}, {"type": "new"}, out(smile[2:]), {**END, "exit_code": 3}))
    seen: list[str] = []
    result = box.run("x", env={"A": "1"}, on_stdout=seen.append, on_stderr=lambda text: seen.append("err " + text))
    assert seen == ["a\n", "err oh\n", "\U0001f600"]
    assert (result.exit_code, result.stdout, result.stderr, result.timed_out, result.truncated) == (3, "a\n\U0001f600", "oh\n", False, None)
    assert json.loads(api.seen[0].body) == {"command": "x", "env": {"A": "1"}, "stream": True, "encoding": "base64"}


def test_live_output_keeps_4_mb_for_the_result_and_shows_all_of_it(box_with: Any) -> None:
    _, box = box_with(lines(*[out("x" * (1 << 20))] * 5, {**END, "exit_code": 124, "ended_by": "time_limit"}))
    seen: list[int] = []
    result = box.run("x", on_stdout=lambda text: seen.append(len(text)))
    assert (sum(seen), len(result.stdout), result.truncated, result.timed_out) == (5 << 20, 4 << 20, True, True)


def test_live_output_without_an_end_is_an_error_and_the_command_never_runs_twice(box_with: Any) -> None:
    for answer, code in ((lines(out("a")), "connection_failed"), (lines(out("a"), breaks=True), "connection_failed"), (problem(503, "x"), "x")):
        api, box = box_with(answer)
        fails(code, lambda: box.run("x", on_stdout=len))
        assert len(api.seen) == 1


def test_live_output_hangs_up_when_the_callers_function_fails(box_with: Any) -> None:
    api, box = box_with(lines(out("a"), stuck=True))
    with pytest.raises(ZeroDivisionError):
        box.run("x", on_stdout=lambda _: 1 / 0)
    assert soon(api.hung_up.is_set)


def test_live_output_waits_for_an_async_function(fake: Any) -> None:
    api = fake(Answer(body=json.dumps(sample(schemas["Box"]))), lines(out("a"), out("b"), END))
    seen: list[str] = []

    async def show(text: str) -> None:
        seen.append("begin " + text)
        await asyncio.sleep(0.01)
        seen.append("end " + text)

    async def main() -> None:
        async with AsyncKookaBox("kb_live_test", base_url=api.url) as kooka:
            await (await kooka.boxes.get("b")).run("x", on_stdout=show)

    asyncio.run(main())
    assert seen == ["begin a", "end a", "begin b", "end b"]


def test_output_comes_back_where_the_connection_was_lost(running: Any) -> None:
    api, started = running(
        lines(out("one ", "4"), breaks=True), problem(502, "upstream_error"), lines(out("two ", "8"), {"type": "more", "cursor": "8"}),
        lines({"type": "skipped", "bytes": 100, "cursor": "108"}, out("three", "113", "stderr"), END),
    )
    parts = list(started.output())
    assert [(p.stream, p.text, p.cursor, p.skipped) for p in parts] == [("stdout", "one ", "4", 0), ("stdout", "two ", "8", 0), ("stderr", "three", "113", 100)]
    assert parts[0].data == b"one "
    assert [s.query.get("cursor") for s in api.seen] == [None, ["4"], ["4"], ["8"]]
    assert all(s.query["follow"] == ["true"] and s.query["encoding"] == ["base64"] for s in api.seen)


def test_output_without_follow_gives_what_is_there(running: Any) -> None:
    api, started = running(lines(out("now", "7"), {"type": "more", "cursor": "7"}))
    assert [p.text for p in started.output(follow=False, cursor="4")] == ["now"]
    assert [s.query for s in api.seen] == [{"cursor": ["4"], "encoding": ["base64"]}]


def test_output_puts_a_letter_together(running: Any) -> None:
    one, two = b"\xc3", b"\xa9"
    _, started = running(lines(out(one, "1"), {"type": "more", "cursor": "1"}), lines(out(two, "2"), out(one, "3"), END))
    assert "".join(p.text for p in started.output()) == "\u00e9\ufffd"


def test_output_gives_up_in_the_end_and_at_once_when_the_box_is_gone_or_off(running: Any, quick: list[float]) -> None:
    api, started = running(*[Answer(hang_up=True)] * 20)
    fails("connection_failed", lambda: list(started.output()))
    assert (len(api.seen), quick) == (6, [1, 2, 4, 8, 8])
    for status, code in ((404, "not_found"), (409, "box_not_running")):
        api, started = running(lines(out("a", "1"), breaks=True), problem(status, code))
        fails(code, lambda: list(started.output()))
        assert len(api.seen) == 2


def test_output_hangs_up_when_the_caller_stops_reading(running: Any) -> None:
    api, started = running(lines(out("a", "1"), stuck=True))
    reading = started.output()
    assert next(reading).text == "a"
    reading.close()
    assert soon(api.hung_up.is_set)


def test_input_is_sent_in_pieces_and_waits_while_the_program_does_not_read(running: Any, quick: list[float]) -> None:
    api, started = running(problem(409, "input_full"))
    big = bytes(range(256)) * 1200
    started.write(big)
    started.write("")
    started.write("\u00e9")
    started.close_input()
    sent = [json.loads(s.body) for s in api.seen]
    assert sent[0] == sent[1]
    assert [len(base64.b64decode(s.get("data", ""))) for s in sent] == [262144, 262144, len(big) - 262144, 2, 0]
    assert b"".join(base64.b64decode(s.get("data", "")) for s in sent[1:]) == big + "\u00e9".encode()
    assert (sent[-1], quick) == ({"close": True}, [1])
    api, started = running(problem(409, "program_ended"))
    fails("program_ended", lambda: started.write(big))
    assert len(api.seen) == 1


def test_can_be_waited_for_and_stopped(running: Any) -> None:
    _, started = running(program(status="running"), program(status="ended", exit_code=7, ended_by="itself"))
    done = started.wait()
    assert (done.exit_code, started.ended_by) == (7, "itself")
    _, started = running()
    fails("timeout", lambda: started.wait(timeout_seconds=0))
    api, started = running()
    started.stop()
    started.stop("INT")
    assert [json.loads(s.body) for s in api.seen] == [{}, {"signal": "INT"}]
