import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { KookaBox, KookaBoxError } from "kookabox";
import { Problem } from "./ui.js";
import { VERSION } from "./version.js";

/** The address of the API. A key is kept for one address, and never goes to another. */
export const apiUrl = (): string => (process.env.KOOKABOX_API_URL || "https://api.kookabox.dev").replace(/\/+$/, "");
export const keysPage = (): string => apiUrl().replace("//api", "//app") + "/keys";

const folder = () => join(homedir(), ".kookabox");
export const keyFile = () => join(folder(), "keys.json");

function savedKeys(): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(keyFile(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Problem("Couldn't read " + keyFile() + ": " + (err as Error).message);
  }
  try {
    const keys: unknown = JSON.parse(text);
    if (keys && typeof keys === "object") return Object.fromEntries(Object.entries(keys).filter(([, key]) => typeof key === "string"));
  } catch {
    // Said below, without the text: it may have a key in it.
  }
  throw new Problem(keyFile() + " is damaged. Delete it and sign in again.");
}

function writeKeys(keys: Record<string, string>): void {
  if (Object.keys(keys).length === 0) return rmSync(keyFile(), { force: true });
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  // A new file each time: only its owner can read it from the first moment, and it is never half written.
  const fresh = keyFile() + "." + process.pid;
  rmSync(fresh, { force: true });
  writeFileSync(fresh, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(folder(), 0o700);
  renameSync(fresh, keyFile());
}

export const saveKey = (key: string): void => writeKeys({ ...savedKeys(), [apiUrl()]: key });

export function forgetKey(): boolean {
  const { [apiUrl()]: old, ...rest } = savedKeys();
  if (old !== undefined) writeKeys(rest);
  return old !== undefined;
}

export function theKey(): string {
  const key = process.env.KOOKABOX_API_KEY?.trim() || savedKeys()[apiUrl()];
  if (!key) throw new Problem("You aren't signed in. Run: kookabox login");
  return key;
}

const named: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("user-agent", "kookabox-cli/" + VERSION + " " + (headers.get("user-agent") ?? ""));
  return fetch(input, { ...init, headers });
};

export const connect = (apiKey = theKey()): KookaBox => new KookaBox({ apiKey, baseUrl: apiUrl(), fetch: named });

/** A one-time address for the box's terminal. Only the dashboard and this tool use it, so the SDK doesn't have it. */
export async function shellAddress(boxId: string): Promise<string> {
  const path = "/v1/boxes/" + encodeURIComponent(boxId) + "/shell";
  let res: Response, answer: { ticket?: string; error?: { code: string; message: string } };
  try {
    res = await named(apiUrl() + path + "/tickets", { method: "POST", redirect: "error", headers: { authorization: "Bearer " + theKey() }, signal: AbortSignal.timeout(120_000) });
    answer = (await res.json()) as typeof answer;
  } catch (cause) {
    throw new KookaBoxError("connection_failed", "KookaBox couldn't be reached.", undefined, { cause });
  }
  if (!answer.ticket) throw new KookaBoxError(answer.error?.code ?? "http_" + res.status, answer.error?.message ?? "KookaBox answered with status " + res.status + ".", res.status);
  return apiUrl().replace(/^http/, "ws") + path + "?ticket=" + encodeURIComponent(answer.ticket);
}
