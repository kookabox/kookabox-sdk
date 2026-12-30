// The SDK against the real API. Makes one small box and deletes it.
//   KOOKABOX_API_KEY=... npm run test:live
// The key can also be in typescript/.env, with KOOKABOX_API_URL for another address. LONG=600 also runs a command of that many seconds.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { KookaBox, KookaBoxError, type Box } from "../src/index.js";

if (existsSync(".env")) process.loadEnvFile(".env");
const kooka = new KookaBox();
let box: Box;

describe("the real API", () => {
  before(async () => {
    box = await kooka.boxes.create({ name: "sdk-test", metadata: { made_by: "sdk test" }, cpu: 0.25, memoryMb: 256, repo: { name: "octocat/Hello-World" }, sleepAfterSeconds: 900, secrets: { SDK_TEST: "s3" } });
  });
  after(() => box?.delete());

  it("runs commands", async () => {
    assert.deepEqual([box.status, box.metadata], ["running", { made_by: "sdk test" }]);
    const ok = await box.run("echo one\necho two >&2; pwd; echo $SDK_TEST");
    assert.deepEqual([ok.exitCode, ok.stdout, ok.stderr], [0, "one\n/workspace\ns3\n", "two\n"]);
    assert.equal((await box.run("exit 7")).exitCode, 7);
    assert.equal((await box.run("sleep 5", { timeoutSeconds: 1 })).timedOut, true);
  });

  it("gets a GitHub repo", async () => {
    await box.waitForRepo({ timeoutSeconds: 60 });
    assert.deepEqual([box.repo!.name, box.repo!.status], ["octocat/Hello-World", "ready"]);
    assert.match((await box.run("find /workspace -name README")).stdout, /README/);
  });

  it("makes a Full Linux box", async () => {
    assert.equal(box.isolation, "gvisor");
    const full = await kooka.boxes.create({ name: "sdk-test-full", isolation: "microvm", cpu: 0.5, memoryMb: 512, timeoutSeconds: 300, onTimeout: "delete" });
    try {
      assert.deepEqual([full.isolation, (await full.run("sudo id -u")).stdout], ["microvm", "0\n"]);
    } finally {
      await full.delete();
    }
  });

  it("keeps files, text and bytes", async () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i * 7);
    assert.equal((await box.files.write("/workspace/a/b & c.bin", bytes)).size, bytes.length);
    assert.deepEqual(await box.files.readBytes("/workspace/a/b & c.bin"), bytes);
    await box.files.write("/workspace/h.txt", "h\u00e9llo\n");
    assert.equal(await box.files.read("/workspace/h.txt"), "h\u00e9llo\n");
    const tar = await box.files.readBytes("/workspace/a", { format: "tar" });
    assert.ok((await box.files.write("/workspace/copy", tar, { format: "tar" })).entries! >= 1);
    await assert.rejects(box.files.read("/workspace/none"), (e: KookaBoxError) => e.code === "not_found");
  });

  it("shows a web app", async () => {
    await box.files.write("/workspace/site/index.html", "from the sdk");
    await box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site");
    let text = "";
    for (let i = 0; i < 10 && text !== "from the sdk"; i++) {
      await new Promise((r) => setTimeout(r, 500));
      text = await (await fetch(box.previewUrl(8000), { headers: { "X-Kookabox-Skip-Warning": "1" } })).text();
    }
    assert.equal(text, "from the sdk");
  });

  it("makes its links private", async () => {
    const get = async (url: string) => { const r = await fetch(url, { headers: { "X-Kookabox-Skip-Warning": "1" } }); return [r.status, r.status === 200 ? await r.text() : ""]; };
    const open = box.previewUrl(8000);
    await box.setPrivatePreviews(true);
    const first = box.previewUrl(8000);
    assert.deepEqual([await get(open), await get(first)], [[403, ""], [200, "from the sdk"]]);
    await box.newPreviewKey();
    assert.deepEqual([await get(first), await get(box.previewUrl(8000))], [[403, ""], [200, "from the sdk"]]);
    await box.setPrivatePreviews(false);
    assert.equal(box.previewUrl(8000), open);
    assert.deepEqual(await get(open), [200, "from the sdk"]);
  });

  it("limits which websites it can reach", async () => {
    const get = async (url: string) => (await box.run("curl -s -m 10 -o /dev/null -w '%{http_code}' " + url)).stdout;
    await box.setNetwork({ mode: "list", allow: ["example.com"] });
    assert.deepEqual([await get("https://example.com"), await get("https://pypi.org")], ["200", "000"]);
    const { mode, allow, refused } = await box.getNetwork();
    assert.deepEqual([mode, allow, refused.map((r) => r.name)], ["list", ["example.com"], ["pypi.org"]]);
    await box.setNetwork({ mode: "open" });
    assert.equal(await get("https://pypi.org"), "200");
  });

  it("changes settings", async () => {
    await box.setTimeout(3600, { onTimeout: "delete" });
    assert.deepEqual([box.timeoutSeconds, box.onTimeout], [3600, "delete"]);
    await box.removeTimeout();
    assert.equal(box.timeoutSeconds, null);
    await box.setStartCommand("echo started; sleep 100");
    await box.setSleep(600, { wakeOnVisit: true });
    assert.deepEqual([box.sleepAfterSeconds, box.wakeOnVisit], [600, true]);
    await box.restartStartCommand();
    assert.equal(box.startCommand?.command, "echo started; sleep 100");
    await new Promise((r) => setTimeout(r, 1500));
    assert.match(await box.startCommandOutput(), /started/);
    await box.setSleep(600, { wakeOnVisit: false });
    await box.removeStartCommand();
    assert.equal(box.startCommand, null);
    assert.deepEqual((await box.secrets.set({ OTHER: "x" })).map((s) => s.name).sort(), ["OTHER", "SDK_TEST"]);
    await box.secrets.delete("OTHER");
    assert.deepEqual((await box.secrets.list()).map((s) => s.name), ["SDK_TEST"]);
  });

  it("shows output while a command runs", async () => {
    const at: number[] = [];
    const seen: string[] = [];
    const result = await box.run('for i in 1 2 3; do echo "$WHO $i"; sleep 1; done; echo oh >&2; exit 4', { env: { WHO: "h\u00e9" }, onStdout: (text) => void (seen.push(text), at.push(Date.now())), onStderr: (text) => void seen.push(text) });
    assert.deepEqual(result, { exitCode: 4, stdout: "h\u00e9 1\nh\u00e9 2\nh\u00e9 3\n", stderr: "oh\n", timedOut: false });
    assert.equal(seen.join(""), result.stdout + result.stderr);
    assert.ok(at.at(-1)! - at[0]! > 1200, "not live: " + at);
    assert.equal((await box.run("echo a; sleep 9", { timeoutSeconds: 1, onStdout: () => {} })).timedOut, true);
    assert.equal((await box.run("true", { cwd: "/none", onStdout: () => {} })).exitCode, 127);
    await box.run("(sleep 6; touch /tmp/late) & echo go; wait", { signal: AbortSignal.timeout(3000), onStdout: () => {} }).catch((e) => assert.equal(e.name, "TimeoutError"));
    await new Promise((r) => setTimeout(r, 6000));
    assert.equal((await box.run("ls /tmp/late")).exitCode, 2);
  });

  it("runs programs in the background", async () => {
    const echo = await box.programs.start("while read -r x; do echo got $x; done; echo bye; exit 5", { stdin: true });
    assert.deepEqual([echo.status, echo.exitCode], ["running", null]);
    const reading = (async () => { let all = ""; for await (const part of echo.output()) all += part.text; return all; })();
    await Promise.all([echo.write("one\n"), echo.write("two\n"), echo.write("three\n"), echo.closeInput()]);
    assert.equal(await reading, "got one\ngot two\ngot three\nbye\n");
    assert.deepEqual([(await echo.wait()).exitCode, echo.endedBy], [5, "itself"]);
    await assert.rejects(echo.write("x"), (e: KookaBoxError) => e.code === "program_ended");

    // Reading stops and goes on: no gap, no doubles.
    const count = await box.programs.start("i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo $i; sleep 0.1; done");
    let cursor: string | undefined, all = "";
    for (let round = 0; round < 3; round++) {
      let pieces = 0;
      for await (const part of count.output({ cursor })) {
        all += part.text;
        cursor = part.cursor;
        if (round < 2 && ++pieces === 5) break;
      }
    }
    assert.equal(all, Array.from({ length: 40 }, (_, i) => i + 1 + "\n").join(""));

    const forever = await box.programs.start("echo up; sleep 1000", { env: { A: "secret-7391" } });
    assert.ok((await box.programs.list()).some((p) => p.id === forever.id && p.status === "running"));
    assert.doesNotMatch(JSON.stringify(await box.programs.get(forever.id)), /7391/);
    let now = "";
    for (let i = 0; i < 10 && !now; i++) for await (const part of forever.output({ follow: false })) now += part.text;
    assert.equal(now, "up\n");
    await assert.rejects(forever.wait({ timeoutSeconds: 1 }), (e: KookaBoxError) => e.code === "timeout");
    await forever.stop();
    assert.deepEqual([(await forever.wait()).endedBy, forever.exitCode], ["stop", 143]);
    assert.equal((await (await box.programs.start("sleep 1000", { timeoutSeconds: 1 })).wait()).endedBy, "time_limit");
  });

  it("copies the box, with its secrets", async () => {
    const copy = await box.copy({ name: "sdk-test-twin" });
    try {
      assert.deepEqual([copy.name, copy.snapshotId, copy.sleepAfterSeconds], ["sdk-test-twin", null, 600]);
      assert.notEqual((await copy.run("echo $SDK_TEST")).stdout, "\n");
    } finally {
      await copy.delete();
    }
  });

  it("saves a snapshot, and starts a box from it", async () => {
    const snapshot = await box.saveSnapshot({ name: "sdk-test" });
    let copy: Box | undefined;
    try {
      await snapshot.wait();
      assert.deepEqual([snapshot.name, snapshot.boxId, snapshot.sleepAfterSeconds, snapshot.secretNames], ["sdk-test", box.id, 600, ["SDK_TEST"]]);
      assert.ok((await kooka.snapshots.list()).some((s) => s.id === snapshot.id));
      copy = await kooka.boxes.create({ name: "sdk-test-copy", snapshot: snapshot.id, cpu: 0.25, memoryMb: 256, sleepAfterSeconds: 0 });
      assert.deepEqual([copy.snapshotId, copy.sleepAfterSeconds], [snapshot.id, null]);
      assert.equal((await copy.run("cat h.txt; echo $SDK_TEST")).stdout, "h\u00e9llo\n\n");
      await assert.rejects(snapshot.delete(), (e: KookaBoxError) => e.code === "snapshot_conflict");
    } finally {
      await copy?.delete();
      await snapshot.delete();
    }
    await assert.rejects(kooka.snapshots.get(snapshot.id), (e: KookaBoxError) => e.code === "not_found");
  });

  it("lists, pauses, stops and starts", async () => {
    assert.ok((await kooka.boxes.list()).some((b) => b.id === box.id));
    assert.equal((await kooka.boxes.get(box.id)).name, "sdk-test");
    assert.ok((await kooka.images.list()).some((i) => i.name === "base"));
    assert.equal((await kooka.images.get("base")).name, "base");
    assert.equal((await kooka.balance()).currency, "aud");
    const program = await box.programs.start("sleep 500");
    assert.deepEqual([(await box.pause()).status, box.programsSaved], ["paused", true]);
    assert.deepEqual([(await box.resume()).status, box.programsSaved], ["running", false]);
    assert.equal((await box.programs.get(program.id)).status, "running");
    assert.equal((await box.stop()).status, "stopped");
    assert.equal((await box.start()).status, "running");
    assert.equal(await box.files.read("/workspace/h.txt"), "h\u00e9llo\n");
  });

  it("gives the API's errors", async () => {
    await assert.rejects(kooka.boxes.get("000000000000"), (e: KookaBoxError) => e.code === "not_found" && e.status === 404);
    await assert.rejects(new KookaBox({ apiKey: "kb_live_wrong" }).boxes.list(), (e: KookaBoxError) => e.code === "unauthorized");
  });

  it("waits for a long command", { skip: !process.env.LONG }, async () => {
    const seconds = Number(process.env.LONG);
    assert.equal((await box.run("sleep " + seconds + "; echo done", { timeoutSeconds: seconds + 20 })).stdout, "done\n");
  });
});
