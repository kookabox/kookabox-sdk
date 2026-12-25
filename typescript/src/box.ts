import { KookaBoxError } from "./errors.js";
import type { CallOptions, Http } from "./http.js";
import type { BoxData, CommandResult, RunOptions, SecretInfo, UploadedFile } from "./types.js";

const at = (id: string, rest = "") => "/v1/boxes/" + encodeURIComponent(id) + rest;

/** The box's details as they were at the last call: `box.status`, `box.name` and so on. `refresh()` reads them again. */
export interface Box extends BoxData {}

export class Box {
  readonly #http: Http;
  readonly files: BoxFiles;
  readonly secrets: BoxSecrets;

  /** Use `kooka.boxes` to get one. */
  constructor(http: Http, data: BoxData) {
    this.#http = http;
    Object.assign(this, data);
    this.files = new BoxFiles(http, data.id);
    this.secrets = new BoxSecrets(http, data.id);
  }

  async #update(method: string, rest: string, json?: unknown, options?: CallOptions): Promise<this> {
    const data = await this.#http.json<BoxData>(method, at(this.id, rest), { json, timeoutMs: 120_000, ...options });
    delete this.warnings;
    return Object.assign(this, data);
  }

  /** Runs a shell command and waits until it is done. It doesn't throw when the command fails: look at `exitCode`. */
  async run(command: string, options: RunOptions & CallOptions = {}): Promise<CommandResult> {
    const { cwd, timeoutSeconds, user, signal } = options;
    return this.#http.json("POST", at(this.id, "/exec"), {
      json: { command, cwd, timeout_seconds: timeoutSeconds, user },
      // The API stops the command. This is for when no answer comes at all.
      timeoutMs: ((timeoutSeconds ?? 60) + 60) * 1000,
      signal,
    });
  }

  /** The public address of a web server in the box. Anyone with the link can open it. The server must listen on 0.0.0.0. */
  previewUrl(port: number): string {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new KookaBoxError("invalid_options", "A port is a whole number from 1 to 65535.");
    return this.previewUrlTemplate.replace("{port}", String(port));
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

  /** Freezes the programs in memory. */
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

  /** Puts the box to sleep after this long without use. `wakeOnVisit` gives visitors of a preview link a Start button, and needs a start command. */
  setSleep(sleepAfterSeconds: number, { wakeOnVisit, ...options }: { wakeOnVisit?: boolean } & CallOptions = {}): Promise<this> {
    return this.#update("POST", "/sleep", { sleep_after_seconds: sleepAfterSeconds, wake_on_visit: wakeOnVisit }, options);
  }

  removeSleep(options?: CallOptions): Promise<this> {
    return this.#update("DELETE", "/sleep", undefined, options);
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

  /** Deletes the box and every file in it, for good. */
  async delete(options?: CallOptions): Promise<void> {
    await this.#http.json("DELETE", at(this.id), { timeoutMs: 120_000, ...options });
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

  /** Writes a file, up to 1 GB. Makes missing folders, and replaces a file that is there. With `format: "tar"` it unpacks an archive into a folder. */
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

  /** Adds secrets, or replaces the ones with the same name. Returns the names of all of them. */
  async set(secrets: Record<string, string>, options?: CallOptions): Promise<SecretInfo[]> {
    return (await this.#http.json<{ data: SecretInfo[] }>("POST", this.#path, { json: { secrets }, timeoutMs: 60_000, ...options })).data;
  }

  async delete(name: string, options?: CallOptions): Promise<void> {
    await this.#http.json("DELETE", this.#path + "/" + encodeURIComponent(name), { timeoutMs: 60_000, ...options });
  }
}
