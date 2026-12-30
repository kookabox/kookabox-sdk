// SSH to a box. The computer's own ssh does the work, and this tool is its connection: it signs in with the API key and passes the
// bytes on through a WebSocket. So a box needs no open port, and nobody needs an SSH key.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { socketAddress } from "./account.js";
import { Problem } from "./ui.js";

/** `ssh demo.kookabox`, after `kookabox ssh --setup`. */
export const DOMAIN = ".kookabox";
/** How much may wait in the socket before we read on. */
const ENOUGH = 4 * 1024 * 1024;

const main = () => fileURLToPath(new URL("./main.js", import.meta.url));
/** For ssh's own settings: "%" has a meaning there, and "\" doesn't work in every shell. */
const word = (path: string) => '"' + path.replaceAll("\\", "/").replaceAll("%", "%%") + '"';

/** The connection is encrypted and checked by HTTPS already. The box's SSH key is new each time, so ssh has nothing to compare. */
const settings = (): [string, string][] => [
  ["User", "sandbox"],
  ["ProxyCommand", word(process.execPath) + " " + word(main()) + " ssh-proxy %n"],
  ["StrictHostKeyChecking", "no"],
  ["UserKnownHostsFile", process.platform === "win32" ? "NUL" : "/dev/null"],
  ["LogLevel", "ERROR"],
];

/** Windows has its own ssh. The one of Git Bash comes first in its terminal, but hangs when it sends us more than 64 KB. */
function program(): string {
  const own = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
  return process.platform === "win32" && existsSync(own) ? own : "ssh";
}

/** Runs ssh, with everything after the box's name as it is. */
export function ssh(boxId: string, more: string[], root: boolean): Promise<number> {
  const args = settings().flatMap(([name, value]) => ["-o", name + "=" + (name === "User" && root ? "root" : value)]);
  return new Promise((resolve, reject) => {
    // Ctrl+C is for the box, or for ssh.
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {});
    spawn(program(), [...args, boxId + DOMAIN, ...more], { stdio: "inherit" })
      .on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new Problem("There is no ssh on this computer. Install OpenSSH, or use: kookabox shell <box>") : err))
      .on("close", (code) => resolve(code ?? 255));
  });
}

/** Lets ssh, scp, rsync and editors use `<box>.kookabox`. Returns the file it wrote. */
export function setUp(): { file: string; included: boolean } {
  // Next to ssh's own file: a name without a path works in every ssh on Windows, and the file has the rights that ssh wants.
  const folder = join(homedir(), ".ssh"), config = join(folder, "config"), line = "Include kookabox_config";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, "kookabox_config"), "# Made by: kookabox ssh --setup\nHost *" + DOMAIN + "\n" + settings().map(([name, value]) => "  " + name + " " + value + "\n").join(""), { mode: 0o600 });
  const before = existsSync(config) ? readFileSync(config, "utf8") : "";
  if (before.split(/\r?\n/).includes(line)) return { file: config, included: false };
  // At the top: further down it would belong to the last "Host" there. Written into the same file, which may be a link.
  writeFileSync(config, line + "\n\n" + before, { mode: 0o600 });
  return { file: config, included: true };
}

/** What ssh starts to reach a box: passes on its input and output until one side ends. */
export async function proxy(boxId: string): Promise<number> {
  const { stdin, stdout } = process;
  const socket = new WebSocket(await socketAddress(boxId, "ssh"));
  socket.binaryType = "arraybuffer";
  let opened = false, why = "";
  await new Promise<void>((resolve) => {
    socket.onopen = () => {
      opened = true;
      stdin.on("data", (part: Buffer) => {
        socket.send(new Uint8Array(part));
        if (socket.bufferedAmount < ENOUGH) return;
        stdin.pause();
        const look = setInterval(() => {
          if (socket.bufferedAmount >= ENOUGH / 2 && socket.readyState === WebSocket.OPEN) return;
          clearInterval(look);
          stdin.resume();
        }, 5);
      });
      stdin.on("end", () => {
        socket.close();
        // ssh is gone. If the other side doesn't answer, the open socket would keep this program alive.
        setTimeout(() => process.exit(0), 2000).unref();
      });
    };
    // SSH itself waits when its reader is slow, so what piles up here is little.
    socket.onmessage = ({ data }: MessageEvent) => void (typeof data === "string" || stdout.write(new Uint8Array(data as ArrayBuffer)));
    socket.onclose = ({ code, reason }) => {
      if (code === 4000) why = reason;
      resolve();
    };
    socket.onerror = () => {}; // "close" always follows
    stdout.on("error", () => socket.close());
  });
  stdin.pause();
  if (!opened) throw new Problem("Couldn't reach the box over SSH.");
  if (why) throw new Problem(why);
  return 0;
}
