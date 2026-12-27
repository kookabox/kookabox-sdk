"""The real API's calls, answered with samples from openapi.json."""

from __future__ import annotations

import base64
import json
import re
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

_api = json.loads((Path(__file__).parents[2] / "openapi.json").read_text("utf8"))


def _filled_in(value: Any) -> Any:
    """The same with every reference to a named schema filled in."""
    if isinstance(value, list):
        return [_filled_in(v) for v in value]
    if not isinstance(value, dict):
        return value
    if "$ref" in value:
        return _filled_in(_api["components"]["schemas"][value["$ref"].split("/")[-1]])
    return {k: _filled_in(v) for k, v in value.items()}


schemas: dict[str, Any] = {k: _filled_in(v) for k, v in _api["components"]["schemas"].items()}
operations: list[tuple[str, str, dict[str, Any]]] = [
    (path, method.upper(), op) for path, methods in _api["paths"].items() for method, op in methods.items() if isinstance(op, dict) and "responses" in op
]


def sample(schema: Any) -> Any:
    schema = _filled_in(schema)
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    parts = schema.get("anyOf") or schema.get("oneOf")
    if parts:
        return sample(parts[0])
    kind = schema["type"][0] if isinstance(schema["type"], list) else schema["type"]
    if kind == "array":
        return [sample(schema["items"])]
    if kind == "object":
        return {k: sample(v) for k, v in schema["properties"].items()} if "properties" in schema else {"my_label": "x"}
    return {"string": "text", "boolean": True}.get(kind, 1)


# Live output, for a command and for a program. Written here, because the openapi.json that the docs publish leaves it out.
LIVE = '{"type":"ping"}\n{"type":"stdout","data":"ready\\n","cursor":"6"}\n{"type":"end","exit_code":0,"ended_by":"itself"}\n'


def _in_base64(lines: str) -> str:
    """Live output as the SDK asks for it."""
    all = [json.loads(line) for line in lines.splitlines()]
    return "".join(json.dumps({**x, "data": base64.b64encode(x["data"].encode()).decode()} if "data" in x else x) + "\n" for x in all)


@dataclass
class Answer:
    status: int = 200
    body: bytes | str = ""
    headers: dict[str, str] = field(default_factory=dict)
    hang_up: bool = False
    beats: float = 0
    """Sends a space every so many seconds and never ends."""
    breaks: bool = False
    """The body starts, and then the connection breaks."""
    stuck: bool = False
    """The body starts and never ends."""
    silent: bool = False
    """Never answers."""
    together: threading.Barrier | None = None
    """Answers once the other calls with the same barrier are here too."""


@dataclass
class Seen:
    method: str
    path: str
    query: dict[str, list[str]]
    headers: dict[str, str]
    body: bytes


class FakeApi:
    def __init__(self, *answers: Answer) -> None:
        self.answers = list(answers)
        self.seen: list[Seen] = []
        self.operations: set[str] = set()
        self.hung_up = threading.Event()
        self.closing = threading.Event()
        api = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_: Any) -> None: ...

            def body(self) -> bytes:
                if self.headers.get("transfer-encoding") != "chunked":
                    return self.rfile.read(int(self.headers.get("content-length") or 0))
                whole = b""
                while size := int(self.rfile.readline(), 16):
                    whole += self.rfile.read(size)
                    self.rfile.readline()
                self.rfile.readline()
                return whole

            def reply(self, status: int, body: bytes | str, headers: dict[str, str] = {}) -> None:
                content = body.encode() if isinstance(body, str) else body
                self.send_response(status)
                for name, value in {**headers, "content-length": str(len(content))}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(content)

            def handle_one_request(self) -> None:
                try:
                    super().handle_one_request()
                except OSError:
                    self.close_connection = True

            def answer(self) -> None:
                url = urlsplit(self.path)
                api.seen.append(Seen(self.command, url.path, parse_qs(url.query), {k.lower(): v for k, v in self.headers.items()}, self.body()))
                if api.answers:
                    a = api.answers.pop(0)
                    if a.together:
                        a.together.wait(5)
                        return self.reply(a.status, a.body, a.headers)
                    if a.hang_up or a.silent:
                        if a.silent:
                            api.closing.wait(10)
                        self.close_connection = True
                        return
                    if a.breaks or a.stuck:
                        self.send_response(a.status)
                        self.send_header("content-length", "99999999")
                        self.end_headers()
                        self.wfile.write(a.body.encode() if isinstance(a.body, str) else a.body)
                        self.close_connection = True
                        if a.stuck and not self.rfile.read(1):  # The caller hung up.
                            api.hung_up.set()
                        return
                    if a.beats:
                        self.send_response(a.status)
                        self.send_header("connection", "close")
                        self.end_headers()
                        try:
                            while not api.closing.wait(a.beats):
                                self.wfile.write(b" ")
                        except OSError:
                            api.hung_up.set()
                        return
                    return self.reply(a.status, a.body, a.headers)
                for path, method, op in operations:
                    if method == self.command and re.fullmatch(re.sub(r"\{\w+\}", "[^/]+", path), url.path):
                        api.operations.add(op["operationId"])
                        if op["operationId"] == "programs_output" or (op["operationId"] == "boxes_exec" and b'"stream": true' in api.seen[-1].body):
                            return self.reply(200, _in_base64(LIVE))
                        content = next(r for status, r in op["responses"].items() if int(status) < 300).get("content")
                        if content is None:
                            self.send_response(204)
                            return self.end_headers()
                        if "application/json" not in content:
                            return self.reply(200, "file text")
                        return self.reply(200, json.dumps(sample(content["application/json"]["schema"])))
                self.reply(404, "")

            do_GET = do_POST = do_PUT = do_DELETE = answer

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def close(self) -> None:
        self.closing.set()
        self.server.shutdown()
        self.server.server_close()


def soon(check: Any, seconds: float = 3) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.02)
    return False
