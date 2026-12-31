/** KookaBox (https://kookabox.dev) as a provider for Sandbox SDK. */
import { randomUUID } from "node:crypto";
import type { CreateInput, ExecInput, ExecResult, FileInfo, Labels, Provider, SandboxInfo } from "@opencoredev/sandbox-sdk/provider";
import { KookaBox, KookaBoxError, type Box, type CreateBoxOptions } from "kookabox";
import { fail, translate } from "./errors.js";
import { patientFetch } from "./fetch.js";

export type KookaboxCapability = "pause" | "snapshot" | "snapshot-delete" | "size" | "network-policy";

export interface KookaboxOptions {
  /** Default: `KOOKABOX_API_KEY`. */
  apiKey?: string;
  /** Default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev`. */
  baseUrl?: string;
  /** The image of new sandboxes, such as `browser`. Default: `base`, with Node.js, Python and git. */
  image?: string;
  /** `gvisor` is the default. `microvm` gives each sandbox a Linux kernel of its own, where `sudo`, `apt` and Docker work. */
  isolation?: "gvisor" | "microvm";
  /** Make preview links private. `box.preview()` then returns the key in `headers`. */
  privatePreviews?: boolean;
}

/** `box.native` is the box of the `kookabox` package. */
export type KookaboxProvider = Provider<Box, KookaboxCapability>;

const keyLabel = "sandbox-sdk-key";
const presets: Record<"small" | "medium" | "large", { cpu: number; memoryMb: number; diskGb?: number }> = { small: { cpu: 1, memoryMb: 2048 }, medium: { cpu: 2, memoryMb: 4096 }, large: { cpu: 4, memoryMb: 8192 } };
const LONGEST_COMMAND_MS = 900_000;
/** Linux takes up to 128 KB for one argument, and the command has to fit in as well. */
const MOST_INLINE_STDIN = 32 * 1024;

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** KookaBox doesn't take these for a whole box. They still reach each command. */
const isReserved = (name: string) => name === "PATH" || name === "HOME" || name.startsWith("KOOKA_");

function toInfo(box: Box): SandboxInfo {
  const { [keyLabel]: key, ...labels } = box.metadata;
  // A sleeping box still has its programs, and wakes by itself at the next command.
  const state = box.status === "paused" || box.status === "sleeping" ? "paused" : box.status === "stopped" || box.status === "blocked" ? "stopped" : "running";
  return { id: box.id, ...(key === undefined ? {} : { key }), labels, state, createdAt: box.createdAt * 1000 };
}

function seconds(ms: number, what: string): number {
  if (ms < 60_000) throw fail(`${what} must be at least 1 minute`, "unsupported");
  return Math.ceil(ms / 1000);
}

function networkOf(network: CreateInput["network"]): CreateBoxOptions["network"] {
  if (network === undefined || network === "all") return undefined;
  if (network === "none") return { mode: "none" };
  // Without a dot it could be KookaBox's word `packages`, which stands for many sites.
  const odd = network.allow.find((host) => !host.includes("."));
  if (odd !== undefined) throw fail(`network.allow takes names such as api.example.com, not ${odd}`, "unsupported");
  return network.allow.length === 0 ? { mode: "none" } : { mode: "list", allow: network.allow };
}

export function kookabox(options: KookaboxOptions = {}): KookaboxProvider {
  const boxes = new Map<string, Box>();
  let made: KookaBox | undefined;

  function client(): KookaBox {
    if (made) return made;
    if (!(options.apiKey ?? process.env.KOOKABOX_API_KEY)?.trim()) {
      throw fail("no API key", "auth", { hint: "Set KOOKABOX_API_KEY or pass apiKey. Make a key at https://app.kookabox.dev/keys" });
    }
    try {
      return (made = new KookaBox({ apiKey: options.apiKey, baseUrl: options.baseUrl, fetch: patientFetch }));
    } catch (error) {
      throw translate(error, "options");
    }
  }

  function keep(box: Box): Box {
    boxes.set(box.id, box);
    return box;
  }

  async function read(id: string): Promise<Box> {
    try {
      return keep(await client().boxes.get(id));
    } catch (error) {
      throw translate(error, "connect", { sandboxId: id });
    }
  }

  const known = async (id: string) => boxes.get(id) ?? read(id);

  async function all(): Promise<Box[]> {
    try {
      return await client().boxes.list();
    } catch (error) {
      throw translate(error, "list");
    }
  }

  async function change<T>(id: string, doing: string, call: (box: Box) => Promise<T>): Promise<T> {
    const box = await known(id);
    try {
      return await call(box);
    } catch (error) {
      throw translate(error, doing, { sandboxId: id, changes: true });
    }
  }

  async function destroy(id: string): Promise<void> {
    for (let tries = 1; ; tries++) {
      try {
        await change(id, "destroy", (box) => box.delete());
      } catch (error) {
        const { code } = translate(error, "destroy");
        // Two deletes of one box at the same time: the second one can fail while the first is at work. Deleting again does no harm.
        if (tries < 4 && (code === "unavailable" || code === "outcome_unknown")) {
          await new Promise((resolve) => setTimeout(resolve, 500 * tries));
          continue;
        }
        if (code !== "not_found") throw error;
      }
      boxes.delete(id);
      return;
    }
  }

  /** A short command of the adapter itself. */
  async function shell(id: string, script: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return change(id, "command", async (box) => {
      const parts: string[] = [];
      // Live output has no size limit.
      const result = await box.run(script, { timeoutSeconds: 60, onStdout: (text) => void parts.push(text) });
      if (result.timedOut) throw fail("a file command took too long", "timeout", { sandboxId: id });
      return { exitCode: result.exitCode, stdout: parts.join(""), stderr: result.stderr };
    });
  }

  /** Runs a script that ends with 3 when the path is missing, and with 4 when it is of the wrong type. */
  async function onPath(id: string, path: string, script: string): Promise<string> {
    if (!path.startsWith("/")) throw fail(`path must be absolute: ${path}`, "invalid_argument", { sandboxId: id });
    const { exitCode, stdout, stderr } = await shell(id, `p=${quote(path)}\n${script}`);
    if (exitCode === 3) throw fail(`no such file: ${path}`, "file_not_found", { sandboxId: id });
    if (exitCode === 4) throw fail(`not a directory: ${path}`, "invalid_argument", { sandboxId: id });
    if (exitCode !== 0) throw fail(stderr.trim().slice(0, 300) || `file command ended with ${exitCode}`, "provider", { sandboxId: id });
    return stdout;
  }

  const missing = `[ -e "$p" ] || [ -L "$p" ] || exit 3`;
  const printed = `%y\\0%s\\0%T@\\0%m\\0%f\\0`;

  function entries(out: string, pathOf: (name: string) => string): FileInfo[] {
    const fields = out.split("\0");
    const found: FileInfo[] = [];
    for (let i = 0; i + 5 <= fields.length; i += 5) {
      const [type, size, modified, mode, name] = fields.slice(i, i + 5) as [string, string, string, string, string];
      found.push({
        path: pathOf(name),
        type: type === "d" ? "directory" : type === "l" ? "symlink" : "file",
        size: Number(size),
        modifiedAt: Math.round(Number(modified) * 1000),
        mode: parseInt(mode, 8),
      });
    }
    return found;
  }

  /** KookaBox says `not_found` for a missing file and for a missing box. */
  async function fileError(error: unknown, id: string, path: string, doing: string, changes: boolean): Promise<Error> {
    if (error instanceof KookaBoxError && error.code === "not_found") {
      await read(id);
      return fail(`no such file: ${path}`, "file_not_found", { sandboxId: id });
    }
    return translate(error, doing, { sandboxId: id, changes });
  }

  /** Ends what is left of a stopped command, and returns once it is gone. */
  async function end(id: string, token: string): Promise<void> {
    const left = `left() { for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' <"$f" 2>/dev/null | grep -qxF SANDBOX_SDK_RUN=${token} && f=\${f%/environ} && echo "\${f#/proc/}"; done; }`;
    const { exitCode } = await shell(id, `${left}\nfor i in 1 2 3 4 5 6 7 8 9 10; do l=$(left); [ -z "$l" ] && exit 0; kill -KILL $l 2>/dev/null; sleep 0.2; done; exit 1`);
    if (exitCode !== 0) throw fail("a stopped command is still running", "outcome_unknown", { sandboxId: id });
  }

  async function exec(id: string, input: ExecInput): Promise<ExecResult> {
    if (input.timeoutMs > LONGEST_COMMAND_MS) {
      throw fail("a command can run for up to 15 minutes", "unsupported", { sandboxId: id, hint: "Lower timeoutMs, or use box.start() for longer work." });
    }
    const box = await known(id);
    const token = randomUUID();
    const stop = new AbortController();
    const abort = () => stop.abort();
    if (input.signal?.aborted) return { exitCode: null, timedOut: true };
    input.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, input.timeoutMs);
    let staged: string | undefined;
    let sent = false;
    try {
      let stdin = "exec </dev/null";
      if (input.stdin) {
        const bytes = Buffer.from(input.stdin);
        if (bytes.length <= MOST_INLINE_STDIN) stdin = `exec < <(printf %s ${bytes.toString("base64")} | base64 -d)`;
        else {
          staged = `/tmp/.sandbox-sdk-stdin-${token}`;
          await box.files.write(staged, bytes, { signal: stop.signal });
          stdin = `exec <${staged}; rm -f ${staged}`;
        }
      }
      sent = true;
      const result = await box.run(`${stdin}\n${input.command}`, {
        cwd: input.cwd,
        env: { ...input.env, SANDBOX_SDK_RUN: token },
        // For when this program goes away: the server then ends the command by itself.
        timeoutSeconds: Math.min(LONGEST_COMMAND_MS / 1000, Math.ceil(input.timeoutMs / 1000) + 1),
        signal: stop.signal,
        onStdout: (text) => input.onChunk({ stream: "stdout", text }),
        onStderr: (text) => input.onChunk({ stream: "stderr", text }),
      });
      return result.timedOut ? { exitCode: null, timedOut: true } : { exitCode: result.exitCode, timedOut: false };
    } catch (error) {
      if (!stop.signal.aborted) throw translate(error, "exec", { sandboxId: id, changes: sent });
      if (sent) await end(id, token);
      if (staged) await shell(id, `rm -f ${staged}`);
      return { exitCode: null, timedOut: true };
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", abort);
    }
  }

  async function create(input: CreateInput): Promise<SandboxInfo> {
    const reserved = input.secretNames?.find(isReserved);
    if (reserved !== undefined) throw fail(`a secret can't be named ${reserved}`, "invalid_argument");
    const size = typeof input.size === "string" ? presets[input.size] : input.size;
    const metadata: Labels = { ...input.labels, ...(input.key === undefined ? {} : { [keyLabel]: input.key }) };
    const secrets = Object.entries(input.env ?? {}).filter(([key]) => !isReserved(key));
    const name = `sandbox-sdk-${randomUUID()}`;
    const request: CreateBoxOptions = {
      name,
      metadata,
      ...(input.from ? { snapshot: input.from } : { image: options.image, isolation: options.isolation }),
      cpu: size?.cpu,
      memoryMb: size?.memoryMb,
      diskMb: size?.diskGb !== undefined ? Math.ceil(size.diskGb * 1024) : undefined,
      network: networkOf(input.network),
      sleepAfterSeconds: input.idleTimeoutMs === undefined ? undefined : seconds(input.idleTimeoutMs, "idleTimeoutMs"),
      ...(input.timeoutMs === undefined ? {} : { timeoutSeconds: seconds(input.timeoutMs, "timeoutMs"), onTimeout: "delete" }),
      privatePreviews: options.privatePreviews,
      // The API takes no empty list.
      secrets: secrets.length > 0 ? Object.fromEntries(secrets) : undefined,
    };
    if (input.signal?.aborted) throw fail("create aborted", "aborted");
    let box: Box | undefined;
    try {
      // Without the signal: an aborted request could leave a box behind that nobody knows of.
      box = await client().boxes.create(request);
    } catch (error) {
      const failure = translate(error, "create", { changes: true });
      if (failure.code !== "outcome_unknown") throw failure;
      box = (await all().catch(() => [])).find((one) => one.name === name);
      if (!box) throw fail("create: the answer was lost", "outcome_unknown", { hint: `Look for a box named ${name} at https://app.kookabox.dev before you try again.` });
    }
    keep(box);
    if (input.signal?.aborted) {
      await destroy(box.id);
      throw fail("create aborted", "aborted", { sandboxId: box.id });
    }
    return toInfo(box);
  }

  return {
    name: "kookabox",
    keyMode: "best-effort",
    commandShell: "bash",
    procActivity: true,
    capabilities: new Set<KookaboxCapability>(["pause", "snapshot", "snapshot-delete", "size", "network-policy"]),
    create,
    destroy,
    exec,

    async find(key) {
      const [box] = (await all()).filter((one) => one.metadata[keyLabel] === key && one.status !== "blocked").sort((a, b) => a.createdAt - b.createdAt);
      if (!box) return undefined;
      keep(box);
      // The core asks find() to bring a stopped sandbox back.
      if (box.status === "stopped") await change(box.id, "start", (one) => one.start());
      return toInfo(box);
    },

    connect: async (id) => toInfo(await read(id)),

    async list(labels) {
      const wanted = Object.entries(labels);
      return (await all()).filter((box) => wanted.every(([key, value]) => box.metadata[key] === value)).map((box) => toInfo(keep(box)));
    },

    files: {
      writeCreatesParents: true,
      editInGuest: "replace",
      listOrder: "directory",

      async read(id, path) {
        const box = await known(id);
        try {
          return await box.files.readBytes(path);
        } catch (error) {
          throw await fileError(error, id, path, "read file", false);
        }
      },

      async write(id, path, data) {
        const box = await known(id);
        try {
          await box.files.write(path, data);
        } catch (error) {
          throw await fileError(error, id, path, "write file", true);
        }
      },

      async readRange(id, path, { offset, length }) {
        const out = await onPath(id, path, `[ -e "$p" ] || exit 3\ntail -c +${offset + 1} -- "$p" | head -c ${length} | base64 -w0`);
        return new Uint8Array(Buffer.from(out, "base64"));
      },

      async stat(id, path) {
        const out = await onPath(id, path, `${missing}\nfind "$p" -maxdepth 0 -printf '${printed}'`);
        return entries(out, () => path)[0]!;
      },

      async list(id, path) {
        const out = await onPath(id, path, `${missing}\n[ -d "$p" ] || exit 4\nfind "$p/." -mindepth 1 -maxdepth 1 -printf '${printed}'`);
        const folder = path.replace(/\/+$/, "");
        return entries(out, (name) => `${folder}/${name}`);
      },

      async remove(id, path, { recursive }) {
        await onPath(id, path, `${missing}\nrm -f ${recursive ? "-r" : "-d"} -- "$p"`);
      },

      async mkdir(id, path) {
        await onPath(id, path, `mkdir -p -- "$p"`);
      },
    },

    async previewUrl(id, port) {
      const box = await read(id);
      return {
        url: box.previewUrlTemplate.replace("{port}", String(port)),
        // Without the first one, a program that looks like a browser gets a page that says who made the app.
        headers: { "X-Kookabox-Skip-Warning": "1", ...(box.previewKey ? { "X-Kookabox-Key": box.previewKey } : {}) },
      };
    },

    native(id) {
      const box = boxes.get(id);
      if (!box) throw fail("this sandbox isn't connected", "not_found", { sandboxId: id });
      return box;
    },

    async close(id) {
      boxes.delete(id);
    },

    async pause(id) {
      await change(id, "pause", (box) => box.pause());
    },

    async resume(id) {
      const { status } = await read(id);
      if (status !== "running") await change(id, "resume", (box) => (status === "paused" ? box.resume() : box.start()));
    },

    isStopped: async (id) => ["paused", "sleeping", "stopped"].includes((await read(id)).status),

    async snapshot(id, snapshotOptions) {
      if (snapshotOptions?.expiresInMs) throw fail("snapshots stay until you delete them; leave out expiresInMs", "unsupported", { sandboxId: id });
      return change(id, "snapshot", async (box) => ({ id: (await (await box.saveSnapshot()).wait()).id }));
    },

    async deleteSnapshot(snapshotId) {
      try {
        await (await client().snapshots.get(snapshotId)).delete();
        return true;
      } catch (error) {
        const failure = translate(error, "delete snapshot", { changes: true });
        if (failure.code === "not_found") return false;
        throw failure;
      }
    },
  };
}
