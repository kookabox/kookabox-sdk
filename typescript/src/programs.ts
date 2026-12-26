import { KookaBoxError } from "./errors.js";
import { bytesOf, decoder, joined, wait, type CallOptions, type Http } from "./http.js";
import type { ProgramData, ProgramOutput, StartProgramOptions } from "./types.js";

/** How much input fits in one call. */
const MOST_INPUT = 256 * 1024;
/** So many times in a row the output may be lost before the caller hears of it. */
const TRIES = 6;

export class BoxPrograms {
  readonly #http: Http;
  readonly #path: string;

  constructor(http: Http, boxPath: string) {
    this.#http = http;
    this.#path = boxPath + "/programs";
  }

  /**
   * Starts a program in the background and returns at once. It runs until it ends, you stop it, or the box stops or falls asleep.
   * A quiet program doesn't keep a box awake.
   */
  async start(command: string, options: StartProgramOptions & CallOptions = {}): Promise<Program> {
    const { cwd, user, env, stdin, timeoutSeconds, signal } = options;
    const json = { command, cwd, user, env, stdin, timeout_seconds: timeoutSeconds };
    return new Program(this.#http, this.#path, await this.#http.json<ProgramData>("POST", this.#path, { json, timeoutMs: 120_000, signal }));
  }

  /** The programs that run, and the last ones that ended. It works while the box is off, too. */
  async list(options?: CallOptions): Promise<Program[]> {
    const { data } = await this.#http.json<{ data: ProgramData[] }>("GET", this.#path, { timeoutMs: 60_000, ...options });
    return data.map((program) => new Program(this.#http, this.#path, program));
  }

  async get(id: string, options?: CallOptions): Promise<Program> {
    return new Program(this.#http, this.#path, await this.#http.json<ProgramData>("GET", this.#path + "/" + encodeURIComponent(id), { timeoutMs: 60_000, ...options }));
  }
}

/** The program's details as they were at the last call: `program.status`, `program.exitCode` and so on. `refresh()` reads them again. */
export interface Program extends ProgramData {}

export class Program {
  readonly #http: Http;
  readonly #path: string;
  readonly #input: { bytes: Uint8Array; close: boolean; done: () => void; failed: (err: unknown) => void }[] = [];
  #sending = false;

  /** Use `box.programs` to get one. */
  constructor(http: Http, programsPath: string, data: ProgramData) {
    this.#http = http;
    this.#path = programsPath + "/" + encodeURIComponent(data.id);
    Object.assign(this, data);
  }

  async refresh(options?: CallOptions): Promise<this> {
    return Object.assign(this, await this.#http.json<ProgramData>("GET", this.#path, { timeoutMs: 60_000, ...options }));
  }

  /**
   * The output, piece by piece: what is kept, and then what comes, until the program ends. A lost connection is picked up where it was.
   * We keep the last 2 MB of each program. `follow: false` stops after what is there now. `cursor` goes on after an earlier piece.
   */
  async *output({ follow = true, cursor, signal }: { follow?: boolean; cursor?: string } & CallOptions = {}): AsyncGenerator<ProgramOutput, void, undefined> {
    const decoders = { stdout: decoder(), stderr: decoder() };
    let skipped = 0;
    for (let lost = 0; ; ) {
      const began = Date.now();
      let last: string | undefined, moved = false, why: unknown;
      try {
        for await (const line of this.#http.lines("GET", this.#path + "/output", { query: { cursor, follow: follow ? "true" : undefined, encoding: "base64" }, signal })) {
          last = line.type;
          cursor = line.cursor ?? cursor;
          if (line.type === "skipped") skipped += line.bytes ?? 0;
          if (line.type !== "stdout" && line.type !== "stderr") continue;
          moved = true;
          const bytes = bytesOf(line.data);
          const part: ProgramOutput = { stream: line.type, text: decoders[line.type].decode(bytes, { stream: true }), bytes, cursor: cursor ?? "", skipped };
          skipped = 0;
          yield part;
        }
      } catch (err) {
        if (signal?.aborted || !isLost(err)) throw err;
        why = err;
      }
      if (why === undefined && (last === "end" || (last === "more" && !follow))) break;
      // "more" also comes after 15 minutes. Without an end, the connection was lost.
      const fine = last !== undefined && (moved || Date.now() - began > 5000);
      lost = fine ? 0 : lost + 1;
      if (lost >= TRIES) throw why ?? new KookaBoxError("connection_failed", "The connection to KookaBox was lost during the output.");
      if (last !== "more" || !fine) await wait(Math.min(500 * 2 ** lost, 8000), signal);
    }
    for (const stream of ["stdout", "stderr"] as const) {
      const text = decoders[stream].decode(); // half a letter, at the very end
      if (text || skipped) yield { stream, text, bytes: new Uint8Array(), cursor: cursor ?? "", skipped };
      skipped = 0;
    }
  }

  /**
   * Sends input to a program that was started with `stdin: true`. Done when the program can read it. You don't have to wait for one
   * `write()` before the next: they stay in order, and those that wait go together.
   */
  async write(data: string | Uint8Array): Promise<void> {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const parts: Promise<void>[] = [];
    for (let at = 0; at < bytes.length; at += MOST_INPUT) parts.push(this.#give(bytes.slice(at, at + MOST_INPUT), false));
    await Promise.all(parts);
  }

  /** The program sees the end of its input, after everything that was written. */
  closeInput(): Promise<void> {
    return this.#give(new Uint8Array(), true);
  }

  #give(bytes: Uint8Array, close: boolean): Promise<void> {
    return new Promise((done, failed) => {
      this.#input.push({ bytes, close, done, failed });
      if (!this.#sending) void this.#sendAll();
    });
  }

  async #sendAll(): Promise<void> {
    this.#sending = true;
    while (this.#input.length > 0) {
      let count = 0;
      for (let size = 0; count < this.#input.length; count++) {
        size += this.#input[count]!.bytes.length;
        if (count > 0 && (size > MOST_INPUT || this.#input[count - 1]!.close)) break;
      }
      const now = this.#input.splice(0, count);
      try {
        await this.#sendInput(joined(now.map((x) => x.bytes)), now.at(-1)!.close);
        for (const x of now) x.done();
      } catch (err) {
        // What waits behind it isn't sent either: a piece would be missing before it.
        for (const x of [...now, ...this.#input.splice(0)]) x.failed(err);
      }
    }
    this.#sending = false;
  }

  async #sendInput(bytes: Uint8Array, close: boolean): Promise<void> {
    const data = bytes.length > 0 ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("base64") : undefined;
    for (const end = Date.now() + 30_000; ; ) {
      try {
        return await this.#http.json("POST", this.#path + "/input", { json: { data, encoding: data && "base64", close: close || undefined }, timeoutMs: 60_000 });
      } catch (err) {
        // The program hasn't read its earlier input yet. Nothing of this call was taken.
        if (!(err instanceof KookaBoxError && err.code === "input_full") || Date.now() >= end) throw err;
        await wait(1000);
      }
    }
  }

  /**
   * Asks the program, and everything it started, to end. `TERM` forces it after 10 seconds, so `status` can still be `running` here:
   * use `wait()`. `INT` is like Ctrl+C, and many programs ignore it. `KILL` ends it at once.
   */
  async stop(how?: "TERM" | "INT" | "KILL", options?: CallOptions): Promise<this> {
    return Object.assign(this, await this.#http.json<ProgramData>("POST", this.#path + "/stop", { json: { signal: how }, timeoutMs: 90_000, ...options }));
  }

  /** Waits until the program has ended, however long that takes. With `timeoutSeconds` it throws `timeout` after that, and the program goes on. */
  async wait({ timeoutSeconds = Infinity, signal }: { timeoutSeconds?: number } & CallOptions = {}): Promise<this> {
    const end = Date.now() + timeoutSeconds * 1000;
    for (let ms = 250; ; ms = Math.min(ms * 1.5, 5000)) {
      await this.refresh({ signal });
      if (this.status === "ended") return this;
      const left = end - Date.now();
      if (left <= 0) throw new KookaBoxError("timeout", "The program didn't end within " + timeoutSeconds + " seconds. It still runs.");
      await wait(Math.min(ms, left), signal);
    }
  }
}

const isLost = (err: unknown) => err instanceof KookaBoxError && (err.code === "connection_failed" || err.code === "timeout" || err.status === 502 || err.status === 503);
