import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";

/** Someone typed something wrong. */
export class UsageError extends Error {}

/** Something that needs no error code from the API to explain it. */
export class Problem extends Error {}

/** Names and messages come from elsewhere. Without this, one could move the cursor, or change what is on the screen. */
export const clean = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ");

/** For people, on stderr: what goes to stdout stays clean for scripts. */
export const say = (text: string): void => void process.stderr.write(clean(text) + "\n");
export const out = (text: string): void => void process.stdout.write(clean(text) + "\n");
export const json = (value: unknown): void => void process.stdout.write(JSON.stringify(value, null, 2) + "\n");

/** Resolves once there is room again, so a fast command can't fill the memory. */
export const write = (stream: NodeJS.WriteStream, data: string | Uint8Array): Promise<void> =>
  new Promise((resolve) => void (stream.write(data) || stream.destroyed ? resolve() : (stream.once("drain", resolve), stream.once("close", resolve))));

export function table(head: string[], rows: string[][]): void {
  const all = [head, ...rows].map((row) => row.map(clean));
  const widths = head.map((_, i) => Math.max(...all.map((row) => row[i]!.length)));
  for (const row of all) out(row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
}

export const count = (n: number, one: string, many = one + "s"): string => n.toLocaleString("en-US") + " " + (n === 1 ? one : many);

export function size(bytes: number): string {
  if (bytes < 1000) return bytes + " bytes";
  return bytes < 1e6 ? Math.round(bytes / 1e3) + " KB" : (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + " MB";
}

export function ago(unixSeconds: number): string {
  const s = Math.max(0, Date.now() / 1000 - unixSeconds);
  if (s < 60) return "just now";
  if (s < 3600) return count(Math.floor(s / 60), "minute") + " ago";
  return s < 86400 ? count(Math.floor(s / 3600), "hour") + " ago" : count(Math.floor(s / 86400), "day") + " ago";
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new UsageError("Add --yes: there is nobody here to ask.");
  const ask = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await ask.question(clean(question) + " [y/N] ")).trim());
  } finally {
    ask.close();
  }
}

/** Reads a line without showing it. From a pipe it reads everything. */
export async function readSecret(question: string): Promise<string> {
  const { stdin } = process;
  if (!stdin.isTTY) {
    let all = "";
    for await (const part of stdin.setEncoding("utf8")) all += part;
    return all.trim();
  }
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8").resume();
  try {
    return await new Promise((resolve, reject) => {
      let typed = "";
      stdin.on("data", (part: string) => {
        for (const key of part) {
          if (key === "\r" || key === "\n") return resolve(typed.trim());
          if (key === "\u0003" || key === "\u0004") return reject(new Problem("Nothing was saved."));
          if (key === "\u007f" || key === "\b") typed = typed.slice(0, -1);
          else if (key >= " ") typed += key;
        }
      });
    });
  } finally {
    stdin.removeAllListeners("data");
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write("\n");
  }
}

/** Opens the browser. Says nothing when there is none: the address is on the screen anyway. */
export function openBrowser(address: string): void {
  if (!/^https?:\/\//.test(address)) return;
  // Never through a shell: "&" in an address would then start a command.
  const [program, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", address]] : process.platform === "darwin" ? ["open", [address]] : ["xdg-open", [address]];
  spawn(program as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
