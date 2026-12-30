import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { api, sample } from "../../typescript/test/fake.js";

export const KEY = "kb_live_do_not_show";
export type Seen = { method: string; path: string; query: URLSearchParams; headers: Record<string, unknown>; body: Buffer };
export type Answer = { status?: number; json?: unknown; body?: string | Uint8Array; /** The body starts, and then nothing comes. */ stuck?: boolean };

export const boxOf = (changes: object = {}) => ({ ...sample(api.components.schemas.Box), id: "0123456789ab", name: "demo", status: "running", packages: null, repo: null, warnings: undefined, ...changes });
export const listOf = (...boxes: object[]): Answer => ({ json: { object: "list", data: boxes } });
export const problem = (status: number, code: string, message = "Why."): Answer => ({ status, json: { error: { code, message } } });
export const live = (exitCode: number, stdout = "", stderr = "", endedBy = "itself"): Answer => ({
  body: [["stdout", stdout], ["stderr", stderr]].filter(([, text]) => text).map(([type, text]) => JSON.stringify({ type, data: Buffer.from(text!).toString("base64"), cursor: "1" }) + "\n").join("") +
    JSON.stringify({ type: "end", exit_code: exitCode, ended_by: endedBy }) + "\n",
});

/** An API that answers as the test says. Without an answer: the box "demo" exists, commands work, and everything else is fine. */
export async function serve(answer: (call: Seen) => Answer | undefined = () => undefined) {
  const seen: Seen[] = [];
  const usual = ({ method, path, query, body }: Seen): Answer => {
    if (path.endsWith("/exec")) return JSON.parse(String(body)).stream ? live(0, "ok\n") : { json: { exit_code: 0, stdout: "nothing\n", stderr: "", timed_out: false } };
    if (path.endsWith("/files")) return method === "GET" ? { body: "from the box" } : { json: { path: query.get("path"), size: body.length, entries: 1 } };
    if (method === "GET" && path === "/v1/boxes") return listOf(boxOf());
    if (path === "/v1/account") return { json: { object: "account", id: "user_1", team: null, role: "admin" } };
    if (path === "/v1/balance") return { json: { object: "balance", currency: "aud", total: null, trial: null, paid: null } };
    if (method === "DELETE") return { json: { deleted: true } };
    return { json: boxOf() };
  };
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part)).on("end", () => {
      const url = new URL(req.url!, "http://x");
      const call: Seen = { method: req.method!, path: url.pathname, query: url.searchParams, headers: req.headers, body: Buffer.concat(parts) };
      seen.push(call);
      const { status = 200, json, body, stuck } = answer(call) ?? usual(call);
      res.writeHead(status);
      if (stuck) return void res.write(body ?? "");
      res.end(json === undefined ? body : JSON.stringify(json));
    });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => (server.closeAllConnections(), server.close()));
  return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, seen, calls: () => seen.map((s) => s.method + " " + s.path) };
}

export function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "kookabox-cli-"));
  after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const TSX = pathToFileURL(fileURLToPath(new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url))).href;

type How = { url?: string; cwd?: string; home?: string; input?: string; key?: string | null; env?: Record<string, string>; onOutput?: (all: string, child: ReturnType<typeof spawn>) => void };

/** Runs the program as a user does. */
export async function kookabox(args: string[], { url = "http://127.0.0.1:1", cwd, home = folder(), input, key = KEY, env, onOutput }: How = {}) {
  const child = spawn(process.execPath, ["--import", TSX, MAIN, ...args], {
    cwd: cwd ?? home,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, HOME: home, USERPROFILE: home, KOOKABOX_API_URL: url, ...(key === null ? {} : { KOOKABOX_API_KEY: key }), ...env },
  });
  child.stdin.on("error", () => {}).end(input ?? "");
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (part) => ((stdout += part), onOutput?.(stdout + stderr, child)));
  child.stderr.setEncoding("utf8").on("data", (part) => ((stderr += part), onOutput?.(stdout + stderr, child)));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, stdout, stderr };
}
