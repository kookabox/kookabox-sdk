import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { KookaBox, KookaBoxError, VERSION } from "../src/index.js";
import { api, fakeApi, sample } from "./fake.js";

const KEY = "kb_live_do_not_show";
const open = (baseUrl: string) => new KookaBox({ apiKey: KEY, baseUrl });
const fails = (code: string, status?: number) => (err: unknown) => {
  assert.ok(err instanceof KookaBoxError);
  assert.deepEqual([err.code, err.status], [code, status]);
  assert.doesNotMatch(inspect(err, { depth: 9 }), new RegExp(KEY));
  return true;
};
const problem = (status: number, code: string, headers = {}) => ({ status, headers, body: JSON.stringify({ error: { code, message: "Why." } }) });
const boxWith = (changes: object) => ({ body: JSON.stringify({ ...sample(api.components.schemas.Box), ...changes }) });
const snapshotWith = (changes: object) => ({ body: JSON.stringify({ ...sample(api.components.schemas.Snapshot), ...changes }) });

describe("the client", () => {
  it("sends the key, and never shows it", async () => {
    const fake = await fakeApi();
    const kooka = open(fake.url + "/");
    const box = await kooka.boxes.get("text");
    assert.equal(fake.seen[0]!.headers.authorization, "Bearer " + KEY);
    assert.equal(fake.seen[0]!.headers["user-agent"], "kookabox-ts/" + VERSION);
    assert.equal(VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
    for (const thing of [kooka, box]) assert.doesNotMatch(inspect(thing, { depth: 9, showHidden: true }) + JSON.stringify(thing), new RegExp(KEY));
  });

  it("refuses to start without a key, over plain http, or in a browser", () => {
    const before = process.env.KOOKABOX_API_KEY;
    delete process.env.KOOKABOX_API_KEY;
    assert.throws(() => new KookaBox(), fails("invalid_options"));
    process.env.KOOKABOX_API_KEY = KEY;
    assert.ok(new KookaBox());
    if (before === undefined) delete process.env.KOOKABOX_API_KEY;
    else process.env.KOOKABOX_API_KEY = before;
    assert.throws(() => open("http://api.example.com"), fails("invalid_options"));
    assert.throws(() => open("nonsense"), fails("invalid_options"));
    Object.assign(globalThis, { document: {} });
    try {
      assert.throws(() => open("https://api.example.com"), /browser/);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it("doesn't take the key to another address", async () => {
    const other = await fakeApi();
    const fake = await fakeApi(...Array(3).fill({ status: 307, headers: { location: other.url + "/v1/boxes" } }));
    await assert.rejects(open(fake.url).boxes.create(), fails("connection_failed"));
    assert.equal(other.seen.length, 0);
  });
});

describe("when something goes wrong", () => {
  it("gives the API's code and message", async () => {
    const fake = await fakeApi(problem(404, "not_found"), { status: 520, body: "<html>" });
    await assert.rejects(open(fake.url).boxes.get("x"), (err: Error) => fails("not_found", 404)(err) && err.message === "Why.");
    await assert.rejects(open(fake.url).boxes.get("x"), fails("http_520", 520));
  });

  it("understands the answer to a long command, which starts with spaces and may end in an error", async () => {
    const result = JSON.stringify({ exit_code: 0, stdout: "done", stderr: "", timed_out: false });
    const fake = await fakeApi(boxWith({}), { body: "   " + result }, { ...problem(200, "upstream_error"), body: "   " + problem(200, "upstream_error").body });
    const box = await open(fake.url).boxes.get("text");
    assert.equal((await box.run("sleep 60")).stdout, "done");
    await assert.rejects(box.run("sleep 60"), fails("upstream_error", 200));
    assert.equal(fake.seen.length, 3);
  });

  it("stops waiting when asked or too late, before and after the answer starts", { timeout: 20_000 }, async () => {
    // Node 22 could lose the signal to a memory clean-up, and the call then waited forever.
    setFlagsFromString("--expose-gc");
    const cleanUp = setInterval(runInNewContext("gc"), 20);
    const { setTimeout: real } = globalThis;
    try {
      for (const stuck of [{ stuck: true, body: " " }, { stuck: true }]) {
        const fake = await fakeApi(boxWith({}), stuck, stuck);
        const box = await open(fake.url).boxes.get("text");
        const why = new Error("changed my mind"), stop = new AbortController();
        real(() => stop.abort(why), 400);
        await assert.rejects(box.run("sleep 60", { signal: stop.signal }), (err) => err === why);
        globalThis.setTimeout = ((run: () => void, ms: number) => real(run, ms > 60_000 ? 400 : ms)) as typeof setTimeout;
        await assert.rejects(box.run("sleep 60"), fails("timeout"));
        globalThis.setTimeout = real;
        // The API sees that we hung up, and stops the command.
        for (let i = 0; i < 100 && fake.hungUp() < 2; i++) await new Promise((r) => real(r, 20));
        assert.equal(fake.hungUp(), 2);
      }
    } finally {
      globalThis.setTimeout = real;
      clearInterval(cleanUp);
    }
  });

  it("repeats reading, and nothing that could happen twice", async () => {
    const reading = await fakeApi({ hangUp: true }, problem(503, "sandbox_service_unavailable", { "retry-after": "0" }));
    assert.equal((await open(reading.url).boxes.list()).length, 1);
    assert.equal(reading.seen.length, 3);
    const down = await fakeApi(...Array(5).fill(problem(502, "upstream_error", { "retry-after": "0" })));
    await assert.rejects(open(down.url).boxes.list(), fails("upstream_error", 502));
    assert.equal(down.seen.length, 3);
    for (const [answer, code, status] of [[{ hangUp: true }, "connection_failed", undefined], [problem(503, "upstream_error"), "upstream_error", 503]] as const) {
      const fake = await fakeApi(boxWith({}), answer);
      const box = await open(fake.url).boxes.get("text");
      await assert.rejects(box.run("ls"), fails(code, status));
      assert.equal(fake.seen.length, 2);
    }
  });

  it("makes a box only once: asks again with the same key when the answer is lost", async () => {
    const busy = problem(409, "create_in_progress", { "retry-after": "0.01" });
    const lost = await fakeApi({ hangUp: true }, ...Array(5).fill(busy), { ...boxWith({ name: "first" }), breaks: true }, boxWith({ name: "first" }));
    assert.equal((await open(lost.url).boxes.create({ name: "first" })).name, "first");
    const keys = lost.seen.map((s) => s.headers["idempotency-key"]);
    assert.equal(lost.seen.length, 8);
    assert.match(String(keys[0]), /^[\w-]{36}$/);
    assert.equal(new Set(keys).size, 1);
    assert.equal(new Set(lost.seen.map((s) => s.body)).size, 1);

    const two = await fakeApi();
    await open(two.url).boxes.create();
    await open(two.url).boxes.create();
    await open(two.url).boxes.create({}, { idempotencyKey: "order-7" });
    await open(two.url).boxes.get("text");
    const sent = two.seen.map((s) => s.headers["idempotency-key"]);
    assert.notEqual(sent[0], sent[1]);
    assert.deepEqual(sent.slice(2), ["order-7", undefined]);

    // An error from the API is final: the box may have been made, and the key is free again.
    for (const [status, code] of [[503, "sandbox_service_unavailable"], [502, "upstream_error"], [409, "machine_full"], [410, "box_deleted"]] as const) {
      const fake = await fakeApi(problem(status, code));
      await assert.rejects(open(fake.url).boxes.create(), fails(code, status));
      assert.equal(fake.seen.length, 1);
    }
    const down = await fakeApi(...Array(3).fill({ hangUp: true }));
    await assert.rejects(open(down.url).boxes.create(), fails("connection_failed"));
    assert.equal(down.seen.length, 3);
  });

  it("waits after 'too many requests', also before making a box, but not for long", async () => {
    const fake = await fakeApi(problem(429, "rate_limited", { "retry-after": "1" }));
    const from = Date.now();
    await open(fake.url).boxes.create();
    assert.ok(Date.now() - from >= 950);
    const long = await fakeApi(problem(429, "rate_limited", { "retry-after": "31" }));
    await assert.rejects(open(long.url).boxes.create(), fails("rate_limited", 429));
  });

  it("stops when asked", async () => {
    const fake = await fakeApi(problem(429, "rate_limited", { "retry-after": "20" }));
    await assert.rejects(open(fake.url).boxes.list({ signal: AbortSignal.timeout(100) }), { name: "TimeoutError" });
  });
});

describe("the audit log", () => {
  const page = (ids: string[], has_more: boolean) => ({ body: JSON.stringify({ object: "list", data: ids.map((id) => ({ id, exit_code: 3, by: { api_key: null } })), has_more }) });
  const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => "log_" + (from + i));

  it("gets older entries until there are enough, without gaps", async () => {
    const fake = await fakeApi(page(ids(0, 100), true), page(ids(100, 20), true), page(ids(0, 3), false));
    const log = new KookaBox({ apiKey: "kb_live_test", baseUrl: fake.url }).auditLog;
    assert.deepEqual((await log.list({ limit: 120 })).map((e) => e.id), ids(0, 120));
    assert.deepEqual(fake.seen.map((s) => [s.query.get("limit"), s.query.get("starting_after")]), [["100", null], ["20", "log_99"]]);
    const [first, ...rest] = await log.list({ since: new Date(1500), until: new Date(1500) });
    assert.deepEqual([first!.exitCode, rest.length], [3, 2]);
    assert.deepEqual(Object.fromEntries(fake.seen[2]!.query), { from: "1", to: "2", limit: "50" });
  });
});

describe("a box", () => {
  it("keeps the customer's own names, and what the last call said", async () => {
    const fake = await fakeApi(boxWith({ metadata: { my_label: "a_b" }, warnings: ["w"] }), boxWith({ status: "stopped", warnings: undefined }));
    const box = await open(fake.url).boxes.create({ metadata: { my_label: "a_b" }, secrets: { my_secret: "x" } });
    assert.deepEqual([box.metadata, box.warnings, box.resources.memoryMb], [{ my_label: "a_b" }, ["w"], 1]);
    assert.deepEqual(JSON.parse(fake.seen[0]!.body), { metadata: { my_label: "a_b" }, secrets: { my_secret: "x" } });
    await box.stop();
    assert.deepEqual([box.status, box.warnings], ["stopped", undefined]);
  });

  it("makes private preview links, and follows a new key", async () => {
    const link = { preview_url_template: "https://{port}-abc.kookabox.app/" };
    const fake = await fakeApi(boxWith({ ...link, preview_key: null }), boxWith({ ...link, preview_key: "aa11" }), boxWith({ ...link, preview_key: "bb22" }), boxWith({ ...link, preview_key: null }));
    const box = await open(fake.url).boxes.get("abc");
    assert.equal(await box.setPrivatePreviews(true), box);
    assert.equal(box.previewUrl(8000), "https://8000-abc.kookabox.app/?kookabox_key=aa11");
    await box.newPreviewKey();
    assert.equal(box.previewUrl(3000), "https://3000-abc.kookabox.app/?kookabox_key=bb22");
    await box.setPrivatePreviews(false);
    assert.equal(box.previewUrl(3000), "https://3000-abc.kookabox.app/");
    assert.deepEqual(fake.seen.slice(1).map((s) => JSON.parse(s.body)), [{ private: true }, { new_key: true }, { private: false }]);
  });

  it("limits which websites it can reach", async () => {
    const fake = await fakeApi(boxWith({ network: { mode: "open", allow: [] } }), boxWith({ network: { mode: "list", allow: ["a.com"] } }), boxWith({ network: { mode: "none", allow: [] } }));
    const box = await open(fake.url).boxes.create({ network: { mode: "open" } });
    assert.equal(await box.setNetwork({ mode: "list", allow: ["a.com"] }), box);
    assert.deepEqual(box.network, { mode: "list", allow: ["a.com"] });
    await box.setNetwork({ mode: "none" });
    assert.deepEqual(fake.seen.map((s) => JSON.parse(s.body)), [{ network: { mode: "open" } }, { mode: "list", allow: ["a.com"] }, { mode: "none" }]);
  });

  it("saves a box, waits, and starts another from it", async () => {
    const fake = await fakeApi(boxWith({}), snapshotWith({ id: "snap_1", status: "saving" }), snapshotWith({ id: "snap_1", status: "ready", secret_names: ["MY_KEY"] }), boxWith({ snapshot_id: "snap_1" }));
    const kooka = open(fake.url);
    const snapshot = await (await kooka.boxes.get("text")).saveSnapshot();
    assert.equal(snapshot.status, "saving");
    assert.equal(await snapshot.wait(), snapshot);
    assert.deepEqual([snapshot.status, snapshot.secretNames], ["ready", ["MY_KEY"]]);
    await snapshot.wait(); // ready already: no call
    const box = await kooka.boxes.create({ snapshot: snapshot.id, startCommand: "", sleepAfterSeconds: 0 });
    assert.equal(box.snapshotId, "snap_1");
    assert.deepEqual(fake.seen.map((s) => [s.method, s.path]), [["GET", "/v1/boxes/text"], ["POST", "/v1/boxes/text/snapshots"], ["GET", "/v1/snapshots/snap_1"], ["POST", "/v1/boxes"]]);
    assert.deepEqual(JSON.parse(fake.seen[3]!.body), { snapshot: "snap_1", start_command: "", sleep_after_seconds: 0 });
  });

  it("says when a snapshot fails or takes too long", async () => {
    const fake = await fakeApi(snapshotWith({ status: "failed", error: "The disk is full." }), snapshotWith({ status: "saving" }));
    const kooka = open(fake.url);
    await assert.rejects((await kooka.snapshots.get("a")).wait(), (e: KookaBoxError) => e.code === "snapshot_failed" && e.message === "The disk is full.");
    await assert.rejects((await kooka.snapshots.get("a")).wait({ timeoutSeconds: 0 }), fails("timeout"));
  });

  it("makes preview links", async () => {
    const fake = await fakeApi(boxWith({ preview_url_template: "https://{port}-abc.kookabox.app", preview_key: null }));
    const box = await open(fake.url).boxes.get("abc");
    assert.equal(box.previewUrl(8000), "https://8000-abc.kookabox.app");
    for (const port of [0, 70000, 1.5]) assert.throws(() => box.previewUrl(port), fails("invalid_options"));
  });

  it("waits for packages, and says when they fail", async () => {
    const packages = (status: string, error: string | null = null) => boxWith({ packages: { npm: [], pip: ["x"], status, error } });
    const fake = await fakeApi(packages("installing"), packages("installed"), packages("failed", "No such package."), packages("installing"));
    const kooka = open(fake.url);
    assert.equal((await (await kooka.boxes.get("a")).waitForPackages()).packages!.status, "installed");
    await assert.rejects((await kooka.boxes.get("a")).waitForPackages(), /No such package/);
    await assert.rejects((await kooka.boxes.get("a")).waitForPackages({ timeoutSeconds: 0 }), fails("timeout"));
  });

  it("waits for a repo", async () => {
    const repo = (status: string, error: string | null = null) => boxWith({ repo: { name: "a/b", branch: null, status, error } });
    const fake = await fakeApi(repo("downloading"), repo("ready"), repo("failed", "No such repo."), repo("downloading"));
    const kooka = open(fake.url);
    assert.equal((await (await kooka.boxes.create({ repo: { name: "a/b" } })).waitForRepo()).repo!.status, "ready");
    assert.deepEqual(JSON.parse(fake.seen[0]!.body as string).repo, { name: "a/b" });
    await assert.rejects((await kooka.boxes.get("a")).waitForRepo(), /No such repo/);
    await assert.rejects((await kooka.boxes.get("a")).waitForRepo({ timeoutSeconds: 0 }), fails("timeout"));
  });

  it("sends files as they are", async () => {
    const fake = await fakeApi();
    const box = await open(fake.url).boxes.get("a");
    await box.files.write("/workspace/a & b.txt", "h\u00e9llo\n");
    await box.files.write("/x", new Uint8Array([104, 105]));
    assert.deepEqual(fake.seen.slice(1).map((s) => [s.query.get("path"), s.body]), [["/workspace/a & b.txt", "h\u00e9llo\n"], ["/x", "hi"]]);
  });
});
