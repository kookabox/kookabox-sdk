import { KookaBoxError } from "./errors.js";
import { bytesOf, decoder, joined, type CallOptions, type Http } from "./http.js";
import { BoxPrograms } from "./programs.js";
import { Snapshot } from "./snapshots.js";
import type { BoxData, CommandResult, LiveOptions, NetworkDetails, NetworkOptions, RunOptions, SecretInfo, SnapshotData, UploadedFile } from "./types.js";

const at = (id: string, rest = "") => "/v1/boxes/" + encodeURIComponent(id) + rest;

/** The box's details as they were at the last call: `box.status`, `box.name` and so on. `refresh()` reads them again. */
export interface Box extends BoxData {}

export class Box {
  readonly #http: Http;
  readonly files: BoxFiles;
  readonly secrets: BoxSecrets;
  /** Programs that run in the background. */
  readonly programs: BoxPrograms;

  /** Use `kooka.boxes` to get one. */
  constructor(http: Http, data: BoxData) {
    this.#http = http;
    Object.assign(this, data);
    this.files = new BoxFiles(http, data.id);
    this.secrets = new BoxSecrets(http, data.id);
    this.programs = new BoxPrograms(http, at(data.id));
  }

  async #update(method: string, rest: string, json?: unknown, options?: CallOptions): Promise<this> {
    const data = await this.#http.json<BoxData>(method, at(this.id, rest), { json, timeoutMs: 120_000, ...options });
    delete this.warnings;
    return Object.assign(this, data);
  }

  /**
   * Runs a shell command and waits until it is done. It doesn't throw when the command fails: look at `exitCode`.
   * With `onStdout` or `onStderr` you also get the output while it runs.
   */
  async run(command: string, options: RunOptions & LiveOptions & CallOptions = {}): Promise<CommandResult> {
    const { cwd, timeoutSeconds, user, env, onStdout, onStderr, signal } = options;
    const json = { command, cwd, timeout_seconds: timeoutSeconds, user, env };
    if (onStdout || onStderr) return this.#runLive(json, { onStdout, onStderr }, signal);
    return this.#http.json("POST", at(this.id, "/exec"), {
      json,
      // The API stops the command. This is for when no answer comes at all.
      timeoutMs: ((timeoutSeconds ?? 60) + 60) * 1000,
      signal,
    });
  }

  async #runLive(json: object, { onStdout, onStderr }: LiveOptions, signal?: AbortSignal): Promise<CommandResult> {
    const stdout = new Shown(onStdout), stderr = new Shown(onStderr);
    for await (const line of this.#http.lines("POST", at(this.id, "/exec"), { json: { ...json, stream: true, encoding: "base64" }, signal })) {
      if (line.type === "stdout") await stdout.add(bytesOf(line.data));
      if (line.type === "stderr") await stderr.add(bytesOf(line.data));
      if (line.type !== "end") continue;
      const result = { exitCode: line.exit_code ?? -1, stdout: await stdout.all(), stderr: await stderr.all(), timedOut: line.ended_by === "time_limit" };
      return stdout.cut || stderr.cut ? { ...result, truncated: true } : result;
    }
    throw new KookaBoxError("connection_failed", "The connection to the box was lost, and the command was stopped.", 200);
  }

  /**
   * The public address of a web server in the box. Anyone with the link can open it. The server must listen on 0.0.0.0.
   * With private previews the link has the secret key in it, so send it only to people who may see the app.
   */
  previewUrl(port: number): string {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new KookaBoxError("invalid_options", "A port is a whole number from 1 to 65535.");
    return this.previewUrlTemplate.replace("{port}", String(port)) + (this.previewKey ? "?kookabox_key=" + this.previewKey : "");
  }

  /** Waits until the packages from `create()` are installed. Throws `packages_failed` when they can't be. */
  async waitForPackages({ timeoutSeconds = 600, signal }: { timeoutSeconds?: number } & CallOptions = {}): Promise<this> {
    const end = Date.now() + timeoutSeconds * 1000;
    while (this.packages?.status === "installing") {
      if (Date.now() >= end) throw new KookaBoxError("timeout", "The packages weren't installed within " + timeoutSeconds + " seconds.");
      await new Promise((resolve) => setTimeout(resolve, Math.min(2000, end - Date.now())));
      signal?.throwIfAborted();
      await this.refresh({ signal });
    }
    if (this.packages?.status === "failed") throw new KookaBoxError("packages_failed", this.packages.error ?? "The packages couldn't be installed.");
    return this;
  }

  /** Waits until the repo from `create()` is downloaded. Throws `repo_failed` when it can't be. */
  async waitForRepo({ timeoutSeconds = 600, signal }: { timeoutSeconds?: number } & CallOptions = {}): Promise<this> {
    const end = Date.now() + timeoutSeconds * 1000;
    while (this.repo?.status === "downloading") {
      if (Date.now() >= end) throw new KookaBoxError("timeout", "The repo wasn't downloaded within " + timeoutSeconds + " seconds.");
      await new Promise((resolve) => setTimeout(resolve, Math.min(2000, end - Date.now())));
      signal?.throwIfAborted();
      await this.refresh({ signal });
    }
    if (this.repo?.status === "failed") throw new KookaBoxError("repo_failed", this.repo.error ?? "The repo couldn't be downloaded.");
    return this;
  }

  /** Reads the box's details again. */
  refresh(options?: CallOptions): Promise<this> {
    return this.#update("GET", "", undefined, options);
  }

  start(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/start", undefined, options);
  }

  /** Ends the programs and keeps the files. */
  stop(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/stop", undefined, options);
  }

  /** Freezes the programs and saves them, so usually only disk costs: see `programsSaved`. */
  pause(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/pause", undefined, options);
  }

  resume(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/resume", undefined, options);
  }

  /** Ends the box after this long, whatever it is doing. `onTimeout: "delete"` also removes its files. */
  setTimeout(timeoutSeconds: number, { onTimeout, ...options }: { onTimeout?: "stop" | "delete" } & CallOptions = {}): Promise<this> {
    return this.#update("POST", "/timeout", { timeout_seconds: timeoutSeconds, on_timeout: onTimeout }, options);
  }

  removeTimeout(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/timeout", undefined, options);
  }

  /**
   * Deletes the box and its files for good once it has been stopped for this long, from 3600. Starting it cancels that, and the next stop
   * counts anew. If it is stopped now, the time starts now. A paused or sleeping box isn't stopped.
   */
  setDeleteAfterStop(seconds: number, options?: CallOptions): Promise<this> {
    return this.#update("POST", "/delete-after-stop", { delete_after_stopped_seconds: seconds }, options);
  }

  /** A stopped box then stays until you delete it. */
  removeDeleteAfterStop(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/delete-after-stop", undefined, options);
  }

  /** Puts the box to sleep after this long without use, from 60 seconds, or from 300 while visitors can wake it. `wakeOnVisit` gives visitors of a preview link a Start button, and needs a start command. */
  setSleep(sleepAfterSeconds: number, { wakeOnVisit, ...options }: { wakeOnVisit?: boolean } & CallOptions = {}): Promise<this> {
    return this.#update("POST", "/sleep", { sleep_after_seconds: sleepAfterSeconds, wake_on_visit: wakeOnVisit }, options);
  }

  removeSleep(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/sleep", undefined, options);
  }

  /**
   * `true`: only people with the full link from `previewUrl()` can open the box's preview links, on every port.
   * `false`: anyone with a link can, and the key is forgotten. Names under your own domain are always open.
   */
  setPrivatePreviews(on: boolean, options?: CallOptions): Promise<this> {
    return this.#update("POST", "/preview-access", { private: on }, options);
  }

  /** Gives the box a new preview key. Every private link from before stops working. The previews must be private already. */
  newPreviewKey(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/preview-access", { new_key: true }, options);
  }

  /**
   * Limits which websites the box can reach: `{ mode: "list", allow: ["api.example.com", "packages"] }`. It works at once, replaces the
   * whole list, and ends connections that aren't allowed any more. With a limit, databases and SSH don't work.
   */
  setNetwork({ mode, allow }: NetworkOptions, options?: CallOptions): Promise<this> {
    return this.#update("POST", "/network", { mode, allow }, options);
  }

  /** Where the box can connect, and the last websites it was refused: what may be missing from your list. */
  async getNetwork(options?: CallOptions): Promise<NetworkDetails> {
    const { mode, allow, refused } = await this.#http.json<NetworkDetails>("GET", at(this.id, "/network"), { timeoutMs: 60_000, ...options });
    return { mode, allow, refused };
  }

  /** A command that runs each time the box starts. */
  setStartCommand(command: string, options?: CallOptions): Promise<this> {
    return this.#update("POST", "/start-command", { command }, options);
  }

  removeStartCommand(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/start-command", undefined, options);
  }

  restartStartCommand(options?: CallOptions): Promise<this> {
    return this.#update("POST", "/start-command/restart", undefined, options);
  }

  /** The last output of the start command. */
  async startCommandOutput(options?: CallOptions): Promise<string> {
    return (await this.#http.json<{ output: string }>("GET", at(this.id, "/start-command/output"), { timeoutMs: 60_000, ...options })).output;
  }

  /** The most this box may cost in its whole life, in Australian dollars. */
  setSpendLimit(spendLimit: number, options?: CallOptions): Promise<this> {
    return this.#update("POST", "/spend-limit", { spend_limit: spendLimit }, options);
  }

  removeSpendLimit(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/spend-limit", undefined, options);
  }

  /**
   * Saves the box's files, packages and settings, so that new boxes can start from them. It returns at once: `await snapshot.wait()` until it is ready.
   * A running box stands still meanwhile, then goes on. Secrets aren't saved, but a key that you wrote into a file is.
   */
  async saveSnapshot({ name, ...options }: { name?: string } & CallOptions = {}): Promise<Snapshot> {
    return new Snapshot(this.#http, await this.#http.json<SnapshotData>("POST", at(this.id, "/snapshots"), { json: { name }, timeoutMs: 120_000, ...options }));
  }

  /**
   * Makes a new box that is the same: files, packages, size, settings and secrets. This box can go on running, and stands still while its files are copied.
   * Programs aren't copied: the start command runs in the copy, and you start the others there yourself. It can take a minute.
   */
  async copy({ name, ...options }: { name?: string } & CallOptions = {}): Promise<Box> {
    return new Box(this.#http, await this.#http.json<BoxData>("POST", at(this.id, "/copy"), { json: { name }, timeoutMs: 180_000, ...options }));
  }

  /** Deletes the box and every file in it, for good. */
  async delete(options?: CallOptions): Promise<void> {
    await this.#http.json("DELETE", at(this.id), { timeoutMs: 120_000, ...options });
  }
}

/** One stream of a live command: shows all of it, and keeps as much as a normal answer has. */
class Shown {
  static readonly #most = 4 * 1024 * 1024;
  readonly #show: LiveOptions["onStdout"];
  readonly #decoder = decoder();
  readonly #kept: Uint8Array[] = [];
  #size = 0;
  cut = false;

  constructor(show: LiveOptions["onStdout"]) {
    this.#show = show;
  }

  async add(bytes: Uint8Array): Promise<void> {
    const kept = bytes.subarray(0, Shown.#most - this.#size);
    this.cut ||= kept.length < bytes.length;
    if (kept.length > 0) this.#kept.push(kept);
    this.#size += kept.length;
    const text = this.#decoder.decode(bytes, { stream: true });
    if (text) await this.#show?.(text);
  }

  async all(): Promise<string> {
    const half = this.#decoder.decode(); // half a letter, at the very end
    if (half) await this.#show?.(half);
    return decoder().decode(joined(this.#kept));
  }
}

type FileOptions = CallOptions & {
  /** `tar`: a whole folder as a tar archive. */
  format?: "tar";
};

export class BoxFiles {
  readonly #http: Http;
  readonly #path: string;

  constructor(http: Http, id: string) {
    this.#http = http;
    this.#path = at(id, "/files");
  }

  /** Reads a text file. `path` is absolute, such as `/workspace/notes.txt`. */
  async read(path: string, options?: CallOptions): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path, options));
  }

  async readBytes(path: string, { format, signal }: FileOptions = {}): Promise<Uint8Array> {
    return this.#http.bytes(this.#path, { query: { path, format }, signal });
  }

  /** Writes a file, up to 100 MB. Makes missing folders, and replaces a file that is there. With `format: "tar"` it unpacks an archive into a folder. */
  async write(path: string, data: string | Uint8Array | ArrayBuffer | Blob, { format, signal }: FileOptions = {}): Promise<UploadedFile> {
    return this.#http.json("PUT", this.#path, { query: { path, format }, bytes: data, signal });
  }
}

/** Environment variables for the programs in the box. Their values can't be read back. */
export class BoxSecrets {
  readonly #http: Http;
  readonly #path: string;

  constructor(http: Http, id: string) {
    this.#http = http;
    this.#path = at(id, "/secrets");
  }

  async list(options?: CallOptions): Promise<SecretInfo[]> {
    return (await this.#http.json<{ data: SecretInfo[] }>("GET", this.#path, { timeoutMs: 60_000, ...options })).data;
  }

  /**
   * Adds secrets, or replaces the ones with the same name. Returns the names of all of them.
   *
   * `protectedSites` protects some of them: the sites each may go to. Programs in the box then get a stand-in, and the real value is put in on the way to
   * those sites. Without it, a secret keeps the sites it has. An empty list turns protection off.
   */
  async set(secrets: Record<string, string>, { protectedSites, ...options }: { protectedSites?: Record<string, string[]> } & CallOptions = {}): Promise<SecretInfo[]> {
    return (await this.#http.json<{ data: SecretInfo[] }>("POST", this.#path, { json: { secrets, protected_sites: protectedSites }, timeoutMs: 60_000, ...options })).data;
  }

  async delete(name: string, options?: CallOptions): Promise<void> {
    await this.#http.json("DELETE", this.#path + "/" + encodeURIComponent(name), { timeoutMs: 60_000, ...options });
  }
}
