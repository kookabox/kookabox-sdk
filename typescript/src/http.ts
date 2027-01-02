import { KookaBoxError } from "./errors.js";
import { VERSION } from "./version.js";

export type CallOptions = {
  /** Stops the call. A command from `run()` is then stopped too. */
  signal?: AbortSignal;
};
type Call = CallOptions & { query?: Record<string, string | undefined>; json?: unknown; bytes?: Uint8Array | ArrayBuffer | Blob | string; timeoutMs?: number; /** Sent as Idempotency-Key: the API then does it only once, so it may be repeated. */ once?: string };

const TRIES = 3;
/** Longer than this isn't waited for: the caller gets the error. */
const LONGEST_WAIT_MS = 30_000;
/** How long to ask again while the API still works on the first request. */
const STILL_BUSY_MS = 180_000;

/** A live answer sends something at least every 20 seconds. After this long without anything, the connection is lost. */
const QUIET_MS = 60_000;

export const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => (clearTimeout(timer), reject(signal!.reason));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** snake_case to camelCase, all the way down. What the customer named stays as it is. */
export function camel(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camel);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === "object") continue;
    out[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = key === "metadata" ? inner : camel(inner);
  }
  return out;
}

/** One line of live output, as the API sends it. */
export type Line = { type: string; data?: string; cursor?: string; bytes?: number; exit_code?: number | null; ended_by?: string | null };

export const decoder = () => new TextDecoder("utf-8", { ignoreBOM: true });
export const bytesOf = (base64 = "") => new Uint8Array(Buffer.from(base64, "base64"));

export class Http {
  // Private with #, so that logging a client or a box never shows the key.
  readonly #key: string;
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor(key: string, base: string, fetcher: typeof fetch) {
    this.#key = key;
    this.#base = base;
    this.#fetch = fetcher;
  }

  async json<T>(method: string, path: string, call: Call = {}): Promise<T> {
    const { status, body } = await this.send(method, path, call);
    if (status === 204) return undefined as T;
    let answer: { error?: { code?: unknown; message?: unknown } | null } | null;
    try {
      answer = JSON.parse(new TextDecoder().decode(body)) as typeof answer;
    } catch (err) {
      throw new KookaBoxError("connection_failed", "The answer from KookaBox couldn't be read.", status, { cause: err });
    }
    // The answer to a long command starts before the command is done, so a late error comes with status 200.
    const error = answer?.error;
    if (typeof error?.code === "string" && typeof error.message === "string") throw new KookaBoxError(error.code, error.message, status);
    return camel(answer) as T;
  }

  async bytes(path: string, call: Call = {}): Promise<Uint8Array> {
    return (await this.send("GET", path, call)).body;
  }

  /** Only reading, and a call with `once`, is repeated after a failure. Another call may have worked, and would then happen twice. */
  async send(method: string, path: string, { signal, timeoutMs, ...call }: Call): Promise<{ status: number; body: Uint8Array }> {
    const busyUntil = Date.now() + STILL_BUSY_MS;
    for (let tries = 1; ; tries++) {
      const stop = stopper(signal, timeoutMs);
      let res: Response | undefined, body: Uint8Array;
      try {
        res = await this.#request(method, path, call, stop.signal);
        body = await readAll(res, stop.signal);
      } catch (err) {
        if (stop.signal.aborted) throw stop.signal.reason;
        if ((method === "GET" || call.once) && tries < TRIES) {
          await wait(500 * tries, signal);
          continue;
        }
        throw lost(err, res);
      } finally {
        stop.done();
      }
      if (res.ok) return { status: res.status, body };
      if (call.once && res.status === 409 && Date.now() < busyUntil && errorOf(409, body).code === "create_in_progress") {
        await wait(1000 * (Number(res.headers.get("retry-after")) || 1), signal);
        tries--;
        continue;
      }
      await wait(waitAfter(res, body, method, tries), signal);
    }
  }

  /**
   * An answer with one JSON object per line, as they come. It throws when the connection is lost, but an answer can also just stop:
   * only the last line tells that it is complete.
   */
  async *lines(method: string, path: string, { signal, ...call }: Call): AsyncGenerator<Line, void, undefined> {
    for (let tries = 1; ; tries++) {
      const stop = stopper(signal, QUIET_MS);
      let res: Response | undefined, ms: number;
      try {
        res = await this.#request(method, path, call, stop.signal);
        if (res.ok) return yield* readLines(res, stop);
        ms = waitAfter(res, await readAll(res, stop.signal), method, tries);
      } catch (err) {
        if (stop.signal.aborted) throw stop.signal.reason;
        throw err instanceof KookaBoxError ? err : lost(err, res);
      } finally {
        stop.done();
      }
      await wait(ms, signal);
    }
  }

  #request(method: string, path: string, { query, json, bytes, once }: Call, signal: AbortSignal): Promise<Response> {
    const url = new URL(this.#base + path);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
    const headers: Record<string, string> = { authorization: "Bearer " + this.#key, "user-agent": "kookabox-ts/" + VERSION };
    if (once !== undefined) headers["idempotency-key"] = once;
    if (json !== undefined) headers["content-type"] = "application/json";
    if (bytes !== undefined) headers["content-type"] = "application/octet-stream";
    const body = (json !== undefined ? JSON.stringify(json) : bytes) as RequestInit["body"];
    // No redirects: the key goes to our address only.
    return this.#fetch(url, { method, headers, body, redirect: "error", signal });
  }
}

const lost = (err: unknown, res?: Response) =>
  new KookaBoxError("connection_failed", res ? "The connection to KookaBox was lost during the answer." : "KookaBox couldn't be reached.", res?.status, { cause: err });

/** How long to wait after an answer that is an error, before the next try. Throws the error when there is none. */
function waitAfter(res: Response, body: Uint8Array, method: string, tries: number): number {
  // After a 429 the call never ran, so any call may be repeated.
  const again = res.status === 429 || (method === "GET" && (res.status === 502 || res.status === 503));
  const seconds = Number(res.headers.get("retry-after") ?? NaN);
  const ms = seconds >= 0 ? seconds * 1000 : 500 * tries;
  if (!again || tries >= TRIES || ms > LONGEST_WAIT_MS) throw errorOf(res.status, body);
  return ms;
}

/**
 * One signal for "the caller stopped it" and "it took too long". Not AbortSignal.any() with AbortSignal.timeout(): in Node 22
 * a memory clean-up can lose those, and the call would then wait forever.
 */
function stopper(signal: AbortSignal | undefined, timeoutMs: number | undefined) {
  const both = new AbortController();
  const asked = () => both.abort(signal!.reason);
  if (signal?.aborted) asked();
  else signal?.addEventListener("abort", asked, { once: true });
  const late = () => both.abort(new KookaBoxError("timeout", "KookaBox didn't answer in time."));
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts from now on. */
  const start = () => (clearTimeout(timer), (timer = timeoutMs === undefined ? undefined : setTimeout(late, timeoutMs)));
  start();
  return {
    signal: both.signal,
    start,
    pause: () => clearTimeout(timer),
    done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", asked);
    },
  };
}

/** The whole answer. Stops by itself: once an answer has started, Node 22 may no longer pass the signal on to it. */
async function readAll(res: Response, signal: AbortSignal): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const cancel = () => void reader.cancel(signal.reason).catch(() => {});
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  const parts: Uint8Array[] = [];
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(next.value);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  if (signal.aborted) throw signal.reason;
  return joined(parts);
}

/** The same line by line. The time that the caller takes for a line doesn't count. */
async function* readLines(res: Response, { signal, start, pause }: ReturnType<typeof stopper>): AsyncGenerator<Line, void, undefined> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const cancel = () => void reader.cancel(signal.reason).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  const text = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      start();
      const { done, value } = await reader.read();
      pause();
      if (signal.aborted) throw signal.reason;
      if (done) return;
      const lines = (rest + text.decode(value, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) yield JSON.parse(line) as Line;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel(); // The caller may have stopped early. The API then sees that we hung up.
  }
}

export function joined(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

function errorOf(status: number, body: Uint8Array): KookaBoxError {
  try {
    const { error } = JSON.parse(new TextDecoder().decode(body)) as { error: { code: string; message: string } };
    if (typeof error.code === "string" && typeof error.message === "string") return new KookaBoxError(error.code, error.message, status);
  } catch {
    // Not from our API, but from something in between.
  }
  return new KookaBoxError("http_" + status, "KookaBox answered with status " + status + ".", status);
}
