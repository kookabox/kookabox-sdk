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

/** Someone can be in several teams, with a key for each. The one in use is under the API's address, as in older versions, and each account's also under address#account. */
const named = (account: string) => apiUrl() + "#" + account;

export function saveKey(key: string, account?: string): void {
  writeKeys({ ...savedKeys(), [apiUrl()]: key, ...(account ? { [named(account)]: key } : {}) });
}

/** The keys for this address, the one in use first. */
export function keysHere(): string[] {
  const keys = savedKeys(), current = keys[apiUrl()];
  return [...new Set([...(current ? [current] : []), ...Object.entries(keys).filter(([name]) => name.startsWith(named(""))).map(([, key]) => key)])];
}

/** Forgets the key in use. The keys of other accounts stay. */
export function forgetKey(): boolean {
  const keys = savedKeys(), old = keys[apiUrl()];
  if (old !== undefined) writeKeys(Object.fromEntries(Object.entries(keys).filter(([name, key]) => !(key === old && (name === apiUrl() || name.startsWith(named("")))))));
  return old !== undefined;
}

export type Account = { id: string; team: string | null; role: "admin" | "member" };
export const accountName = ({ team }: Account): string => team ?? "your own account";

/** Which account a key is for. Null: this API can't say yet. */
export async function accountOf(key: string): Promise<Account | null> {
  let res: Response, answer: Partial<Account> & { error?: { code: string; message: string } };
  try {
    res = await fetchAs(apiUrl() + "/v1/account", { redirect: "error", headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(30_000) });
    answer = (await res.json()) as typeof answer;
  } catch (cause) {
    throw new KookaBoxError("connection_failed", "KookaBox couldn't be reached.", undefined, { cause });
  }
  if (res.status === 404) return null;
  if (!res.ok || !answer.id) throw new KookaBoxError(answer.error?.code ?? "http_" + res.status, answer.error?.message ?? "KookaBox answered with status " + res.status + ".", res.status);
  return { id: answer.id, team: answer.team ?? null, role: answer.role === "member" ? "member" : "admin" };
}

export const theCurrentKey = (): string | undefined => savedKeys()[apiUrl()];

export function theKey(): string {
  const key = process.env.KOOKABOX_API_KEY?.trim() || savedKeys()[apiUrl()];
  if (!key) throw new Problem("You aren't signed in. Run: kookabox login");
  return key;
}

const fetchAs: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("user-agent", "kookabox-cli/" + VERSION + " " + (headers.get("user-agent") ?? ""));
  return fetch(input, { ...init, headers });
};

export const connect = (apiKey = theKey()): KookaBox => new KookaBox({ apiKey, baseUrl: apiUrl(), fetch: fetchAs });

/** A one-time address for the box's terminal, or for SSH. Only the dashboard and this tool use it, so the SDK doesn't have it. */
export async function socketAddress(boxId: string, door: "shell" | "ssh"): Promise<string> {
  const path = "/v1/boxes/" + encodeURIComponent(boxId) + "/";
  let res: Response, answer: { ticket?: string; error?: { code: string; message: string } };
  try {
    res = await fetchAs(apiUrl() + path + "shell/tickets", { method: "POST", redirect: "error", headers: { authorization: "Bearer " + theKey() }, signal: AbortSignal.timeout(120_000) });
    answer = (await res.json()) as typeof answer;
  } catch (cause) {
    throw new KookaBoxError("connection_failed", "KookaBox couldn't be reached.", undefined, { cause });
  }
  if (!answer.ticket) throw new KookaBoxError(answer.error?.code ?? "http_" + res.status, answer.error?.message ?? "KookaBox answered with status " + res.status + ".", res.status);
  return apiUrl().replace(/^http/, "ws") + path + door + "?ticket=" + encodeURIComponent(answer.ticket);
}
