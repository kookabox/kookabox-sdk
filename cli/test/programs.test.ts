import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { api as openapi, sample } from "../../typescript/test/fake.js";
import { boxOf, kookabox, listOf, live, problem, serve, type Answer, type Seen } from "./kit.js";

const BOX = "/v1/boxes/0123456789ab", PROGRAMS = BOX + "/programs";
const programOf = (changes: object = {}) => ({ ...sample(openapi.components.schemas.Program), id: "prog1", command: "npm start", status: "running", exit_code: null, ended_by: null, ended_at: null, ...changes });
const ended = (changes: object = {}) => programOf({ status: "ended", exit_code: 0, ended_by: "itself", ended_at: 2, ...changes });
const sent = (api: Awaited<ReturnType<typeof serve>>, call: string) => JSON.parse(String(api.seen.find((s) => s.method + " " + s.path === call)!.body));
const programs = (answer: (call: Seen) => Answer | undefined) => serve((call) => (call.path.startsWith(PROGRAMS) ? answer(call) : undefined));

describe("background programs", { concurrency: 4 }, () => {
  it("starts one and returns its id", async () => {
    const api = await programs(() => ({ json: programOf() }));
    const { code, stdout, stderr } = await kookabox(["run", "demo", "--background", "--cwd", "app", "--env", "PORT=3000", "--env", "LIST=a,b=c", "--env", "MINE", "--", "npm", "start"], { url: api.url, env: { MINE: "from here" } });
    assert.deepEqual([code, stdout], [0, "prog1\n"], stderr);
    assert.match(stderr, /kookabox logs demo prog1/);
    assert.deepEqual(sent(api, "POST " + PROGRAMS), { command: "npm start", cwd: "/workspace/app", env: { PORT: "3000", LIST: "a,b=c", MINE: "from here" } });
    const [unset, json] = await Promise.all([["--env", "NOT_SET", "x"], ["--background", "--json", "x"]].map((a) => kookabox(["run", "demo", ...a], { url: api.url })));
    assert.equal(unset!.code, 125);
    assert.match(unset!.stderr, /NOT_SET isn't set/);
    assert.equal(JSON.parse(json!.stdout).id, "prog1");
  });

  it("lists them, without tricks in a command", async () => {
    const some = await programs(() => ({ json: { object: "list", data: [programOf({ command: "a\u001b[2Jb\nc" }), ended({ id: "prog2", exit_code: 143, ended_by: "stop" }), ended({ id: "prog3", exit_code: null, ended_by: "box" })] } }));
    const none = await programs(() => ({ json: { object: "list", data: [] } }));
    const [table, json, empty] = await Promise.all([kookabox(["ps", "demo"], { url: some.url }), kookabox(["ps", "demo", "--json"], { url: some.url }), kookabox(["ps", "demo"], { url: none.url })]);
    const lines = table.stdout.trim().split("\n");
    assert.match(lines[1]!, /^prog1 +running .* a \[2Jb c$/);
    assert.match(lines[2]!, /^prog2 +stopped, exit code 143 /);
    assert.match(lines[3]!, /^prog3 +ended with its box /);
    assert.equal(JSON.parse(json.stdout).length, 3);
    assert.deepEqual([empty.code, empty.stdout], [0, ""]);
  });

  it("shows the output of one, now or until it ends", async () => {
    const api = await programs(({ path }) => (path.endsWith("/output") ? live(3, "out\n", "err\n") : { json: ended({ exit_code: 3 }) }));
    const [now, follow, startCommand] = await Promise.all([["prog1"], ["prog1", "--follow"], ["--follow"]].map((a) => kookabox(["logs", "demo", ...a], { url: api.url })));
    assert.deepEqual(now, { code: 0, stdout: "out\n", stderr: "err\n" });
    assert.deepEqual(follow, { code: 0, stdout: "out\n", stderr: "err\nIt ended, exit code 3.\n" });
    assert.equal(startCommand!.code, 2);
    assert.deepEqual(api.seen.filter((s) => s.path.endsWith("/output")).map((s) => s.query.get("follow")).sort(), [null, "true"].sort());
    const missing = await programs(() => problem(404, "not_found", "There is no such program."));
    assert.deepEqual((await kookabox(["logs", "demo", "nope"], { url: missing.url })), { code: 1, stdout: "", stderr: "There is no such program. (not_found)\n" });
  });

  it("leaves the output with Ctrl+C, and the program goes on", { skip: process.platform === "win32" && "a signal ends a program at once on Windows" }, async () => {
    const api = await programs(({ path }) => (path.endsWith("/output") ? { body: live(0, "begun\n").body!.toString().split("\n")[0] + "\n", stuck: true } : { json: programOf() }));
    const { code } = await kookabox(["logs", "demo", "prog1", "--follow"], { url: api.url, onOutput: (all, child) => all.includes("begun") && child.kill("SIGINT") });
    assert.equal(code, 130);
    assert.equal(api.calls().some((c) => c.endsWith("/stop")), false);
  });

  it("stops one, and waits until it has ended", async () => {
    let looked = 0;
    const api = await programs(({ path, method }) => ({ json: method === "GET" && path.endsWith("/prog1") && ++looked > 2 ? ended() : programOf() }));
    const stopped = await kookabox(["kill", "demo", "prog1"], { url: api.url });
    assert.deepEqual([stopped.code, stopped.stderr, looked], [0, "Stopped prog1.\n", 3]);
    assert.deepEqual(sent(api, "POST " + PROGRAMS + "/prog1/stop"), { signal: "TERM" });

    const busy = await programs(() => ({ json: programOf() })), over = await programs(() => ({ json: ended() }));
    const [int, already, wrong] = await Promise.all([kookabox(["kill", "demo", "prog1", "--signal", "sigint"], { url: busy.url }), kookabox(["kill", "demo", "prog1"], { url: over.url }), kookabox(["kill", "demo", "prog1", "--signal", "HUP"], { url: busy.url })]);
    assert.match(int.stderr, /Asked prog1 to end/);
    assert.deepEqual(sent(busy, "POST " + PROGRAMS + "/prog1/stop"), { signal: "INT" });
    assert.match(already.stderr, /had ended already/);
    assert.equal(over.calls().some((c) => c.endsWith("/stop")), false);
    assert.deepEqual([int.code, already.code, wrong.code], [0, 0, 2]);
  });
});

describe("one box", { concurrency: 4 }, () => {
  const details = (box: object) => serve(({ method, path }) =>
    method + path === "GET/v1/boxes" ? listOf(boxOf(box)) :
    path.endsWith("/secrets") ? { json: { object: "list", data: [{ name: "TOKEN", updated_at: 1 }] } } :
    path.endsWith("/network") ? { json: { object: "network", mode: "list", allow: ["a.com"], refused: [{ name: "b.com", at: 1 }, { name: "b.com", at: 0 }] } } : undefined);

  it("shows it, without the preview key", async () => {
    const api = await details({ status: "stopped", stopped_for: "balance", preview_key: "secret-1", metadata: { team: "web" }, start_command: { command: "npm start", status: null, exit_code: null, error: null } });
    const [text, json] = await Promise.all([kookabox(["show", "demo"], { url: api.url }), kookabox(["show", "demo", "--json"], { url: api.url })]);
    for (const line of [/^Name +demo$/m, /^Status +stopped: your balance is used up$/m, /^Labels +team=web$/m, /^Start command +npm start$/m, /^Websites +only a\.com$/m, /^Refused +b\.com$/m, /^Secrets +TOKEN$/m]) assert.match(text.stdout, line);
    const { id, secretNames, refused } = JSON.parse(json.stdout);
    assert.deepEqual([id, secretNames, refused.length], ["0123456789ab", ["TOKEN"], 2]);
    assert.doesNotMatch(text.stdout + json.stdout, /secret-1/);
  });

  it("says that a box may have used all its own memory, not only its server", async () => {
    const api = await details({ status: "stopped", stopped_for: "memory" });
    assert.match((await kookabox(["show", "demo"], { url: api.url })).stdout, /^Status +stopped: it used all its memory, or its server ran out of memory$/m);
  });

  it("shows what it can when the box's server doesn't answer", async () => {
    const api = await details({ status: "unreachable", stopped_for: null, network: null });
    const { code, stdout, stderr } = await kookabox(["show", "demo"], { url: api.url });
    assert.equal(code, 0);
    assert.match(stdout, /^Status +unreachable$/m);
    assert.match(stderr, /doesn't answer/);
    assert.deepEqual(api.calls(), ["GET /v1/boxes"]);
  });

  it("restarts the start command, and takes labels", async () => {
    const api = await details({});
    assert.equal((await kookabox(["restart", "demo"], { url: api.url })).code, 0);
    assert.ok(api.calls().includes("POST " + BOX + "/start-command/restart"));
    assert.equal((await kookabox(["create", "--label", "team=web, mobile", "--label", "x="], { url: api.url })).code, 0);
    assert.deepEqual(sent(api, "POST /v1/boxes").metadata, { team: "web, mobile", x: "" });
    assert.equal((await kookabox(["create", "--label", "team"], { url: api.url })).code, 2);
  });
});
