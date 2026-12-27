import { KookaBoxError } from "./errors.js";
import { wait, type CallOptions, type Http } from "./http.js";
import type { SnapshotData } from "./types.js";

const at = (id: string) => "/v1/snapshots/" + encodeURIComponent(id);

/** Make one with `box.saveSnapshot()`. */
export class Snapshots {
  readonly #http: Http;

  constructor(http: Http) {
    this.#http = http;
  }

  async list(options?: CallOptions): Promise<Snapshot[]> {
    const { data } = await this.#http.json<{ data: SnapshotData[] }>("GET", "/v1/snapshots", { timeoutMs: 60_000, ...options });
    return data.map((snapshot) => new Snapshot(this.#http, snapshot));
  }

  async get(id: string, options?: CallOptions): Promise<Snapshot> {
    return new Snapshot(this.#http, await this.#http.json<SnapshotData>("GET", at(id), { timeoutMs: 60_000, ...options }));
  }
}

/** The snapshot's details as they were at the last call: `snapshot.status`, `snapshot.sizeMb` and so on. `refresh()` reads them again. */
export interface Snapshot extends SnapshotData {}

export class Snapshot {
  readonly #http: Http;

  /** Use `box.saveSnapshot()` or `kooka.snapshots` to get one. */
  constructor(http: Http, data: SnapshotData) {
    this.#http = http;
    Object.assign(this, data);
  }

  async refresh(options?: CallOptions): Promise<this> {
    return Object.assign(this, await this.#http.json<SnapshotData>("GET", at(this.id), { timeoutMs: 60_000, ...options }));
  }

  /** Waits until a box can start from it. Throws `snapshot_failed` when it couldn't be saved. */
  async wait({ timeoutSeconds = 900, signal }: { timeoutSeconds?: number } & CallOptions = {}): Promise<this> {
    const end = Date.now() + timeoutSeconds * 1000;
    while (this.status === "saving") {
      const left = end - Date.now();
      if (left <= 0) throw new KookaBoxError("timeout", "The snapshot wasn't ready within " + timeoutSeconds + " seconds. It is still being saved.");
      await wait(Math.min(1000, left), signal);
      await this.refresh({ signal });
    }
    if (this.status === "failed") throw new KookaBoxError("snapshot_failed", this.error ?? "The snapshot couldn't be saved.");
    return this;
  }

  /** Deletes it for good. This doesn't work while there are boxes that were made from it: delete those first. */
  async delete(options?: CallOptions): Promise<void> {
    await this.#http.json("DELETE", at(this.id), { timeoutMs: 120_000, ...options });
  }
}
