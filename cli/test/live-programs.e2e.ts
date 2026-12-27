// Background programs and one box's details, against the real API. See live.e2e.ts, which can run at the same time.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { folder, kookabox } from "./kit.js";

if (existsSync(".env")) process.loadEnvFile(".env");
const how = { url: process.env.KOOKABOX_API_URL || "https://api.kookabox.dev", key: process.env.KOOKABOX_API_KEY! };
const here = folder(), name = "cli-programs-" + Date.now().toString(36);
const run = (...args: string[]) => kookabox(args, { ...how, cwd: here, env: { FROM_HERE: "f00", CLI_TOKEN: "s3cret" } });
const works = async (...args: string[]) => { const { code, stdout, stderr } = await run(...args); assert.equal(code, 0, args.join(" ") + ": " + stderr); return { stdout, stderr }; };
const start = async (...args: string[]) => (await works("run", name, "--background", ...args)).stdout.trim();

describe("the real API: background programs", () => {
  before(async () => void (await works("create", "--name", name, "--label", "made-by=cli test, two", "--cpu", "0.25", "--memory", "256", "--sleep", "900", "--start", "echo begun; date +%s%N; sleep 1000", "--secret", "CLI_TOKEN")));
  after(async () => void (await works("rm", name, "--yes")));

  it("runs a command in a folder, with variables", async () => {
    await works("run", name, "mkdir -p 'my app/sub'");
    assert.equal((await works("run", name, "--cwd", "my app/sub", "--env", "A=x,y=z", "--env", "FROM_HERE", "--", "pwd; echo $A $FROM_HERE")).stdout, "/workspace/my app/sub\nx,y=z f00\n");
    assert.equal((await works("run", name, "--cwd", "/etc", "pwd")).stdout, "/etc\n");
  });

  it("starts, lists, follows and stops programs", async () => {
    await works("run", name, "mkdir -p 'my app'");
    const [short, long, stubborn, late] = await Promise.all([
      start("--cwd", "my app", "--env", "A=b", "--", "pwd; echo $A; echo oops >&2; sleep 4; echo done; exit 3"),
      start("sleep 1000"), start("--", "trap '' TERM INT; while :; do sleep 1; done"), start("--timeout", "1", "sleep 100"),
    ]) as [string, string, string, string];
    assert.match((await works("ps", name)).stdout, new RegExp("^" + long + " +running .*sleep 1000$", "m"));
    assert.deepEqual(await run("logs", name, short, "--follow"), { code: 0, stdout: "/workspace/my app\nb\ndone\n", stderr: "oops\nIt ended, exit code 3.\n" });
    assert.equal((await works("logs", name, short)).stdout, "/workspace/my app\nb\ndone\n");
    assert.match((await works("kill", name, stubborn, "--signal", "INT")).stderr, /Asked/);
    const kills = await Promise.all([short, long, stubborn].map((id) => works("kill", name, id)));
    assert.match(kills[0]!.stderr, /had ended already/);
    assert.match(kills[1]!.stderr, /Stopped/);
    assert.match(kills[2]!.stderr, /Stopped/, "TERM forces it after 10 seconds");
    const all = JSON.parse((await works("ps", name, "--json")).stdout) as { id: string; status: string; endedBy: string; exitCode: number }[];
    assert.deepEqual([short, long, stubborn].map((id) => { const p = all.find((x) => x.id === id)!; return [p.status, p.endedBy]; }), [["ended", "itself"], ["ended", "stop"], ["ended", "stop"]]);
    assert.match((await works("logs", name, late, "--follow")).stderr, /ran out of time, exit code 124/);
    assert.deepEqual([(await run("logs", name, "nope")).code, (await run("kill", name, "nope")).code], [1, 1]);
  });

  it("shows the box, and restarts its start command", async () => {
    const first = (await works("logs", name)).stdout;
    assert.match(first, /\nbegun\n\d+\n$/);
    await works("restart", name);
    let again = first;
    for (let i = 0; i < 20 && again === first; i++) again = (await works("logs", name)).stdout;
    assert.notEqual(again, first);
    await works("set", name, "--allow", "example.com");
    await run("run", name, "curl -s -m 5 https://example.org");
    const { stdout } = await works("show", name);
    for (const line of [/^Status +running$/m, /^Labels +made-by=cli test, two$/m, /^Start command +echo begun.*\(running\)$/m, /^Websites +only example\.com$/m, /^Refused +example\.org$/m, /^Secrets +CLI_TOKEN$/m]) assert.match(stdout, line);
    assert.doesNotMatch(stdout, /s3cret/);
    await works("stop", name);
    const off = JSON.parse((await works("show", name, "--json")).stdout);
    assert.deepEqual([off.status, off.secretNames, off.network.mode], ["stopped", ["CLI_TOKEN"], "list"]);
    assert.match((await works("ps", name)).stdout, /sleep 1000/);
  });
});
