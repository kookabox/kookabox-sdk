import type { CallOptions, Http } from "./http.js";
import type { AuditEntry, AuditLogOptions } from "./types.js";

/** The most that one request can ask for. */
const PAGE = 100;
const seconds = (at: Date | number | undefined, round: (n: number) => number) => (at === undefined ? undefined : String(round(at instanceof Date ? at.getTime() / 1000 : at)));

/** Who did what in your account, and when. */
export class AuditLog {
  readonly #http: Http;

  constructor(http: Http) {
    this.#http = http;
  }

  /** The newest entries first. With a `limit` over 100 it asks several times. */
  async list({ limit = 50, startingAfter, ...o }: AuditLogOptions = {}, options?: CallOptions): Promise<AuditEntry[]> {
    const all: AuditEntry[] = [];
    for (let after = startingAfter; ; after = all.at(-1)!.id) {
      const left = limit - all.length;
      const query = { box_id: o.boxId, about: o.about, by: o.by, person_id: o.personId, api_key_id: o.apiKeyId, from: seconds(o.since, Math.floor), to: seconds(o.until, Math.ceil), starting_after: after, limit: String(Math.min(PAGE, left)) };
      const { data, hasMore } = await this.#http.json<{ data: AuditEntry[]; hasMore: boolean }>("GET", "/v1/audit-log", { query, timeoutMs: 60_000, ...options });
      all.push(...data);
      if (!hasMore || data.length === 0 || all.length >= limit) return all;
    }
  }
}
