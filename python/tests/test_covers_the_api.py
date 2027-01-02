"""Fails when the API has something that the SDK doesn't. Then add it, or put it on the list below on purpose."""

from __future__ import annotations

import inspect
import json
import re
import types
import typing
from dataclasses import is_dataclass
from typing import Any

from fake import operations, schemas

import kookabox
from kookabox import _types
from kookabox._box import Box
from kookabox._client import Boxes
from kookabox._programs import BoxPrograms

# Custom domains are only by request during the free preview.
LEFT_OUT = "domains_"


def test_every_call_is_there_and_sends_what_the_api_knows(fake: Any, sdk: Any) -> None:
    api = fake()
    kooka = sdk.KookaBox("kb_live_test", base_url=api.url)
    box = kooka.boxes.create(
        name="a", metadata={"my_key": "b"}, image="base", isolation="gvisor", snapshot="snap_0123456789ab", packages={"npm": ["x"], "pip": ["y"]}, repo={"name": "a/b", "branch": "c"}, cpu=1, memory_mb=1024, disk_mb=1024, timeout_seconds=60,
        on_timeout="stop", delete_after_stopped_seconds=3600, sleep_after_seconds=300, start_command="c", wake_on_visit=True, private_previews=True, network={"mode": "list", "allow": ["a.com"]}, secrets={"MY_KEY": "d"}, protected_sites={"MY_KEY": ["a.com"]}, spend_limit=1,
    )
    assert box.metadata == {"my_label": "x"}
    kooka.boxes.list()
    kooka.boxes.get("text")
    for call in ("refresh", "start", "stop", "pause", "resume", "remove_timeout", "remove_delete_after_stop", "remove_sleep", "remove_start_command", "restart_start_command", "remove_spend_limit"):
        assert getattr(box, call)() is box
    box.set_timeout(60, on_timeout="delete")
    assert box.set_delete_after_stop(3600) is box
    box.set_sleep(300, wake_on_visit=True)
    assert box.set_private_previews(True) is box
    assert box.new_preview_key() is box
    assert box.set_network("list", ["a.com"]) is box
    assert box.get_network() == kookabox.NetworkDetails("open", ["text"], [kookabox.RefusedWebsite("text", 1)])
    assert box.copy(name="a") is not box
    snapshot = box.save_snapshot(name="a")
    assert snapshot.refresh() is snapshot
    assert snapshot.packages == kookabox.SnapshotPackages(["text"], ["text"])
    kooka.snapshots.list()
    kooka.snapshots.get("text").delete()
    box.set_start_command("npm start")
    box.set_spend_limit(5)
    assert box.start_command_output() == "text"
    all_of_it: dict[str, Any] = {"cwd": "/", "timeout_seconds": 5, "user": "root", "env": {"A_B": "x"}}
    assert box.run("ls", **all_of_it).exit_code == 1
    assert box.run("ls", **all_of_it, on_stdout=len).exit_code == 0
    program = box.programs.start("ls", **all_of_it, stdin=True)
    box.programs.list()
    box.programs.get("text")
    assert [part.stream for part in program.output(cursor="1")] == ["stdout"]
    program.write("a")
    program.close_input()
    assert program.stop("KILL") is program
    assert box.secrets.set({"A_B": "x"}, protected_sites={"A_B": ["a.com"]}) == [kookabox.SecretInfo("text", 1, ["text"])]
    box.secrets.list()
    box.secrets.delete("A_B")
    assert box.files.read("/a b.txt") == "file text"
    box.files.write("/a", "x", format="tar")
    assert kooka.images.list()[0].tools[0].name == "text"
    kooka.images.get("base")
    assert kooka.balance().currency == "aud"
    (entry,) = kooka.audit_log.list(box_id="text", about="box", by="agent", person_id="a", api_key_id="b", since=1, until=2, starting_after="c", limit=1)
    assert entry.by.person.name == "text"
    (log,) = (op for path, _, op in operations if path == "/v1/audit-log")
    assert set(api.seen[-1].query) == {p["name"] for p in log["parameters"]}
    box.delete()

    missing = {op["operationId"] for _, _, op in operations if not op["operationId"].startswith(LEFT_OUT)} - api.operations
    assert missing == set()

    # Every field of every body, by its name in the API.
    checked = 0
    for path, method, op in operations:
        ref = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {}).get("$ref", "").split("/")[-1]
        if not ref or op["operationId"].startswith(LEFT_OUT):
            continue
        sent = {k: v for s in api.seen if s.method == method and s.path == re.sub(r"\{\w+\}", "text", path) for k, v in json.loads(s.body).items()}
        properties = schemas[ref]["properties"]
        assert set(sent) == set(properties), ref
        for key in {"resources", "packages", "repo", "network"} & set(sent):
            assert set(sent[key]) == set(properties[key]["properties"]), key
        checked += 1
    assert checked == 15


def compare(where: str, hint: Any, schema: Any, wrong: list[str]) -> None:
    parts = schema.get("anyOf") or schema.get("oneOf") or [schema]
    kinds = {k for p in parts for k in (p["type"] if isinstance(p.get("type"), list) else [p.get("type")])}
    union = typing.get_origin(hint) in (typing.Union, types.UnionType)
    options = list(typing.get_args(hint)) if union else [hint]
    if (type(None) in options) != ("null" in kinds):
        wrong.append(where + ": None")
    inner = next(o for o in options if o is not type(None))
    part = next(p for p in parts if p.get("type") != "null")
    kind = next(k for k in kinds if k != "null")
    if typing.get_origin(inner) is typing.Literal:
        words = set(part.get("enum") or [part.get("const")]) - {None}
        if set(typing.get_args(inner)) != words:
            wrong.append(f"{where}: {words}")
    elif "enum" in part or "const" in part:
        wrong.append(where + ": should be a Literal")
    elif kind == "array":
        if typing.get_origin(inner) is not list:
            wrong.append(where + ": list")
        else:
            compare(where + "[]", typing.get_args(inner)[0], part["items"], wrong)
    elif kind == "object":
        if "properties" in part:
            compare_class(where, inner, part, wrong)
        elif typing.get_origin(inner) is not dict:
            wrong.append(where + ": dict")
    elif inner is not {"string": str, "boolean": bool, "integer": int, "number": float}[kind]:
        wrong.append(f"{where}: {kind}, not {inner}")


def compare_class(where: str, cls: Any, schema: Any, wrong: list[str]) -> None:
    fields = typing.get_type_hints(cls)
    for name, value in schema["properties"].items():
        if name == "object":
            continue
        hint = fields.pop(name, None)
        if hint is None:
            wrong.append(f"{where}.{name}: missing")
            continue
        if name not in schema.get("required", []) and not typing.is_typeddict(cls):  # Then it is None when the API leaves it out.
            if type(None) not in typing.get_args(hint):
                wrong.append(f"{where}.{name}: can be missing")
                continue
            hint = next(a for a in typing.get_args(hint) if a is not type(None)) if len(typing.get_args(hint)) == 2 else hint
        compare(f"{where}.{name}", hint, value, wrong)
    wrong.extend(f"{where}.{extra}: not in the API" for extra in fields)


def test_the_types_are_those_of_the_api() -> None:
    wrong: list[str] = []
    for name, schema in {
        "BoxData": schemas["Box"], "CommandResult": schemas["CommandResult"], "UploadedFile": schemas["UploadedFile"], "Image": schemas["Image"],
        "Balance": schemas["Balance"], "ProgramData": schemas["Program"], "SnapshotData": schemas["Snapshot"], "AuditEntry": schemas["AuditEntry"], "NetworkDetails": schemas["Network"], "SecretInfo": schemas["SecretList"]["properties"]["data"]["items"],
    }.items():
        cls = getattr(_types, name)
        assert is_dataclass(cls) or name in ("BoxData", "ProgramData", "SnapshotData")
        compare_class(name, cls, schema, wrong)

    create = dict(schemas["CreateBox"]["properties"])
    create.update(create.pop("resources")["properties"])
    # stream and encoding are up to the SDK: on_stdout and on_stderr use them.
    run = {k: v for k, v in schemas["RunCommand"]["properties"].items() if k not in ("stream", "encoding")}
    for call, properties in ((Boxes.create, create), (Box.run, run), (BoxPrograms.start, schemas["StartProgram"]["properties"])):
        given = typing.get_type_hints(call)
        for name in inspect.signature(call).parameters:
            if name not in ("self", "command", "on_stdout", "on_stderr", "idempotency_key"):  # the last one is a header
                hint = given[name]
                rest = [a for a in typing.get_args(hint) if a is not type(None)]
                assert len(rest) < len(typing.get_args(hint)), name
                compare(f"{call.__name__}({name})", rest[0], properties[name], wrong)
        assert set(inspect.signature(call).parameters) - {"self", "on_stdout", "on_stderr", "idempotency_key"} == set(properties)
    assert wrong == []


def test_an_answer_with_something_new_still_works() -> None:
    assert _types.read(_types.SecretInfo, {"name": "A", "updated_at": 5, "colour": "red"}) == _types.SecretInfo("A", 5)
