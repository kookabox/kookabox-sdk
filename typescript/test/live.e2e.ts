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
    box = await kooka.boxes.create({ name: "sdk-test", metadata: { made_by: "sdk test" }, cpu: 0.25, memoryMb: 256, sleepAfterSeconds: 900, secrets: { SDK_TEST: "s3" } });
  });
  after(() => box?.delete());

  it("runs commands", async () => {
    assert.deepEqual([box.status, box.metadata], ["running", { made_by: "sdk test" }]);
    const ok = await box.run("echo one\necho two >&2; pwd; echo $SDK_TEST");
    assert.deepEqual([ok.exitCode, ok.stdout, ok.stderr], [0, "one\n/workspace\ns3\n", "two\n"]);
    assert.equal((await box.run("exit 7")).exitCode, 7);
    assert.equal((await box.run("sleep 5", { timeoutSeconds: 1 })).timedOut, true);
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
    await box.run("nohup python3 -m http.server 8000 --bind 0.0.0.0 --directory site > /tmp/web.log 2>&1 &");
    let text = "";
    for (let i = 0; i < 10 && text !== "from the sdk"; i++) {
      await new Promise((r) => setTimeout(r, 500));
      text = await (await fetch(box.previewUrl(8000), { headers: { "X-Kookabox-Skip-Warning": "1" } })).text();
    }
    assert.equal(text, "from the sdk");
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

  it("lists, pauses, stops and starts", async () => {
    assert.ok((await kooka.boxes.list()).some((b) => b.id === box.id));
    assert.equal((await kooka.boxes.get(box.id)).name, "sdk-test");
    assert.ok((await kooka.images.list()).some((i) => i.name === "base"));
    assert.equal((await kooka.images.get("base")).name, "base");
    assert.equal((await kooka.balance()).currency, "aud");
    assert.equal((await box.pause()).status, "paused");
    assert.equal((await box.resume()).status, "running");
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
