// The whole way with Sandcastle itself and real boxes, without a model: KOOKABOX_API_KEY=... npm run test:live
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { KookaBox } from "kookabox";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { kookabox } from "../src/index.js";

vi.setConfig({ hookTimeout: 180_000, testTimeout: 180_000 });

describe.skipIf(!process.env.KOOKABOX_API_KEY)("Sandcastle on KookaBox, live", () => {
  const repo = mkdtempSync(join(tmpdir(), "kookabox-sandcastle-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  let sandbox: Awaited<ReturnType<typeof createSandbox>>;

  beforeAll(async () => {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "hello.txt"), "hello\n");
    git("add", ".");
    git("commit", "-qm", "first");
    sandbox = await createSandbox({
      cwd: repo,
      branch: "agent/work",
      sandbox: kookabox({ env: { PLAIN: "it's plain", GUARDED: "real-value" }, protectedSites: { GUARDED: ["example.com"] }, timeoutSeconds: 1800 }),
    });
  });

  afterAll(async () => {
    await sandbox?.close();
    rmSync(repo, { recursive: true, force: true });
  });

  test.concurrent("the repo is in the box, and the branch is checked out", async ({ expect }) => {
    const result = await sandbox.exec("cat hello.txt && git branch --show-current && pwd");
    expect(result).toMatchObject({ exitCode: 0, stdout: "hello\nagent/work\n/workspace/repo\n" });
  });

  test.concurrent("output comes line by line while the command runs, and exit codes are kept", async ({ expect }) => {
    const lines: { line: string; at: number }[] = [];
    const result = await sandbox.exec("echo one; sleep 3; printf 'två\\nlast'; echo oops >&2; exit 7", { onLine: (line) => lines.push({ line, at: Date.now() }) });
    expect(lines.map((x) => x.line)).toEqual(["one", "två", "last"]);
    expect(lines[1]!.at - lines[0]!.at).toBeGreaterThan(1500);
    expect(result).toMatchObject({ exitCode: 7, stderr: "oops\n" });
  });

  test.concurrent("stdin arrives whole, also when it is big, and a command may ignore it", async ({ expect }) => {
    const stdin = "ü 'quoted' $HOME\n".repeat(40_000);
    const { createHash } = await import("node:crypto");
    expect((await sandbox.exec("sha256sum", { stdin })).stdout).toContain(createHash("sha256").update(stdin).digest("hex"));
    expect(await sandbox.exec("exit 3", { stdin })).toMatchObject({ exitCode: 3 });
    expect((await sandbox.exec("cat; echo end", { stdin: "" })).stdout).toBe("end\n");
  });

  test.concurrent("sudo runs as root", async ({ expect }) => {
    expect((await sandbox.exec("id -u", { sudo: true })).stdout).toBe("0\n");
    expect((await sandbox.exec("id -u")).stdout).not.toBe("0\n");
  });

  test.concurrent("an abort ends the command and what it started", async ({ expect }) => {
    const stop = new AbortController();
    const reason = new Error("enough");
    const running = sandbox.exec("setsid sleep 987 & sleep 987", { signal: stop.signal, onLine: () => undefined });
    setTimeout(() => stop.abort(reason), 3000);
    await expect(running).rejects.toThrow("enough");
    await vi.waitFor(async () => expect((await sandbox.exec("pgrep -fxc 'sleep 987' || true")).stdout).toBe("0\n"), { timeout: 15_000, interval: 1000 });
    await expect(sandbox.exec("echo no", { signal: stop.signal })).rejects.toThrow("enough");
  });

  test.concurrent("the agent can use a protected key, but not read it", async ({ expect }) => {
    const { stdout } = await sandbox.exec('echo "$PLAIN"; echo "$GUARDED"');
    expect(stdout).toMatch(/^it's plain\nkooka-protected-/);
    expect(stdout).not.toContain("real-value");
  });

  test.concurrent("a big folder and a binary file survive the way in and out", async ({ expect }) => {
    // Through Sandcastle's own handle there is no public copy, so this uses the provider's functions.
    const { copyIn, copyFileOut } = await import("../src/files.js");
    const { randomBytes } = await import("node:crypto");
    const box = await new KookaBox().boxes.get(sandbox.sandboxId!);
    const folder = mkdtempSync(join(tmpdir(), "kookabox-copy-"));
    try {
      const big = randomBytes(70 * 1024 * 1024);
      writeFileSync(join(folder, "it's big.bin"), big);
      await copyIn(box, folder, "/workspace/it's in");
      await copyFileOut(box, "/workspace/it's in/it's big.bin", join(folder, "deep/er/out.bin"));
      expect(readFileSync(join(folder, "deep/er/out.bin")).equals(big)).toBe(true);
      await sandbox.exec("rm -rf /workspace/it*");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("an agent's commits come back to the repo, and the box is gone afterwards", async () => {
    const { run } = await import("./agent.js");
    const result = await run(sandbox);
    expect(result.commits.length).toBe(1);
    expect(git("show", "agent/work:made.txt")).toBe("made by the agent");
    const id = sandbox.sandboxId!;
    await sandbox.close();
    await expect(new KookaBox().boxes.get(id)).rejects.toMatchObject({ code: "not_found" });
  });
});
