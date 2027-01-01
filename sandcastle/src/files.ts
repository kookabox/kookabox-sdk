import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Box } from "kookabox";

/** KookaBox takes up to 100 MB in one upload. A repo with a long history can be bigger, so it goes in pieces. */
const PIECE = 64 * 1024 * 1024;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

async function sh(box: Box, script: string): Promise<void> {
  const { exitCode, stderr, timedOut } = await box.run(script, { timeoutSeconds: 900 });
  if (timedOut || exitCode !== 0) throw new Error(`kookabox(): copying failed: ${stderr.trim().slice(-500) || `exit code ${exitCode}`}`);
}

async function upload(box: Box, hostPath: string, boxPath: string): Promise<void> {
  const file = await open(hostPath);
  const piece = `/tmp/.sandcastle-piece-${randomUUID()}`;
  try {
    const { size } = await file.stat();
    for (let at = 0; at === 0 || at < size; at += PIECE) {
      const bytes = Buffer.alloc(Math.min(PIECE, size - at));
      let got = 0;
      while (got < bytes.length) {
        const { bytesRead } = await file.read(bytes, got, bytes.length - got, at + got);
        if (bytesRead === 0) throw new Error(`kookabox(): ${hostPath} changed while it was copied`);
        got += bytesRead;
      }
      if (at === 0) await box.files.write(boxPath, bytes);
      else {
        await box.files.write(piece, bytes);
        await sh(box, `cat ${piece} >> ${quote(boxPath)}; s=$?; rm -f ${piece}; exit $s`);
      }
    }
  } finally {
    await file.close();
  }
}

/** Through stdout, because a tar for Windows and one for Linux don't agree on what `C:` means. */
async function pack(folder: string, archive: string): Promise<void> {
  const tar = spawn("tar", ["-czf", "-", "."], { cwd: folder, stdio: ["ignore", "pipe", "pipe"] });
  let why = "";
  tar.stderr.on("data", (text: Buffer) => (why += text.toString()));
  const [[code]] = await Promise.all([once(tar, "close") as Promise<[number | null]>, pipeline(tar.stdout, createWriteStream(archive))]);
  if (code !== 0) throw new Error(`kookabox(): tar failed: ${why.trim()}`);
}

export async function copyIn(box: Box, hostPath: string, boxPath: string): Promise<void> {
  const info = await stat(hostPath);
  if (!info.isDirectory()) {
    await upload(box, hostPath, boxPath);
    // Windows has no such modes.
    if (process.platform !== "win32") await sh(box, `chmod ${(info.mode & 0o777).toString(8)} ${quote(boxPath)}`);
    return;
  }
  const folder = await mkdtemp(join(tmpdir(), "sandcastle-kookabox-"));
  const archive = `/tmp/.sandcastle-${randomUUID()}.tar.gz`;
  try {
    await pack(hostPath, join(folder, "in.tar.gz"));
    await upload(box, join(folder, "in.tar.gz"), archive);
    await sh(box, `mkdir -p ${quote(boxPath)} && tar -xzf ${archive} -C ${quote(boxPath)}; s=$?; rm -f ${archive}; exit $s`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function copyFileOut(box: Box, boxPath: string, hostPath: string): Promise<void> {
  const bytes = await box.files.readBytes(boxPath);
  await mkdir(dirname(hostPath), { recursive: true });
  await writeFile(hostPath, bytes);
}
