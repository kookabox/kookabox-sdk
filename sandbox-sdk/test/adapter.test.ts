import { afterEach, describe, expect, test, vi } from "vitest";
import { kookabox } from "../src/index.js";


type Seen = { method: string; path: string; body: any };
const box = (more = {}) => ({ id: "b1", name: "n", status: "running", metadata: {}, created_at: 1000, preview_url_template: "https://{port}-b1.example.app", ...more });

/** Answers in order; the last one stays. */
function api(...answers: [status: number, body: unknown, headers?: Record<string, string>][]): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    seen.push({ method: init.method!, path: new URL(input).pathname, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const [status, body, headers] = answers.length > 1 ? answers.shift()! : answers[0]!;
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
  });
  return seen;
}
const error = (code: string) => ({ error: { code, message: "Because." } });
const provider = (options = {}) => kookabox({ apiKey: "kb_live_test", ...options });

afterEach(() => vi.unstubAllGlobals());

describe("create", () => {
  test("sends what was asked for", async () => {
    const seen = api([201, box({ metadata: { "sandbox-sdk-key": "k", a: "b" } })]);
    const info = await provider({ isolation: "microvm" }).create({
      key: "k", labels: { a: "b" }, size: "medium", env: { A: "1", PATH: "/x" }, network: { allow: ["api.example.com"] }, idleTimeoutMs: 90_000, timeoutMs: 3_600_000,
    });
    expect(info).toEqual({ id: "b1", key: "k", labels: { a: "b" }, state: "running", createdAt: 1_000_000 });
    expect(seen[0]!.body).toMatchObject({
      resources: { cpu: 2, memory_mb: 4096 }, isolation: "microvm", metadata: { a: "b", "sandbox-sdk-key": "k" }, network: { mode: "list", allow: ["api.example.com"] },
      sleep_after_seconds: 90, timeout_seconds: 3600, on_timeout: "delete", secrets: { A: "1" },
    });
  });

  test("sends no empty list of secrets", async () => {
    const seen = api([201, box()]);
    await provider().create({ labels: {} });
    expect(seen[0]!.body).not.toHaveProperty("secrets");
  });

  test.each([
    [{ idleTimeoutMs: 1000 }, "unsupported"],
    [{ timeoutMs: 1000 }, "unsupported"],
    [{ network: { allow: ["packages"] } }, "unsupported"],
    [{ secretNames: ["KOOKA_X"], env: { KOOKA_X: "1" } }, "invalid_argument"],
  ])("refuses %j before any call", async (input, code) => {
    const seen = api([201, box()]);
    await expect(provider().create({ labels: {}, ...input })).rejects.toMatchObject({ code, provider: "kookabox" });
    expect(seen).toHaveLength(0);
  });

  test("deletes the box when the caller stopped meanwhile", async () => {
    const stop = new AbortController();
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_: URL, init: RequestInit) => {
      seen.push(init.method!);
      stop.abort();
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : new Response(JSON.stringify(box()), { status: 201 });
    });
    await expect(provider().create({ labels: {}, signal: stop.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(seen).toEqual(["POST", "DELETE"]);
  });
});

test("a missing key says where to get one", async () => {
  vi.stubEnv("KOOKABOX_API_KEY", "");
  await expect(kookabox().connect("b1")).rejects.toMatchObject({ code: "auth", hint: expect.stringContaining("KOOKABOX_API_KEY") });
  vi.unstubAllEnvs();
});

test.each([
  [401, "unauthorized", "auth", false],
  [403, "account_limit", "quota", false],
  [404, "not_found", "not_found", false],
  [409, "machine_full", "quota", true],
  [500, "internal_error", "unavailable", true],
  [418, "something_new", "provider", false],
])("status %i %s becomes %s", async (status, code, expected, retryable) => {
  api([status, error(code)]);
  const failure = await provider().connect("b1").catch((e: unknown) => e);
  expect(failure).toMatchObject({ name: "SandboxError", code: expected, retryable });
  expect((failure as Error).cause).toBeUndefined();
});

test("waits when there were too many requests", async () => {
  const seen = api([429, error("rate_limited"), { "retry-after": "0" }], [429, error("rate_limited"), { "retry-after": "0" }], [200, box()]);
  expect((await provider().connect("b1")).id).toBe("b1");
  expect(seen).toHaveLength(3);
});

test("destroying a box that is gone, or being deleted right now, is fine", async () => {
  const seen = api([200, box()], [502, error("upstream_error")], [404, error("not_found")]);
  await provider().destroy("b1");
  expect(seen.map((one) => one.method)).toEqual(["GET", "DELETE", "DELETE"]);
});

test("a private preview has its key in the headers, not in the link", async () => {
  api([200, box({ preview_key: "secret" })]);
  expect(await provider().previewUrl("b1", 3000)).toEqual({ url: "https://3000-b1.example.app", headers: { "X-Kookabox-Skip-Warning": "1", "X-Kookabox-Key": "secret" } });
});

test("commands over 15 minutes and expiring snapshots are refused", async () => {
  const seen = api([200, box()]);
  await expect(provider().exec("b1", { command: "x", cwd: "/", env: {}, timeoutMs: 900_001, onChunk() {} })).rejects.toMatchObject({ code: "unsupported" });
  await expect(provider().snapshot!("b1", { expiresInMs: 1000 })).rejects.toMatchObject({ code: "unsupported" });
  expect(seen).toHaveLength(0);
});
