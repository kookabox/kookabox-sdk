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
    const res = await this.send(method, path, call);
    let answer: { error?: { code?: unknown; message?: unknown } | null } | null;
    try {
      answer = (await res.json()) as typeof answer;
    } catch (err) {
      throw brokeOff(err, call, res, "The answer from KookaBox couldn't be read.");
    }
    // The answer to a long command starts before the command is done, so a late error comes with status 200.
    const error = answer?.error;
    if (typeof error?.code === "string" && typeof error.message === "string") throw new KookaBoxError(error.code, error.message, res.status);
    return camel(answer) as T;
  }

  async bytes(path: string, call: Call = {}): Promise<Uint8Array> {
    const res = await this.send("GET", path, call);
    try {
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      throw brokeOff(err, call, res, "The connection to KookaBox was lost during the download.");
    }
  }

  /** Only reading is repeated after a failure. Another call may have worked, and would then happen twice. */
  async send(method: string, path: string, { query, json, bytes, signal, timeoutMs }: Call): Promise<Response> {
    const url = new URL(this.#base + path);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
    const headers: Record<string, string> = { authorization: "Bearer " + this.#key, "user-agent": "kookabox-ts/" + VERSION };
    if (json !== undefined) headers["content-type"] = "application/json";
    if (bytes !== undefined) headers["content-type"] = "application/octet-stream";
    const body = json !== undefined ? JSON.stringify(json) : bytes;

    for (let tries = 1; ; tries++) {
      const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
      const signals = [signal, timeout].filter((s) => s !== undefined);
      let res: Response;
      try {
        // No redirects: the key goes to our address only.
        res = await this.#fetch(url, { method, headers, body: body as RequestInit["body"], redirect: "error", signal: signals.length > 0 ? AbortSignal.any(signals) : null });
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (timeout?.aborted) throw new KookaBoxError("timeout", "KookaBox didn't answer in time.", undefined, { cause: err });
        if (method === "GET" && tries < TRIES) {
          await wait(500 * tries, signal);
          continue;
        }
        throw new KookaBoxError("connection_failed", "KookaBox couldn't be reached.", undefined, { cause: err });
      }
      if (res.ok) return res;

      const error = await errorOf(res);
      // After a 429 the call never ran, so any call may be repeated.
      const again = res.status === 429 || (method === "GET" && (res.status === 502 || res.status === 503));
      const seconds = Number(res.headers.get("retry-after") ?? NaN);
      const ms = seconds >= 0 ? seconds * 1000 : 500 * tries;
      if (!again || tries >= TRIES || ms > LONGEST_WAIT_MS) throw error;
      await wait(ms, signal);
    }
  }
}

/** Why an answer that had started didn't end: the caller stopped it, it took too long, or the connection was lost. */
function brokeOff(err: unknown, { signal }: Call, res: Response, message: string): unknown {
  if (signal?.aborted) return signal.reason;
  if ((err as Error)?.name === "TimeoutError") return new KookaBoxError("timeout", "KookaBox didn't answer in time.", undefined, { cause: err });
  return new KookaBoxError("connection_failed", message, res.status, { cause: err });
}

async function errorOf(res: Response): Promise<KookaBoxError> {
  const text = await res.text().catch(() => "");
  try {
    const { error } = JSON.parse(text) as { error: { code: string; message: string } };
    if (typeof error.code === "string" && typeof error.message === "string") return new KookaBoxError(error.code, error.message, res.status);
  } catch {
    // Not from our API, but from something in between.
  }
  return new KookaBoxError("http_" + res.status, "KookaBox answered with status " + res.status + ".", res.status);
}
