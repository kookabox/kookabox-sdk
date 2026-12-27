import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, openAsBlob, readdirSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { basename, join, posix, resolve, sep } from "node:path";
import { create, extract, type WriteEntry } from "tar";
import type { Box } from "kookabox";
import { quoted } from "./args.js";
import { Problem } from "./ui.js";

/** One upload may have 100 MB. */
const MOST = 90_000_000;
/** So many files in one archive, so that a box with little memory can unpack it. */
const MOST_FILES = 5000;

export type Copied = { files: number; bytes: number; leftOut: string[] };
/** `path` is relative to the folder, with `/` on every system. */
type Entry = { path: string; bytes: number; folder: boolean };

/** Everything in a folder. Links that lead out of it are left out, and so is what `skip` names. */
export function filesIn(root: string, skip: (name: string) => boolean = () => false): { entries: Entry[]; leftOut: string[] } {
  const entries: Entry[] = [], leftOut: string[] = [];
  const walk = (under: string): void => {
    for (const { name } of readdirSync(join(root, under), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = under ? under + "/" + name : name;
      if (skip(name)) {
        leftOut.push(path);
        continue;
      }
      const info = lstatSync(join(root, path));
      if (info.isDirectory()) {
        entries.push({ path, bytes: 0, folder: true });
        walk(path);
      } else if (info.isFile()) {
        entries.push({ path, bytes: info.size, folder: false });
      } else if (info.isSymbolicLink() && staysInside(under, readlinkSync(join(root, path)))) {
        entries.push({ path, bytes: 0, folder: false });
      } else leftOut.push(path);
    }
  };
  walk("");
  return { entries, leftOut };
}

function staysInside(folder: string, target: string): boolean {
  const to = sep === "\\" ? target.replaceAll("\\", "/") : target;
  if (to.startsWith("/") || /^[a-z]:/i.test(to)) return false;
  const at = posix.normalize(posix.join(folder, to));
  return at !== ".." && !at.startsWith("../");
}

export async function uploadFolder(box: Box, from: string, to: string, { entries, leftOut }: ReturnType<typeof filesIn>, signal?: AbortSignal): Promise<Copied> {
  const big = entries.filter((e) => e.bytes > MOST);
  let some: Entry[] = [], bytes = 0;
  const send = async () => {
    // "./" before each name: one that starts with "@" would otherwise mean another archive.
    const archive = create({ cwd: from, gzip: true, portable: true, strict: true, noDirRecurse: true, onWriteEntry: canRun }, some.map((e) => "./" + e.path));
    await box.files.write(to, await new Response(archive).arrayBuffer(), { format: "tar", signal });
    some = [];
    bytes = 0;
  };
  for (const entry of entries) {
    if (entry.bytes > MOST) continue;
    if (some.length > 0 && (bytes + entry.bytes > MOST || some.length >= MOST_FILES)) await send();
    some.push(entry);
    bytes += entry.bytes;
  }
  if (some.length > 0) await send();
  else if (entries.length === 0) await run(box, "mkdir -p -- " + quoted(to), signal);
  for (const entry of big) await uploadFile(box, join(from, entry.path), posix.join(to, entry.path), signal);
  return { files: entries.filter((e) => !e.folder).length, bytes: entries.reduce((sum, e) => sum + e.bytes, 0), leftOut };
}

/** Windows doesn't know which files are programs, so there every file may run, as with Docker. */
function canRun(entry: WriteEntry): void {
  if (process.platform === "win32") entry.mode = 0o755;
}

export async function uploadFile(box: Box, from: string, to: string, signal?: AbortSignal): Promise<Copied> {
  const file = await openAsBlob(from);
  if (file.size <= MOST) await box.files.write(to, file, { signal });
  else {
    const parts = "/tmp/.kookabox-" + randomBytes(6).toString("hex");
    try {
      for (let i = 0; i * MOST < file.size; i++) await box.files.write(parts + "/" + String(i).padStart(5, "0"), file.slice(i * MOST, (i + 1) * MOST), { signal });
      // Each part goes as soon as it is added, so the box needs little more disk than the file.
      await run(box, `set -e; mkdir -p -- ${quoted(posix.dirname(to))}; : > ${parts}/all; for p in ${parts}/0*; do cat "$p" >> ${parts}/all; rm "$p"; done; mv -f -- ${parts}/all ${quoted(to)}`, signal);
    } finally {
      await box.run("rm -rf " + parts).catch(() => {});
    }
  }
  return { files: 1, bytes: file.size, leftOut: [] };
}

async function run(box: Box, command: string, signal?: AbortSignal): Promise<string> {
  const { exitCode, stdout, stderr } = await box.run(command, { timeoutSeconds: 900, signal });
  if (exitCode !== 0) throw new Problem("Copying failed in the box: " + (stderr.trim() || "exit code " + exitCode));
  return stdout.trim();
}

export type Kind = "folder" | "file" | "nothing";
export async function kindInBox(box: Box, path: string): Promise<Kind> {
  const p = quoted(path);
  return (await run(box, `if [ -d ${p} ]; then echo folder; elif [ -e ${p} ]; then echo file; else echo nothing; fi`)) as Kind;
}
export function kindHere(path: string): Kind {
  const info = statSync(path, { throwIfNoEntry: false });
  return !info ? "nothing" : info.isDirectory() ? "folder" : "file";
}

export async function downloadFile(box: Box, from: string, to: string): Promise<Copied> {
  const bytes = await box.files.readBytes(from);
  mkdirSync(resolve(to, ".."), { recursive: true });
  writeFileSync(to, bytes);
  return { files: 1, bytes: bytes.length, leftOut: [] };
}

/**
 * Unpacks a folder here. The archive comes from a box, where code may run that nobody trusts, so only plain files and folders are taken. A link
 * could lead out of the folder. The tar package refuses names with "..", whole paths, and to write through a link that is there already.
 */
export async function downloadFolder(box: Box, from: string, to: string): Promise<Copied> {
  if (from === "/") throw new Problem("That is the whole box. Copy one of its folders.");
  const archive = await box.files.readBytes(from, { format: "tar" });
  mkdirSync(to, { recursive: true });
  const done: Copied = { files: 0, bytes: 0, leftOut: [] };
  await extract({
    input: archive,
    cwd: to,
    preserveOwner: false,
    strip: 1, // The archive starts with the folder's own name.
    strict: true, // A file that can't be written is an error, not a line in a log.
    filter: (path, { type, size }) => {
      if (type === "Directory") return true;
      if (type !== "File" && type !== "OldFile") {
        done.leftOut.push(path.replace(/^[^/]*\//, ""));
        return false;
      }
      done.files++;
      done.bytes += size;
      return true;
    },
  });
  return done;
}

/**
 * `demo:notes.txt` is in the box "demo", under /workspace. A plain path is on this computer. `C:\notes.txt` is too: one letter is a drive on Windows.
 * A file here with ":" in its name needs "./" before it.
 */
export function placeOf(word: string): { box?: string; path: string } {
  const [, box, path] = /^([^/\\:]+):(.*)$/s.exec(word) ?? [];
  if (box === undefined || (box.length === 1 && process.platform === "win32")) return { path: word };
  return { box, path: posix.resolve("/workspace", path!) + (/(^|\/)$/.test(path!) ? "/" : "") };
}

/** A target that ends with "/", or is "." or "..", is the folder to copy into. Anything else is the new name. */
export const isFolderName = (path: string): boolean => /(^|[/\\])\.{0,2}$/.test(path);
export const nameOf = (path: string): string => basename(resolve(path));
