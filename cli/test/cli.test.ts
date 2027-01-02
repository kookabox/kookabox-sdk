import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { create, list, WriteEntry } from "tar";
import { commandLine, readArgs } from "../src/args.js";
import { isFolderName, placeOf } from "../src/copy.js";
import { VERSION } from "../src/version.js";
import { boxOf, folder, KEY, kookabox, listOf, live, problem, serve } from "./kit.js";

const windows = process.platform === "win32";
const sent = (api: Awaited<ReturnType<typeof serve>>, call: string) => JSON.parse(String(api.seen.find((s) => s.method + " " + s.path === call)!.body));
const EXEC = "POST /v1/boxes/0123456789ab/exec";
const bytes = async (entries: WriteEntry[]) => new Uint8Array(await new Response(create({}, entries)).arrayBuffer());

describe("what is typed", { concurrency: 4 }, () => {
  it("finds options, words and the command for the box", () => {
    const options = { json: "flag", timeout: "number", allow: "list", name: "text" } as const;
    const read = (line: string, after?: number) => { const { flag, text, number, list, words, command } = readArgs(line.split(" "), options, after); return [[...flag], text, number, list, words, command]; };
    assert.deepEqual(read("demo --json --timeout 5 -- npm test --json", 1), [["json"], {}, { timeout: 5 }, {}, ["demo"], ["npm", "test", "--json"]]);
    assert.deepEqual(read("demo --json npm test --all -- x", 1), [["json"], {}, {}, {}, ["demo"], ["npm", "test", "--all", "--", "x"]], "PowerShell takes -- away");
    assert.deepEqual(read("--allow a.com,b.com --allow=c.com --name=x=y"), [[], { name: "x=y" }, {}, { allow: ["a.com", "b.com", "c.com"] }, [], []]);
    for (const wrong of ["--no", "--name", "--timeout x", "--json=1", "-x", "--constructor"]) assert.throws(() => read(wrong), /option|value|number/, wrong);
  });

  it("keeps each argument one argument", () => {
    assert.equal(commandLine(["cd app && ls"]), "cd app && ls");
    assert.equal(commandLine(["echo", "two words", "it's", "", "$HOME", "a=b"]), "echo 'two words' 'it'\\''s' '' '$HOME' a=b");
  });

  it("tells a place in a box from one here", () => {
    assert.deepEqual(placeOf("demo:site"), { box: "demo", path: "/workspace/site" });
    assert.deepEqual(placeOf("demo:"), { box: "demo", path: "/workspace/" });
    assert.deepEqual(placeOf("demo:/etc/"), { box: "demo", path: "/etc/" });
    assert.deepEqual(placeOf("./a:b"), { path: "./a:b" });
    if (windows) assert.deepEqual(placeOf("C:\\a.txt"), { path: "C:\\a.txt" });
    assert.deepEqual(["", ".", "..", "a/", "a/..", "a", ".env", "a."].map(isFolderName), [true, true, true, true, true, false, false, false]);
  });

  it("explains itself", async () => {
    const [none, help, one, other, wrong, bad, version] = await Promise.all([[], ["--help"], ["help", "cp"], ["run", "demo", "--help"], ["nope"], ["ls", "--nope"], ["--version"]].map((a) => kookabox(a)));
    assert.deepEqual([none!.code, help!.code, one!.code, other!.code, wrong!.code, bad!.code, version!.code], [2, 0, 0, 0, 2, 2, 0]);
    assert.match(help!.stdout, /try +Run a command on a copy/);
    assert.match(one!.stdout, /Copy a file/);
    assert.match(other!.stdout, /exit code is the command's own/);
    assert.match(bad!.stderr, /Unknown option: --nope/);
    assert.equal(version!.stdout, VERSION + "\n");
    assert.equal(VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  });
});

describe("signing in", { concurrency: 4 }, () => {
  it("keeps the key for this address only, never shows it, and forgets it", async () => {
    const api = await serve(), other = await serve(), home = folder(), file = join(home, ".kookabox", "keys.json");
    const login = await kookabox(["login"], { url: api.url, home, key: null, input: KEY + "\n" });
    assert.equal(login.code, 0, login.stderr);
    assert.doesNotMatch(login.stdout + login.stderr, new RegExp(KEY));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { [api.url]: KEY, [api.url + "#user_1"]: KEY });
    assert.deepEqual(readdirSync(join(home, ".kookabox")), ["keys.json"]);
    if (!windows) assert.deepEqual([statSync(file).mode & 0o777, statSync(join(home, ".kookabox")).mode & 0o777], [0o600, 0o700]);

    assert.equal((await kookabox(["ls"], { url: api.url, home, key: null })).code, 0);
    assert.equal(api.seen.at(-1)!.headers.authorization, "Bearer " + KEY);
    assert.match(String(api.seen.at(-1)!.headers["user-agent"]), new RegExp("^kookabox-cli/" + VERSION + " kookabox-ts/"));
    const elsewhere = await kookabox(["ls"], { url: other.url, home, key: null });
    assert.deepEqual([elsewhere.code, other.seen.length], [1, 0]);
    assert.match(elsewhere.stderr, /kookabox login/);

    assert.match((await kookabox(["logout"], { url: api.url, home, key: null })).stderr, /delete it on/);
    assert.equal(existsSync(file), false);
  });

  it("keeps a key for each team, and switches between them", async () => {
    const teams: Record<string, object> = { one: { id: "user_1", team: null, role: "admin" }, two: { id: "user_2", team: "Wattle Salon", role: "member" }, three: { id: "user_3", team: "Gum Tree", role: "admin" } };
    let gone = "";
    const api = await serve(({ path, headers }) => {
      const key = String(headers.authorization).slice("Bearer kb_live_".length);
      if (key === gone) return problem(403, "not_in_account", "You are no longer in this team.");
      return path === "/v1/account" ? { json: { object: "account", ...teams[key] } } : undefined;
    });
    const home = folder(), file = join(home, ".kookabox", "keys.json");
    const run = (args: string[], input?: string) => kookabox(args, { url: api.url, home, key: null, input });
    const inUse = async () => (await run(["ls"]), api.seen.at(-1)!.headers.authorization);

    // From a version before teams: the key alone.
    mkdirSync(join(home, ".kookabox"));
    writeFileSync(file, JSON.stringify({ [api.url]: "kb_live_one" }));
    assert.match((await run(["login"], "kb_live_two")).stderr, /signed in to Wattle Salon/);
    await run(["login"], "kb_live_three");
    const list = await run(["account"]);
    assert.match(list.stdout, /\* +Gum Tree +admin/);
    assert.match(list.stdout, /\n +your own account/);
    assert.match(list.stdout, /\n +Wattle Salon +member/);
    assert.doesNotMatch(list.stdout + list.stderr, /kb_live/);

    assert.match((await run(["account", "wattle salon"])).stderr, /in Wattle Salon now/);
    assert.equal(await inUse(), "Bearer kb_live_two");
    assert.match((await run(["account", "Nobody"])).stderr, /aren't signed in to Nobody/);
    assert.equal((await run(["account", "your own account"])).code, 0);
    assert.equal(await inUse(), "Bearer kb_live_one");

    gone = "two";
    const after = await run(["account"]);
    assert.equal(after.code, 0, after.stderr);
    assert.match(after.stdout, /no longer in this team/);
    assert.match((await run(["logout"])).stderr, /other teams are still here/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))).sort(), [api.url + "#user_2", api.url + "#user_3"]);
    assert.match((await run(["ls"])).stderr, /aren't signed in/);
    assert.equal((await run(["account", "Gum Tree"])).code, 0);
    assert.equal(await inUse(), "Bearer kb_live_three");
  });

  it("works with an API from before teams", async () => {
    const api = await serve(({ path }) => (path === "/v1/account" ? problem(404, "not_found") : undefined)), home = folder();
    assert.equal((await kookabox(["login"], { url: api.url, home, key: null, input: KEY })).code, 0);
    assert.match((await kookabox(["account"], { url: api.url, home, key: null })).stdout, /\* +your account/);
  });

  it("doesn't keep a wrong key", async () => {
    const api = await serve(() => problem(401, "unauthorized")), home = folder();
    const login = await kookabox(["login"], { url: api.url, home, key: null, input: KEY });
    assert.equal(login.code, 1);
    assert.match(login.stderr, /doesn't know this key/);
    assert.equal(existsSync(join(home, ".kookabox")), false);
    assert.equal((await kookabox(["login"], { url: api.url, home, key: null, input: "" })).code, 1);
  });

  it("says what is wrong without the key", async () => {
    const api = await serve(() => problem(401, "unauthorized", "Wrong key."));
    const [refused, away] = await Promise.all([kookabox(["ls"], { url: api.url }), kookabox(["run", "demo", "ls"])]);
    assert.deepEqual([refused.code, away.code], [1, 125]);
    assert.match(refused.stderr, /Wrong key\. Sign in again/);
    assert.match(away.stderr, /couldn't be reached/);
    assert.doesNotMatch(refused.stderr + away.stderr, new RegExp(KEY));
  });
});

describe("boxes", { concurrency: 4 }, () => {
  it("lists them, without tricks in a name and without the preview key", async () => {
    const api = await serve(() => listOf(boxOf({ name: "a\u001b[2Jb\nc", preview_key: "secret-1" }), boxOf({ id: "ffffffffffff", name: null })));
    const [text, asJson] = await Promise.all([kookabox(["ls"], { url: api.url }), kookabox(["ls", "--json"], { url: api.url })]);
    assert.match(text.stdout, /^NAME +ID +STATUS +IMAGE +MADE\na \[2Jb c +0123456789ab +running /);
    assert.equal(text.stdout.trim().split("\n").length, 3);
    assert.deepEqual(JSON.parse(asJson.stdout).map((b: { id: string }) => b.id), ["0123456789ab", "ffffffffffff"]);
    assert.doesNotMatch(asJson.stdout, /secret-1|"files"/);
  });

  it("protects a secret, and only together with its value", async () => {
    const api = await serve(({ method, path }) => (path.endsWith("/secrets") && method === "GET" ? { json: { object: "list", data: [{ name: "KEY_A", object: "secret", updated_at: 1, protected_sites: ["a.com", "b.com"] }, { name: "KEY_B", object: "secret", updated_at: 1, protected_sites: [] }] } } : path.endsWith("/network") ? { json: { object: "network", mode: "open", allow: [], refused: [] } } : undefined));
    const env = { KEY_A: "value-a", KEY_B: "value-b" };
    const [made, off, alone, empty, shown] = await Promise.all([["create", "--secret", "KEY_A,KEY_B", "--protect", "KEY_A=a.com, b.com"], ["set", "demo", "--secret", "KEY_B", "--protect", "KEY_B=off"], ["set", "demo", "--protect", "KEY_A=a.com"], ["create", "--secret", "KEY_A", "--protect", "KEY_A"], ["show", "demo"]].map((a) => kookabox(a, { url: api.url, env })));
    assert.deepEqual([made!.code, off!.code], [0, 0], made!.stderr + off!.stderr);
    const bodies = api.seen.filter((r) => r.method === "POST").map((r) => JSON.parse(String(r.body)));
    assert.deepEqual(bodies.find((b) => b.secrets.KEY_A), { secrets: { KEY_A: "value-a", KEY_B: "value-b" }, protected_sites: { KEY_A: ["a.com", "b.com"] } });
    assert.deepEqual(bodies.find((b) => !b.secrets.KEY_A), { secrets: { KEY_B: "value-b" }, protected_sites: { KEY_B: [] } });
    assert.match(alone!.stderr, /add --secret KEY_A/);
    assert.match(empty!.stderr, /its sites, such as/);
    assert.match(shown!.stdout, /Secrets +KEY_A \(protected, only for a\.com and b\.com\), KEY_B\n/);
  });

  it("starts with a GitHub repo", async () => {
    const repo = (status: string, error: string | null = null) => ({ json: boxOf({ repo: { name: "a/b", branch: null, status, error } }) });
    const good = await serve(({ method }) => repo(method === "POST" ? "downloading" : "ready")), bad = await serve(() => repo("failed", "No such repo."));
    const [made, failed, alone, wrong] = await Promise.all([
      kookabox(["create", "--repo", "https://github.com/a/b.git", "--branch", "v1"], { url: good.url }), kookabox(["create", "--repo", "a/b"], { url: bad.url }),
      kookabox(["create", "--branch", "v1"], { url: good.url }), kookabox(["create", "--repo", "b"], { url: good.url }),
    ]);
    assert.equal(made!.code, 0, made!.stderr);
    assert.match(made!.stderr, /Downloading a\/b/);
    assert.deepEqual(good.seen.filter((r) => r.method === "POST").map((r) => JSON.parse(String(r.body)).repo), [{ name: "a/b", branch: "v1" }]);
    assert.match(failed!.stderr, /The box is there, but its repo couldn't be downloaded: No such repo/);
    assert.match(alone!.stderr, /--branch needs --repo/);
    assert.match(wrong!.stderr, /owner\/name/);
  });

  it("makes a Full Linux box", async () => {
    const api = await serve(({ method }) => (method === "POST" ? { json: boxOf({ isolation: "microvm" }) } : listOf(boxOf({ isolation: "microvm" }))));
    const light = await serve(() => ({ json: boxOf({ isolation: "gvisor" }) }));
    const [made, plain] = await Promise.all([kookabox(["create", "--full-linux"], { url: api.url }), kookabox(["create"], { url: light.url })]);
    assert.deepEqual([made!.code, plain!.code], [0, 0], made!.stderr + plain!.stderr);
    assert.equal(JSON.parse(String(api.seen.find((r) => r.method === "POST")!.body)).isolation, "microvm");
    assert.equal("isolation" in JSON.parse(String(light.seen.find((r) => r.method === "POST")!.body)), false);
  });

  it("says what became of a paused box's programs", async () => {
    const paused = (programs_saved: boolean) => serve(({ path }) => (path === "/v1/boxes" ? listOf(boxOf()) : path.endsWith("/pause") ? { json: boxOf({ status: "paused", programs_saved }) } : undefined));
    const [saved, not] = await Promise.all((await Promise.all([paused(true), paused(false)])).map((api) => kookabox(["pause", "demo"], { url: api.url })));
    assert.match(saved!.stderr, /Paused, with its programs saved: demo/);
    assert.match(not!.stderr, /price of a running box/);
  });

  it("asks for the id when two have the same name", async () => {
    const api = await serve(({ method, path }) => (method + path === "GET/v1/boxes" ? listOf(boxOf(), boxOf({ id: "ffffffffffff" })) : undefined));
    const [name, id, none] = await Promise.all([["stop", "demo"], ["stop", "ffffffffffff"], ["stop", "nope"]].map((a) => kookabox(a, { url: api.url })));
    assert.match(name!.stderr, /2 boxes with the name demo.*0123456789ab, ffffffffffff/);
    assert.match(none!.stderr, /no box with the name or id nope/);
    assert.deepEqual([name!.code, id!.code, none!.code], [1, 0, 1]);
    assert.deepEqual(api.calls().filter((c) => c.startsWith("POST")), ["POST /v1/boxes/ffffffffffff/stop"]);
  });

  it("makes one, with all it can have", async () => {
    const api = await serve();
    const made = await kookabox(["create", "--name", "demo", "--image", "base", "--cpu", "0.5", "--memory", "512", "--disk", "2048", "--npm", "a,b", "--pip", "c", "--sleep", "600", "--start", "npm start", "--allow", "packages,x.com", "--private", "--secret", "MY_SECRET", "--wake", "--delete-after", "3600", "--spend-limit", "5"], { url: api.url, env: { MY_SECRET: "s3cret" } });
    assert.deepEqual([made.code, made.stdout], [0, "0123456789ab\n"], made.stderr);
    assert.deepEqual(sent(api, "POST /v1/boxes"), {
      name: "demo", image: "base", resources: { cpu: 0.5, memory_mb: 512, disk_mb: 2048 }, packages: { npm: ["a", "b"], pip: ["c"] }, sleep_after_seconds: 600, start_command: "npm start",
      network: { mode: "list", allow: ["packages", "x.com"] }, private_previews: true, secrets: { MY_SECRET: "s3cret" }, wake_on_visit: true, timeout_seconds: 3600, on_timeout: "delete", spend_limit: 5,
    });
    const [missing, typed, both] = await Promise.all([["--secret", "NOT_SET"], ["--secret", "A=b"], ["--allow", "a.com", "--no-internet"]].map((a) => kookabox(["create", ...a], { url: api.url })));
    assert.deepEqual([missing!.code, typed!.code, both!.code], [2, 2, 2]);
    assert.match(typed!.stderr, /history/);
  });

  it("changes one, only what is named", async () => {
    const api = await serve(({ method, path }) => (method + path === "GET/v1/boxes" ? listOf(boxOf({ sleep_after_seconds: null })) : undefined));
    const set = async (...args: string[]) => {
      const from = api.seen.length, { code, stderr } = await kookabox(["set", "demo", ...args], { url: api.url, env: { TOKEN: "s3cret" } });
      assert.doesNotMatch(stderr, /s3cret/);
      return [code, ...api.seen.slice(from).filter((s) => s.method !== "GET").map((s) => s.method + " " + s.path.replace("/v1/boxes/0123456789ab", "") + (s.body.length ? " " + s.body : ""))];
    };
    assert.deepEqual(await set("--wake", "--sleep", "600", "--start", "npm start"), [0, 'POST /start-command {"command":"npm start"}', 'POST /sleep {"sleep_after_seconds":600,"wake_on_visit":true}']);
    assert.deepEqual(await set("--sleep", "600"), [0, 'POST /sleep {"sleep_after_seconds":600}']);
    assert.deepEqual(await set("--start", "off", "--sleep", "off", "--time-limit", "off", "--spend-limit", "off"), [0, "DELETE /sleep", "DELETE /start-command", "DELETE /timeout", "DELETE /spend-limit"]);
    assert.deepEqual(await set("--delete-after", "3600", "--spend-limit", "2.5", "--allow", "a.com,packages"), [0, 'POST /timeout {"timeout_seconds":3600,"on_timeout":"delete"}', 'POST /spend-limit {"spend_limit":2.5}', 'POST /network {"mode":"list","allow":["a.com","packages"]}']);
    assert.deepEqual(await set("--time-limit", "60", "--internet", "--public"), [0, 'POST /timeout {"timeout_seconds":60,"on_timeout":"stop"}', 'POST /network {"mode":"open"}', 'POST /preview-access {"private":false}']);
    assert.deepEqual(await set("--new-link", "--no-internet", "--remove-secret", "OLD"), [0, 'POST /network {"mode":"none"}', 'POST /preview-access {"new_key":true}', "DELETE /secrets/OLD"]);
    assert.deepEqual(await set("--delete-after-stop", "86400"), [0, 'POST /delete-after-stop {"delete_after_stopped_seconds":86400}']);
    assert.deepEqual(await set("--delete-after-stop", "off"), [0, "DELETE /delete-after-stop"]);
    for (const wrong of [[], ["--delete-after-stop", "x"], ["--sleep", "x"], ["--wake"], ["--private", "--public"], ["--internet", "--no-internet"], ["--time-limit", "60", "--delete-after", "60"], ["--secret", "NOT_SET", "--sleep", "600"]]) assert.deepEqual(await set(...wrong), [2], wrong.join(" "));
  });

  it("sets secrets without showing them, and says what was done before an error", async () => {
    const api = await serve(({ path, method }) => (path.endsWith("/secrets") && method === "POST" ? { json: { object: "list", data: [{ name: "TOKEN", updated_at: 1 }] } } : path.endsWith("/network") ? problem(409, "box_not_running", "Start it first.") : undefined));
    const ok = await kookabox(["set", "demo", "--secret", "TOKEN"], { url: api.url, env: { TOKEN: "s3cret" } });
    assert.deepEqual([ok.code, sent(api, "POST /v1/boxes/0123456789ab/secrets")], [0, { secrets: { TOKEN: "s3cret" } }]);
    assert.doesNotMatch(ok.stdout + ok.stderr, /s3cret/);
    const half = await kookabox(["set", "demo", "--spend-limit", "5", "--no-internet"], { url: api.url });
    assert.equal(half.code, 1);
    assert.match(half.stderr, /at most A\$5 .*\nStart it first\. \(box_not_running\)/);
  });

  it("pauses and resumes, and shows images and the balance", async () => {
    const paid = await serve(({ path }) => (path === "/v1/balance" ? { json: { object: "balance", currency: "aud", total: 12.5, trial: 10, paid: 2.5 } } : path === "/v1/images" ? { json: { object: "list", data: [{ name: "browser", object: "image", title: "Browser", description: "d", publisher: "KookaBox", version: "1", size_mb: 900, tools: [], versions: [] }] } } : undefined));
    const free = await serve();
    const [pause, resume, images, some, none] = await Promise.all([kookabox(["pause", "demo"], { url: paid.url }), kookabox(["resume", "demo"], { url: paid.url }), kookabox(["images"], { url: paid.url }), kookabox(["balance"], { url: paid.url }), kookabox(["balance"], { url: free.url })]);
    assert.deepEqual([pause.code, resume.code], [0, 0]);
    assert.deepEqual(paid.calls().filter((c) => c.startsWith("POST")).sort(), ["POST /v1/boxes/0123456789ab/pause", "POST /v1/boxes/0123456789ab/resume"]);
    assert.match(images.stdout, /browser +900 MB +Browser/);
    assert.equal(some.stdout, "A$12.50 (A$10.00 of it is trial credit)\n");
    assert.equal(none.stdout, "Boxes are free for now.\n");
  });

  it("deletes only after a yes", async () => {
    const api = await serve();
    const asked = await kookabox(["rm", "demo"], { url: api.url });
    assert.equal(asked.code, 2);
    assert.match(asked.stderr, /--yes/);
    assert.equal((await kookabox(["rm", "demo", "-y"], { url: api.url })).code, 0);
    assert.deepEqual(api.calls().filter((c) => c.startsWith("DELETE")), ["DELETE /v1/boxes/0123456789ab"]);
  });

  it("prints a preview link and the start command's output", async () => {
    const api = await serve(({ path }) =>
      path.endsWith("/output") ? { json: { output: "started\n" } } : listOf(boxOf({ preview_url_template: "https://{port}-x.kookabox.app/", preview_key: "k1" }), boxOf({ id: "ffffffffffff", name: "plain", start_command: null })));
    const [open, logs, none] = await Promise.all([["open", "demo", "3000", "--print"], ["logs", "demo"], ["logs", "plain"]].map((a) => kookabox(a, { url: api.url })));
    assert.equal(open!.stdout, "https://3000-x.kookabox.app/?kookabox_key=k1\n");
    assert.equal(logs!.stdout, "started\n");
    assert.match(none!.stderr, /has no start command/);
  });

  it("needs a terminal for a shell", async () => {
    const api = await serve();
    const shell = await kookabox(["shell", "demo"], { url: api.url });
    assert.equal(shell.code, 2);
    assert.match(shell.stderr, /kookabox run/);
  });
});

describe("run", { concurrency: 4 }, () => {
  it("gives the command's output and exit code", async () => {
    const api = await serve(({ path }) => (path.endsWith("/exec") ? live(7, "out\n", "err\n") : undefined));
    const result = await kookabox(["run", "demo", "--root", "--", "echo", "two words"], { url: api.url });
    assert.deepEqual(result, { code: 7, stdout: "out\n", stderr: "err\n" });
    const { command, user, timeout_seconds } = sent(api, EXEC);
    assert.deepEqual([command, user, timeout_seconds], ["echo 'two words'", "root", 900]);
  });

  it("tells its own errors from the command's", async () => {
    const late = await serve(({ path }) => (path.endsWith("/exec") ? live(-1, "", "", "time_limit") : undefined));
    const [slow, nobody, nothing] = await Promise.all([["demo", "--timeout", "5", "x"], ["nope", "x"], ["demo"]].map((a) => kookabox(["run", ...a], { url: late.url })));
    assert.deepEqual([slow!.code, nobody!.code, nothing!.code], [124, 125, 125]);
    assert.match(slow!.stderr, /after 5 seconds/);
  });

  it("prints JSON", async () => {
    const api = await serve();
    assert.deepEqual(JSON.parse((await kookabox(["run", "demo", "--json", "ls"], { url: api.url })).stdout), { exitCode: 0, stdout: "nothing\n", stderr: "", timedOut: false });
  });

  it("passes on large output, whole", async () => {
    const line = "0123456789abcdef".repeat(64) + "\n", api = await serve(({ path }) => (path.endsWith("/exec") ? { body: Array(20).fill(live(0, line.repeat(300)).body!.toString().split("\n")[0]).join("\n") + "\n" + live(0).body } : undefined));
    const { code, stdout } = await kookabox(["run", "demo", "x"], { url: api.url });
    assert.deepEqual([code, stdout.length], [0, line.length * 6000]);
  });

  it("stops the command with Ctrl+C", { skip: windows && "a signal ends a program at once on Windows" }, async () => {
    const api = await serve(({ path }) => (path.endsWith("/exec") ? { body: live(0, "begun\n").body!.toString().split("\n")[0] + "\n", stuck: true } : undefined));
    const { code, stdout } = await kookabox(["run", "demo", "x"], { url: api.url, onOutput: (all, child) => all.includes("begun") && child.kill("SIGINT") });
    assert.deepEqual([code, stdout], [130, "begun\n"]);
  });
});

describe("cp", { concurrency: 4 }, () => {
  const unpacked = async (body: Buffer) => {
    const found: Record<string, string> = {};
    await list({ input: new Uint8Array(body), onReadEntry: (e) => void (found[e.path] = e.type + (e.linkpath ? " " + e.linkpath : "")) } as Parameters<typeof list>[0]);
    return found;
  };

  it("takes a folder to the box, odd names too", async () => {
    const api = await serve(), here = folder();
    mkdirSync(join(here, "site", "sub", "empty"), { recursive: true });
    for (const name of ["@at.txt", "-dash", "two words.txt", "h\u00e9llo \u{1f998}.txt", "sub/.env", ...(windows ? [] : ["new\nline", "back\\slash"])]) writeFileSync(join(here, "site", name), name);
    if (!windows) {
      symlinkSync("../two words.txt", join(here, "site", "sub", "inside"));
      symlinkSync("../../secret", join(here, "site", "sub", "outside"));
      symlinkSync("/etc/passwd", join(here, "site", "whole"));
    }
    const { code, stderr } = await kookabox(["cp", "site", "demo:site"], { url: api.url, cwd: here });
    assert.equal(code, 0, stderr);
    const upload = api.seen.find((s) => s.method === "PUT")!;
    assert.deepEqual([upload.query.get("path"), upload.query.get("format")], ["/workspace/site", "tar"]);
    const found = await unpacked(upload.body), names = Object.keys(found).map((n) => n.replace(/^\.\//, "").replace(/\/$/, "")).sort();
    assert.deepEqual(names, ["@at.txt", "-dash", "two words.txt", "h\u00e9llo \u{1f998}.txt", "sub", "sub/.env", "sub/empty", ...(windows ? [] : ["new\nline", "back\\slash", "sub/inside"])].sort());
    if (!windows) assert.match(stderr, /Left out: sub\/outside, whole/);
  });

  it("takes a file, into a folder that is there or with a new name", async () => {
    const api = await serve(({ path, body }) => (path.endsWith("/exec") ? { json: { exit_code: 0, stdout: String(body).includes("there") ? "folder\n" : "nothing\n", stderr: "", timed_out: false } } : undefined));
    const here = folder();
    writeFileSync(join(here, "a.txt"), "hi");
    for (const to of ["demo:", "demo:/there", "demo:new.txt", "demo:x/"]) assert.equal((await kookabox(["cp", "a.txt", to], { url: api.url, cwd: here })).code, 0);
    assert.deepEqual(api.seen.filter((s) => s.method === "PUT").map((s) => s.query.get("path")), ["/workspace/a.txt", "/there/a.txt", "/workspace/new.txt", "/workspace/x/a.txt"]);
    const [missing, both] = await Promise.all([["cp", "none", "demo:"], ["cp", "demo:a", "demo:b"]].map((a) => kookabox(a, { url: api.url, cwd: here })));
    assert.deepEqual([missing!.code, both!.code], [1, 2]);
  });

  it("brings a file back", async () => {
    const api = await serve(({ path }) => (path.endsWith("/exec") ? { json: { exit_code: 0, stdout: "file\n", stderr: "", timed_out: false } } : undefined)), here = folder();
    for (const to of [".", "new.txt", "deep/er/"]) assert.equal((await kookabox(["cp", "demo:out/report.txt", to], { url: api.url, cwd: here })).code, 0);
    for (const file of ["report.txt", "new.txt", "deep/er/report.txt"]) assert.equal(readFileSync(join(here, file), "utf8"), "from the box");
  });

  it("can't be tricked by an archive from the box", async () => {
    const evil = {
      up: [new WriteEntry({ path: "got/../../evil.txt" }, "x")],
      whole: [new WriteEntry({ path: windows ? "C:/evil-kookabox.txt" : "/tmp/evil-kookabox.txt" }, "x")],
      link: [new WriteEntry({ path: "got/out", type: "SymbolicLink", linkpath: ".." }), new WriteEntry({ path: "got/out/evil.txt" }, "x"), new WriteEntry({ path: "got/good.txt" }, "good")],
      hard: [new WriteEntry({ path: "got/hard", type: "Link", linkpath: "../secret.txt" }), new WriteEntry({ path: "got/good.txt" }, "good")],
    };
    for (const [name, entries] of Object.entries(evil)) {
      const archive = await bytes(entries);
      const api = await serve(({ method, path }) => (path.endsWith("/exec") ? { json: { exit_code: 0, stdout: "folder\n", stderr: "", timed_out: false } } : method === "GET" && path.endsWith("/files") ? { body: archive } : undefined));
      const home = folder(), here = join(home, "here");
      mkdirSync(here);
      writeFileSync(join(home, "secret.txt"), "mine");
      const { stderr } = await kookabox(["cp", "demo:got", "got"], { url: api.url, home, cwd: here });
      assert.deepEqual(readdirSync(home).sort(), ["here", "secret.txt"], name + ": " + stderr);
      assert.deepEqual(readdirSync(here), ["got"], name);
      assert.equal(existsSync(windows ? "C:/evil-kookabox.txt" : "/tmp/evil-kookabox.txt"), false);
      assert.equal(readFileSync(join(home, "secret.txt"), "utf8"), "mine");
      if (name === "link" || name === "hard") {
        assert.equal(readFileSync(join(here, "got", "good.txt"), "utf8"), "good");
        assert.match(stderr, /Left out: (out|hard)\n/);
        assert.equal(existsSync(join(here, "got", "hard")), false);
      }
    }
  });
});

describe("try", { concurrency: 4 }, () => {
  const project = () => {
    const here = folder();
    for (const name of [".git", "node_modules", "src"]) mkdirSync(join(here, name));
    for (const name of ["a.js", ".env", ".env.local", ".env.example", ".npmrc", "server.pem", "src/b.js", "src/.env", ".git/config", "node_modules/x.js"]) writeFileSync(join(here, name), name);
    return here;
  };
  const DELETE = "DELETE /v1/boxes/0123456789ab";

  it("copies the folder without secrets, runs, gives the exit code, and deletes the box", async () => {
    const api = await serve(({ path }) => (path.endsWith("/exec") ? live(3, "tested\n") : undefined));
    const { code, stdout, stderr } = await kookabox(["try", "--no-internet", "--", "npm test"], { url: api.url, cwd: project() });
    assert.deepEqual([code, stdout], [3, "tested\n"], stderr);
    assert.deepEqual(api.calls(), ["POST /v1/boxes", "PUT /v1/boxes/0123456789ab/files", EXEC, DELETE]);
    const { timeout_seconds, on_timeout, network } = sent(api, "POST /v1/boxes");
    assert.deepEqual([timeout_seconds, on_timeout, network], [2700, "delete", { mode: "none" }]);
    const names: string[] = [];
    await list({ input: new Uint8Array(api.seen[1]!.body), onReadEntry: (e) => void names.push(e.path.replace(/^\.\//, "").replace(/\/$/, "")) } as Parameters<typeof list>[0]);
    assert.deepEqual(names.sort(), [".env.example", "a.js", "src", "src/b.js"]);
    assert.match(stderr, /Left out: \.env, \.env\.local, \.git, \.npmrc, node_modules and 2 more/);
    assert.match(stderr, /The box is deleted/);
  });

  it("deletes the box when something goes wrong", async () => {
    const upload = await serve(({ method }) => (method === "PUT" ? problem(500, "internal") : undefined));
    const command = await serve(({ path }) => (path.endsWith("/exec") ? { body: '{"type":"ping"}\n' } : undefined));
    for (const api of [upload, command]) {
      const { code } = await kookabox(["try", "x"], { url: api.url, cwd: project() });
      assert.deepEqual([code, api.calls().at(-1)], [125, DELETE]);
    }
  });

  it("tries again to delete, and says when it can't", async () => {
    let tries = 0;
    const again = await serve(({ method }) => (method === "DELETE" && ++tries < 3 ? problem(500, "internal") : undefined));
    const never = await serve(({ method }) => (method === "DELETE" ? problem(500, "internal") : undefined));
    const [one, two] = await Promise.all([again, never].map((api) => kookabox(["try", "x"], { url: api.url, cwd: project() })));
    assert.match(one!.stderr, /The box is deleted/);
    assert.match(two!.stderr, /deletes itself within 45 minutes, or use: kookabox rm 0123456789ab/);
    assert.deepEqual([one!.code, two!.code], [0, 0]);
  });

  it("deletes the box after Ctrl+C, at any moment", { skip: windows && "a signal ends a program at once on Windows" }, async () => {
    const running = await serve(({ path }) => (path.endsWith("/exec") ? { body: live(0, "begun\n").body!.toString().split("\n")[0] + "\n", stuck: true } : undefined));
    const making = await serve();
    const [late, early] = await Promise.all([
      kookabox(["try", "x"], { url: running.url, cwd: project(), onOutput: (all, child) => all.includes("begun") && !child.killed && child.kill("SIGINT") }),
      kookabox(["try", "x"], { url: making.url, cwd: project(), onOutput: (all, child) => all.includes("Copying") && !child.killed && child.kill("SIGTERM") }),
    ]);
    assert.deepEqual([late.code, early.code], [130, 130]);
    assert.deepEqual([running.calls().at(-1), making.calls()], [DELETE, ["POST /v1/boxes", DELETE]]);
  });

  it("keeps the box when asked, and doesn't copy your whole home folder", async () => {
    const api = await serve(), home = folder();
    const kept = await kookabox(["try", "--keep", "x"], { url: api.url, cwd: project() });
    assert.match(kept.stderr, /still there: 0123456789ab/);
    assert.deepEqual(api.calls().filter((c) => c.startsWith("DELETE")), ["DELETE /v1/boxes/0123456789ab/timeout"]);
    const before = api.seen.length, linked = join(folder(), "link"), next = home + "-next";
    symlinkSync(home, linked, "junction");
    for (const how of [{ home, cwd: home }, { home: linked, cwd: home }, { home, cwd: linked }, { home: join(home, "me"), cwd: home }]) {
      mkdirSync(join(home, "me"), { recursive: true });
      const refused = await kookabox(["try", "x"], { url: api.url, ...how });
      assert.deepEqual([refused.code, api.seen.length], [125, before], JSON.stringify(how) + refused.stderr);
    }
    mkdirSync(next);
    try {
      assert.equal((await kookabox(["try", "x"], { url: api.url, home, cwd: next })).code, 0, "a folder with a name that only begins the same");
      mkdirSync(join(home, "code"));
      assert.equal((await kookabox(["try", "x"], { url: api.url, home, cwd: join(home, "code") })).code, 0);
      assert.equal((await kookabox(["try", "x"], { url: api.url, home: join(home, "gone"), cwd: next })).code, 0);
    } finally {
      rmdirSync(next);
    }
  });
});
