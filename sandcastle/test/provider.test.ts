// Offline: a stand-in for KookaBox's API.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, test } from "vitest";
import { kookabox, type KookaboxOptions } from "../src/index.js";

type Call = { method: string; path: string; body: any };
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

/** Creates boxes, and fails the first command in them, so each test sees what was asked for and what happens to the box. */
async function tried(options: KookaboxOptions, exec: { status: number; body: unknown }) {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => (text += part)).on("end", () => {
      calls.push({ method: req.method!, path: req.url!, body: text ? JSON.parse(text) : undefined });
      const isExec = req.url!.endsWith("/exec");
      res.writeHead(isExec ? exec.status : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(isExec ? exec.body : { id: "abc123", status: "running", resources: {}, metadata: {} }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => void server.close());
  const repo = mkdtempSync(join(tmpdir(), "kookabox-sandcastle-"));
  closers.push(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const provider = kookabox({ apiKey: "kooka_test", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...options });
  const error = await createSandbox({ cwd: repo, branch: "agent/work", sandbox: provider }).then(
    () => undefined,
    (why: unknown) => why,
  );
  return { calls, error: String(error) };
}

const refused = { status: 200, body: { exit_code: 1, stdout: "", stderr: "disk is full", timed_out: false } };

describe("kookabox()", () => {
  test("is an isolated provider with the given env", () => {
    expect(kookabox({ env: { A: "1" } })).toMatchObject({ name: "kookabox", env: { A: "1" } });
  });

  test("asks for a box that goes away by itself, and hides only the protected keys from the agent", async () => {
    const { calls } = await tried({ env: { KEY: "secret", PLAIN: "x" }, protectedSites: { KEY: ["api.example.com"] }, image: "coding-agents", memoryMb: 2048 }, refused);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1/boxes" });
    expect(calls[0]!.body).toMatchObject({
      image: "coding-agents",
      resources: { memory_mb: 2048 },
      timeout_seconds: 86_400,
      on_timeout: "delete",
      sleep_after_seconds: 3600,
      secrets: { KEY: "secret" },
      protected_sites: { KEY: ["api.example.com"] },
    });
    // The plain one is never stored, and the protected one never goes along with a command: that would win over the stand-in.
    expect(calls[1]!.body.env).toEqual({ PLAIN: "x" });
  });

  test("deletes the box when it can't be prepared, and says why", async () => {
    const { calls, error } = await tried({}, refused);
    expect(calls[0]!.body).not.toHaveProperty("secrets");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/boxes/abc123" });
    expect(error).toContain("disk is full");
  });

  test("a protected key that isn't set is a mistake, not an unprotected key", async () => {
    const { calls, error } = await tried({ protectedSites: { MISSING: ["api.example.com"] } }, refused);
    expect(calls).toEqual([]);
    expect(error).toContain("MISSING");
  });
});
