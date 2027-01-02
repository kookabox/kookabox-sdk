// The tool against the real API. Makes small boxes and deletes them.
//   KOOKABOX_API_KEY=... npm run test:live
// The key can also be in cli/.env, with KOOKABOX_API_URL for another address.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { folder, kookabox } from "./kit.js";

if (existsSync(".env")) process.loadEnvFile(".env");
const how = { url: process.env.KOOKABOX_API_URL || "https://api.kookabox.dev", key: process.env.KOOKABOX_API_KEY! };
const here = folder(), name = "cli-test-" + Date.now().toString(36);
const run = (...args: string[]) => kookabox(args, { ...how, cwd: here });
const works = async (...args: string[]) => { const { code, stdout, stderr } = await run(...args); assert.equal(code, 0, args.join(" ") + ": " + stderr); return { stdout, stderr }; };

describe("the real API", () => {
  before(async () => void (await works("create", "--name", name, "--cpu", "0.25", "--memory", "256", "--sleep", "900")));
  after(async () => void (await works("rm", name, "--yes")));

  it("runs a command", async () => {
    assert.match((await works("ls")).stdout, new RegExp(name + " +[a-f0-9]{12} +running"));
    assert.deepEqual(await run("run", name, "--", "echo one; echo two >&2; exit 5"), { code: 5, stdout: "one\n", stderr: "two\n" });
    assert.equal((await works("run", name, "printf", "%s|", "two words", "it's")).stdout, "two words|it's|");
    assert.equal((await run("run", name, "--timeout", "1", "sleep 9")).code, 124);
    assert.equal((await works("run", name, "--", "head -c 9000000 /dev/zero | tr '\\0' a")).stdout.length, 9_000_000);
  });

  it("changes, pauses and resumes a box", async () => {
    await works("set", name, "--no-internet", "--start", "sleep 1000", "--sleep", "600", "--wake", "--time-limit", "3600", "--private");
    assert.equal((await works("run", name, "curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com || true")).stdout, "000");
    const box = JSON.parse((await works("ls", "--json")).stdout).find((b: { name: string }) => b.name === name);
    assert.deepEqual([box.network.mode, box.startCommand.command, box.sleepAfterSeconds, box.wakeOnVisit, box.timeoutSeconds, box.onTimeout, box.privatePreviews], ["none", "sleep 1000", 600, true, 3600, "stop", true]);
    assert.match((await works("open", name, "3000", "--print")).stdout, /\?kookabox_key=/);
    await works("set", name, "--internet", "--no-wake", "--start", "off", "--time-limit", "off", "--public");
    assert.equal((await works("run", name, "curl -s -m 9 -o /dev/null -w '%{http_code}' https://example.com")).stdout, "200");
    assert.match((await works("pause", name)).stderr, /with its programs saved/);
    assert.match((await works("show", name)).stdout, /Status +paused\. Its programs are saved/);
    assert.match((await works("ls")).stdout, new RegExp(name + " .*paused"));
    await works("resume", name);
    assert.match((await works("images")).stdout, /^base /m);
    await works("balance");
    assert.match((await works("audit", name, "--about", "command")).stdout, /command\.run +\S+ +exit code 5/);
  });

  it("makes a box with a GitHub repo", async () => {
    const id = (await works("create", "--repo", "octocat/Hello-World", "--cpu", "0.25", "--memory", "256")).stdout.trim();
    try {
      assert.match((await works("run", id, "find /workspace -name README")).stdout, /README/);
      assert.match((await works("show", id)).stdout, /GitHub repo +octocat\/Hello-World \(ready\)/);
    } finally {
      await works("rm", id, "--yes");
    }
  });

  it("makes a Full Linux box", async () => {
    const id = (await works("create", "--full-linux", "--cpu", "0.5", "--memory", "512")).stdout.trim();
    try {
      assert.equal((await works("run", id, "sudo id -u")).stdout.trim(), "0");
      assert.match((await works("show", id)).stdout, /Kind +Full Linux/);
    } finally {
      await works("rm", id, "--yes");
    }
  });

  it("copies a folder there and back", async () => {
    mkdirSync(join(here, "app", "sub"), { recursive: true });
    writeFileSync(join(here, "app", "sub", "h\u00e9 llo.txt"), "hi\n");
    writeFileSync(join(here, "app", "big.bin"), new Uint8Array(95_000_000).map((_, i) => (i * 7919) >> 5)); // more than one upload may have
    await works("cp", "app", name + ":app");
    await works("cp", name + ":app", "back");
    assert.deepEqual(readdirSync(join(here, "back"), { recursive: true }).sort(), readdirSync(join(here, "app"), { recursive: true }).sort());
    assert.ok(readFileSync(join(here, "app", "big.bin")).equals(readFileSync(join(here, "back", "big.bin"))));
    assert.equal((await works("run", name, "ls /tmp/.kookabox-* 2>/dev/null; cat 'app/sub/h\u00e9 llo.txt'")).stdout, "hi\n");
  });

  it("saves a box and starts one from it", async () => {
    const id = (await works("snapshot", name, "--name", name)).stdout.trim();
    try {
      const copy = (await works("create", "--snapshot", name, "--cpu", "0.25", "--memory", "256")).stdout.trim();
      try {
        assert.equal((await works("run", copy, "cat app/sub/*")).stdout, "hi\n");
      } finally {
        await works("rm", copy, "-y");
      }
    } finally {
      await works("snapshots", "rm", id, "-y");
    }
  });

  it("tries a folder in a new box, and deletes the box", async () => {
    const code = folder();
    writeFileSync(join(code, "a.py"), "print(6 * 7)");
    writeFileSync(join(code, ".env"), "SECRET=1");
    const before = (await works("ls")).stdout.split("\n").length;
    const tried = await kookabox(["try", "--no-internet", "--cpu", "0.25", "--memory", "256", "--", "ls -A; python3 a.py; curl -s -m 5 https://example.com || exit 9"], { ...how, cwd: code });
    assert.deepEqual([tried.code, tried.stdout], [9, "a.py\n42\n"], tried.stderr);
    assert.equal((await works("ls")).stdout.split("\n").length, before);
  });
});
