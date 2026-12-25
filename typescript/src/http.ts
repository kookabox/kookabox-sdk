import { KookaBoxError } from "./errors.js";
import { VERSION } from "./version.js";

export type CallOptions = {
  /** Stops the call. A command from `run()` is then stopped too. */
  signal?: AbortSignal;
};
type Call = CallOptions & { query?: Record<string, string | undefined>; json?: unknown; bytes?: Uint8Array | ArrayBuffer | Blob | string; timeoutMs?: number };

const TRIES = 3;
/** Longer than this isn't waited for: the caller gets the error. */
const LONGEST_WAIT_MS = 30_000;

const wait = (ms: number, signal?: AbortSignal) =>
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

  /** Only reading is repeated after a failure. Another call may have worked, and would then happen twice. */
  async send(method: string, path: string, { query, json, bytes, signal, timeoutMs }: Call): Promise<{ status: number; body: Uint8Array }> {
    const url = new URL(this.#base + path);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
    const headers: Record<string, string> = { authorization: "Bearer " + this.#key, "user-agent": "kookabox-ts/" + VERSION };
    if (json !== undefined) headers["content-type"] = "application/json";
    if (bytes !== undefined) headers["content-type"] = "application/octet-stream";
    const sent = json !== undefined ? JSON.stringify(json) : bytes;

    for (let tries = 1; ; tries++) {
      const stop = stopper(signal, timeoutMs);
      let res: Response | undefined, body: Uint8Array;
      try {
        // No redirects: the key goes to our address only.
        res = await this.#fetch(url, { method, headers, body: sent as RequestInit["body"], redirect: "error", signal: stop.signal });
        body = await readAll(res, stop.signal);
      } catch (err) {
        if (stop.signal.aborted) throw stop.signal.reason;
        if (method === "GET" && tries < TRIES) {
          await wait(500 * tries, signal);
          continue;
        }
        throw new KookaBoxError("connection_failed", res ? "The connection to KookaBox was lost during the answer." : "KookaBox couldn't be reached.", res?.status, { cause: err });
      } finally {
        stop.done();
      }
      if (res.ok) return { status: res.status, body };

      const error = errorOf(res.status, body);
      // After a 429 the call never ran, so any call may be repeated.
      const again = res.status === 429 || (method === "GET" && (res.status === 502 || res.status === 503));
      const seconds = Number(res.headers.get("retry-after") ?? NaN);
      const ms = seconds >= 0 ? seconds * 1000 : 500 * tries;
      if (!again || tries >= TRIES || ms > LONGEST_WAIT_MS) throw error;
      await wait(ms, signal);
    }
  }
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
  const timer = timeoutMs === undefined ? undefined : setTimeout(late, timeoutMs);
  return {
    signal: both.signal,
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
  let size = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      parts.push(next.value);
      size += next.value.length;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  if (signal.aborted) throw signal.reason;
  const whole = new Uint8Array(size);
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
