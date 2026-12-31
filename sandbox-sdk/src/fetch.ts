/** Longest wait for one refused call. KookaBox counts calls by the minute. */
const LONGEST_WAIT_MS = 61_000;
const TRIES = 4;

function pause(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => (clearTimeout(timer), reject(signal!.reason));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Waits when KookaBox says "too many requests", instead of failing: a refused call never ran, and Sandbox SDK makes many small calls.
 * The caller's signal, and so the time limit of a command, also ends the wait.
 */
export const patientFetch: typeof fetch = async (input, init) => {
  for (let tries = 1; ; tries++) {
    const res = await fetch(input, init);
    const seconds = Number(res.headers.get("retry-after") ?? NaN);
    if (res.status !== 429 || tries >= TRIES || !(seconds >= 0) || seconds * 1000 > LONGEST_WAIT_MS) return res;
    await res.body?.cancel().catch(() => {});
    await pause(seconds * 1000, init?.signal);
  }
};
