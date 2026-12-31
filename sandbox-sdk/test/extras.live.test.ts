// What Sandbox SDK's own suite leaves out, against the real service: KOOKABOX_API_KEY=... npm run test:live
import { connectSandbox, createSandbox } from "@opencoredev/sandbox-sdk";
import { describe, expect, test, vi } from "vitest";
import { kookabox } from "../src/index.js";

vi.setConfig({ hookTimeout: 120_000, testTimeout: 180_000 });

describe.skipIf(!process.env.KOOKABOX_API_KEY)("KookaBox extras, live", () => {
  test.concurrent("pause keeps programs, and a snapshot starts a new sandbox", async ({ onTestFinished }) => {
    const provider = kookabox();
    const key = `extras-${crypto.randomUUID()}`;
    const box = await createSandbox(provider, { key, idleTimeoutMs: 120_000, timeoutMs: 3_600_000 });
    onTestFinished(async () => void (await box.destroy()));
    await box.start("sleep 300", { name: "long" });
    await box.files.write("note", "kept");
    await box.pause();
    expect((await provider.connect(box.id)).state).toBe("paused");
    expect(await provider.isStopped!(box.id)).toBe(true);
    // By key: the sandbox is found although it is paused.
    const again = await createSandbox(kookabox(), { key });
    expect([again.id, again.created]).toEqual([box.id, false]);
    await box.resume();
    expect((await box.processes())[0]?.status).toBe("running");
    const { id } = await box.snapshot();
    onTestFinished(async () => void (await provider.deleteSnapshot!(id)));
    const copy = await createSandbox(provider, { from: id });
    expect(await copy.files.read("note")).toBe("kept");
    await copy.destroy();
    await box.destroy();
    expect(await provider.deleteSnapshot!(id)).toBe(true);
    expect(await provider.deleteSnapshot!(id)).toBe(false);
  });

  test.concurrent("network rules, size and secrets", async ({ onTestFinished }) => {
    const provider = kookabox({ privatePreviews: true });
    const curl = (host: string) => `curl -s -o /dev/null -m 15 https://${host} && echo open || echo closed`;
    const closed = await createSandbox(provider, { network: "none" });
    onTestFinished(async () => void (await closed.destroy()));
    expect((await closed.run(curl("example.com"))).stdout).toBe("closed\n");
    const box = await createSandbox(provider, { network: { allow: ["example.com"] }, size: "small", env: { PLAIN: "p" }, secrets: { TOKEN: "s3cret-value-123" } });
    onTestFinished(async () => void (await box.destroy()));
    expect((await box.run(curl("example.com"))).stdout).toBe("open\n");
    expect((await box.run(curl("example.org"))).stdout).toBe("closed\n");
    expect(box.native.resources).toMatchObject({ cpu: 1, memoryMb: 2048 });
    const other = await connectSandbox(kookabox(), box.id);
    expect((await other.run('echo "$PLAIN ${#TOKEN} $TOKEN"')).stdout).toBe("p 16 [REDACTED]\n");
    await box.start("python3 -m http.server 3000 --bind 0.0.0.0", { name: "web" });
    const preview = await box.preview(3000, { waitMs: 20_000 });
    expect((await fetch(preview.url)).ok).toBe(false);
    expect((await fetch(preview.url, { headers: preview.headers })).status).toBe(200);
  });

  test.concurrent("large input, odd names, links and ranges", async ({ onTestFinished }) => {
    const provider = kookabox();
    const box = await createSandbox(provider);
    onTestFinished(async () => void (await box.destroy()));
    const big = "é1234567".repeat(40_000);
    expect((await box.run("wc -c", { stdin: big })).stdout.trim()).toBe(String(Buffer.byteLength(big)));
    expect((await box.run("wc -c", { stdin: "x".repeat(30_000) })).stdout.trim()).toBe("30000");
    expect((await box.run("cat; echo end")).stdout).toBe("end\n");
    expect((await box.run("ls /tmp | grep -c stdin")).stdout).toBe("0\n");
    const names = ["a b", "it's", "$(id)", "new\nline", "-rf", "ü"];
    for (const name of names) await provider.files.write(box.id, `/workspace/odd/${name}`, Buffer.from(name));
    const listed = await provider.files.list(box.id, "/workspace/odd");
    expect(listed.map((one) => one.path).sort()).toEqual(names.map((name) => `/workspace/odd/${name}`).sort());
    for (const name of names) {
      expect(Buffer.from(await provider.files.read(box.id, `/workspace/odd/${name}`)).toString()).toBe(name);
      expect((await provider.files.stat(box.id, `/workspace/odd/${name}`)).size).toBe(Buffer.byteLength(name));
    }
    await provider.files.remove(box.id, "/workspace/odd/-rf", { recursive: false });
    await box.run("ln -s nowhere odd/link");
    expect((await provider.files.stat(box.id, "/workspace/odd/link")).type).toBe("symlink");
    expect(Buffer.from(await provider.files.readRange!(box.id, "/workspace/odd/it's", { offset: 1, length: 2 })).toString()).toBe("t'");
    for (const call of [() => provider.files.read(box.id, "/workspace/none"), () => provider.files.stat(box.id, "/workspace/none"), () => provider.files.remove(box.id, "/workspace/none", { recursive: true })]) {
      await expect(call()).rejects.toMatchObject({ code: "file_not_found" });
    }
    await expect(provider.files.remove(box.id, "/workspace/odd", { recursive: false })).rejects.toMatchObject({ name: "SandboxError" });
  });

  test.concurrent("a stopped command leaves nothing behind", async ({ onTestFinished }) => {
    const box = await createSandbox(kookabox());
    onTestFinished(async () => void (await box.destroy()));
    const result = await box.run("(setsid sleep 77 >/dev/null 2>&1 &) ; sleep 77", { timeoutMs: 3000 });
    expect(result).toMatchObject({ timedOut: true, exitCode: null });
    expect((await box.run("pgrep -x sleep -a | grep -c 77")).stdout).toBe("0\n");
  });
});
