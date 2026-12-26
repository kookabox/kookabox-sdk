import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KookaBox, KookaBoxError, type ProgramOutput } from "../src/index.js";
import { api, fakeApi, sample } from "./fake.js";

type Answers = Parameters<typeof fakeApi>;
const b64 = (data: string | Uint8Array) => Buffer.from(data as string).toString("base64");
const out = (data: string | Uint8Array, cursor?: string, type = "stdout") => ({ type, data: b64(data), cursor });
const END = { type: "end", exit_code: 0, ended_by: "itself" };
const lines = (...all: object[]) => ({ body: [{ type: "ping" }, ...all].map((l) => JSON.stringify(l) + "\n").join("") });
const problem = (status: number, code: string, headers = {}) => ({ status, headers: { "retry-after": "0", ...headers }, body: JSON.stringify({ error: { code, message: "Why." } }) });
const code = (want: string) => (err: unknown) => err instanceof KookaBoxError && err.code === want;
const program = (changes: object = {}) => ({ body: JSON.stringify({ ...sample(api.components.schemas.Program), id: "prg_1", ...changes }) });

async function boxWith(...answers: Answers) {
  const fake = await fakeApi({ body: JSON.stringify({ ...sample(api.components.schemas.Box), id: "b" }) }, ...answers);
  const box = await new KookaBox({ apiKey: "kb_live_test", baseUrl: fake.url }).boxes.get("b");
  fake.seen.length = 0;
  return { fake, box };
}
async function running(...answers: Answers) {
  const { fake, box } = await boxWith(program(), ...answers);
  const started = await box.programs.start("x", { stdin: true });
  fake.seen.length = 0;
  return { fake, program: started };
}
const all = async (from: AsyncIterable<ProgramOutput>) => {
  const parts: ProgramOutput[] = [];
  for await (const part of from) parts.push(part);
  return parts;
};
const text = (parts: ProgramOutput[]) => parts.map((p) => p.text).join("");

describe("live output of a command", () => {
  it("comes in order, whole letters only, and is in the result too", async () => {
    const smile = new TextEncoder().encode("\u{1F600}");
    const { fake, box } = await boxWith(lines(out("a\n"), out("oh\n", undefined, "stderr"), out(smile.slice(0, 2)), { type: "ping" }, { type: "new" }, out(smile.slice(2)), { ...END, exit_code: 3 }));
    const seen: string[] = [];
    let busy = false;
    const result = await box.run("x", {
      env: { A: "1" },
      onStdout: async (part) => {
        assert.equal(busy, false);
        busy = true;
        await new Promise((r) => setTimeout(r, 20)); // The next piece waits for this one.
        busy = false;
        seen.push(part);
      },
      onStderr: (part) => void seen.push("err " + part),
    });
    assert.deepEqual(seen, ["a\n", "err oh\n", "\u{1F600}"]);
    assert.deepEqual(result, { exitCode: 3, stdout: "a\n\u{1F600}", stderr: "oh\n", timedOut: false });
    assert.deepEqual(JSON.parse(fake.seen[0]!.body), { command: "x", env: { A: "1" }, stream: true, encoding: "base64" });
  });

  it("keeps 4 MB for the result, and shows all of it", async () => {
    const piece = "x".repeat(1024 * 1024);
    const { box } = await boxWith(lines(...Array(5).fill(out(piece)), { ...END, exit_code: 124, ended_by: "time_limit" }));
    let size = 0;
    const result = await box.run("x", { onStdout: (part) => void (size += part.length) });
    assert.deepEqual([size, result.stdout.length, result.truncated, result.timedOut], [5 << 20, 4 << 20, true, true]);
  });

  it("is never taken for complete without an end, and never run twice", async () => {
    for (const answer of [lines(out("a")), { ...lines(out("a")), breaks: true }, problem(503, "sandbox_service_unavailable")]) {
      const { fake, box } = await boxWith(answer);
      await assert.rejects(box.run("x", { onStdout: () => {} }), code("status" in answer ? "sandbox_service_unavailable" : "connection_failed"));
      assert.equal(fake.seen.length, 1);
    }
  });

  it("hangs up when asked, and when the caller's function fails", async () => {
    const { fake, box } = await boxWith({ ...lines(out("a")), stuck: true }, { ...lines(out("a")), stuck: true });
    const stop = new AbortController(), why = new Error("enough");
    await assert.rejects(box.run("x", { onStdout: () => stop.abort(why), signal: stop.signal }), (err) => err === why);
    await assert.rejects(box.run("x", { onStdout: () => { throw why; } }), (err) => err === why);
    for (let i = 0; i < 100 && fake.hungUp() < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(fake.hungUp(), 2);
  });
});

describe("a program", () => {
  it("comes back where the connection was lost: no gap, no doubles", async () => {
    const { fake, program } = await running(
      { ...lines(out("one ", "4")), breaks: true },
      problem(502, "upstream_error"),
      lines(out("two ", "8"), { type: "more", cursor: "8" }),
      lines({ type: "skipped", bytes: 100, cursor: "108" }, out("three", "113", "stderr"), END),
    );
    const parts = await all(program.output());
    assert.deepEqual(parts.map((p) => [p.stream, p.text, p.cursor, p.skipped]), [["stdout", "one ", "4", 0], ["stdout", "two ", "8", 0], ["stderr", "three", "113", 100]]);
    assert.deepEqual(parts[0]!.bytes, new TextEncoder().encode("one "));
    assert.deepEqual(fake.seen.map((s) => s.query.toString()), [null, "4", "4", "8"].map((c) => (c ? "cursor=" + c + "&" : "") + "follow=true&encoding=base64"));
  });

  it("without follow, gives what is there and stops", async () => {
    const { fake, program } = await running(lines(out("now", "7"), { type: "more", cursor: "7" }));
    assert.equal(text(await all(program.output({ follow: false, cursor: "4" }))), "now");
    assert.deepEqual(fake.seen.map((s) => s.query.toString()), ["cursor=4&encoding=base64"]);
  });

  it("puts a letter together that comes in two pieces, and shows half of one at the end", async () => {
    const e = new TextEncoder().encode("\u00e9");
    const { program } = await running(lines(out(e.slice(0, 1), "1"), { type: "more", cursor: "1" }), lines(out(e.slice(1), "2"), out(e.slice(0, 1), "3"), END));
    assert.equal(text(await all(program.output())), "\u00e9\ufffd");
  });

  it("gives up reading in the end, and at once when the box is gone or off", { timeout: 60_000 }, async () => {
    const { setTimeout: real } = globalThis;
    globalThis.setTimeout = ((run: () => void, ms: number, ...args: []) => real(run, [1000, 2000, 4000, 8000].includes(ms) ? 1 : ms, ...args)) as typeof setTimeout;
    try {
      const { fake, program } = await running(...Array(20).fill({ hangUp: true }));
      await assert.rejects(all(program.output()), code("connection_failed"));
      assert.equal(fake.seen.length, 6);
    } finally {
      globalThis.setTimeout = real;
    }
    for (const [status, why] of [[404, "not_found"], [409, "box_not_running"]] as const) {
      const { fake, program } = await running({ ...lines(out("a", "1")), breaks: true }, problem(status, why));
      await assert.rejects(all(program.output()), code(why));
      assert.equal(fake.seen.length, 2);
    }
  });

  it("hangs up when the caller stops reading", async () => {
    const { fake, program } = await running({ ...lines(out("a", "1")), stuck: true });
    for await (const part of program.output()) if (part.text === "a") break;
    for (let i = 0; i < 100 && fake.hungUp() < 1; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(fake.hungUp(), 1);
  });

  it("gets input in order, and what waits goes together", async () => {
    const { fake, program } = await running();
    const big = "x".repeat(300 * 1024);
    await Promise.all([program.write("a"), program.write("b"), program.write(new Uint8Array([0xff])), program.write(big), program.write(""), program.closeInput()]);
    const sent = fake.seen.map((s) => JSON.parse(s.body) as { data?: string; close?: true });
    const bytes = sent.map((s) => Buffer.from(s.data ?? "", "base64"));
    assert.deepEqual(Buffer.concat(bytes), Buffer.concat([Buffer.from("ab"), Buffer.from([0xff]), Buffer.from(big)]));
    assert.deepEqual([sent.length, bytes[0]!.toString()], [4, "a"]);
    assert.ok(bytes.every((b) => b.length <= 256 * 1024));
    assert.deepEqual(sent.map((s) => s.close), [undefined, undefined, undefined, true]);
  });

  it("waits while the program doesn't read, and sends nothing after input that failed", async () => {
    const { fake, program } = await running(problem(409, "input_full"));
    await program.write("a");
    assert.equal(fake.seen.length, 2);
    const ended = await running(problem(409, "program_ended"));
    const both = await Promise.allSettled([ended.program.write("a"), ended.program.write("b")]);
    assert.deepEqual(both.map((r) => r.status === "rejected" && code("program_ended")(r.reason)), [true, true]);
    assert.equal(ended.fake.seen.length, 1);
    await ended.program.write("c"); // The caller may try again.
  });

  it("can be waited for, and stopped", async () => {
    const { program: waited } = await running(program({ status: "running" }), program({ status: "ended", exit_code: 7, ended_by: "itself" }));
    const { exitCode, endedBy } = await waited.wait();
    assert.deepEqual([exitCode, endedBy], [7, "itself"]);
    const { program: slow } = await running();
    await assert.rejects(slow.wait({ timeoutSeconds: 0 }), code("timeout"));
    const { fake, program: stopped } = await running();
    await stopped.stop();
    await stopped.stop("INT");
    assert.deepEqual(fake.seen.map((s) => JSON.parse(s.body)), [{}, { signal: "INT" }]);
  });
});
