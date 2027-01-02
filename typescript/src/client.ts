import { AuditLog } from "./audit-log.js";
import { Box } from "./box.js";
import { KookaBoxError } from "./errors.js";
import { Http, type CallOptions } from "./http.js";
import { Snapshots } from "./snapshots.js";
import type { Balance, BoxData, CreateBoxOptions, Image } from "./types.js";

export interface KookaBoxOptions {
  /** Default: the environment variable `KOOKABOX_API_KEY`. */
  apiKey?: string;
  /** Default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev`. */
  baseUrl?: string;
  /** Your own `fetch`, for a proxy or for tests. */
  fetch?: typeof fetch;
}

const env = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];

export class KookaBox {
  readonly auditLog: AuditLog;
  readonly boxes: Boxes;
  readonly images: Images;
  readonly snapshots: Snapshots;
  readonly #http: Http;

  constructor(options: KookaBoxOptions = {}) {
    if ("document" in globalThis) {
      throw new KookaBoxError("invalid_options", "Don't use the KookaBox SDK in a browser: every visitor could read your API key. Call it from your server.");
    }
    const key = (options.apiKey ?? env("KOOKABOX_API_KEY"))?.trim();
    if (!key) throw new KookaBoxError("invalid_options", "No API key. Set KOOKABOX_API_KEY, or pass { apiKey }. Keys are made at https://app.kookabox.dev/keys.");
    const base = (options.baseUrl ?? env("KOOKABOX_API_URL") ?? "https://api.kookabox.dev").replace(/\/+$/, "");
    if (!URL.canParse(base)) throw new KookaBoxError("invalid_options", "baseUrl isn't a web address.");
    const { protocol, hostname } = new URL(base);
    if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
      throw new KookaBoxError("invalid_options", "baseUrl must start with https://, so nobody can read your API key on the way.");
    }
    this.#http = new Http(key, base, options.fetch ?? ((input, init) => fetch(input, init)));
    this.auditLog = new AuditLog(this.#http);
    this.boxes = new Boxes(this.#http);
    this.images = new Images(this.#http);
    this.snapshots = new Snapshots(this.#http);
  }

  async balance(options?: CallOptions): Promise<Balance> {
    return this.#http.json("GET", "/v1/balance", { timeoutMs: 60_000, ...options });
  }
}

export class Boxes {
  readonly #http: Http;

  constructor(http: Http) {
    this.#http = http;
  }

  /**
   * Makes a box and starts it. When the answer gets lost, it asks again by itself, and never makes a second box.
   * `idempotencyKey`: a text of your own, for when your whole program may start again. The same text with the same options gives back the
   * first box for 24 hours. Use a new one for each box.
   */
  async create(options: CreateBoxOptions = {}, { idempotencyKey, ...call }: { idempotencyKey?: string } & CallOptions = {}): Promise<Box> {
    const { cpu, memoryMb, diskMb, ...o } = options;
    const sized = cpu !== undefined || memoryMb !== undefined || diskMb !== undefined;
    const json = {
      name: o.name,
      metadata: o.metadata,
      image: o.image,
      isolation: o.isolation,
      snapshot: o.snapshot,
      packages: o.packages,
      repo: o.repo,
      resources: sized ? { cpu, memory_mb: memoryMb, disk_mb: diskMb } : undefined,
      timeout_seconds: o.timeoutSeconds,
      on_timeout: o.onTimeout,
      delete_after_stopped_seconds: o.deleteAfterStoppedSeconds,
      sleep_after_seconds: o.sleepAfterSeconds,
      start_command: o.startCommand,
      wake_on_visit: o.wakeOnVisit,
      private_previews: o.privatePreviews,
      network: o.network,
      secrets: o.secrets,
      protected_sites: o.protectedSites,
      spend_limit: o.spendLimit,
    };
    return new Box(this.#http, await this.#http.json<BoxData>("POST", "/v1/boxes", { json, timeoutMs: 180_000, once: idempotencyKey ?? crypto.randomUUID(), ...call }));
  }

  async get(id: string, options?: CallOptions): Promise<Box> {
    return new Box(this.#http, await this.#http.json<BoxData>("GET", "/v1/boxes/" + encodeURIComponent(id), { timeoutMs: 60_000, ...options }));
  }

  async list(options?: CallOptions): Promise<Box[]> {
    const { data } = await this.#http.json<{ data: BoxData[] }>("GET", "/v1/boxes", { timeoutMs: 60_000, ...options });
    return data.map((box) => new Box(this.#http, box));
  }
}

export class Images {
  readonly #http: Http;

  constructor(http: Http) {
    this.#http = http;
  }

  async list(options?: CallOptions): Promise<Image[]> {
    return (await this.#http.json<{ data: Image[] }>("GET", "/v1/images", { timeoutMs: 60_000, ...options })).data;
  }

  async get(name: string, options?: CallOptions): Promise<Image> {
    return this.#http.json("GET", "/v1/images/" + encodeURIComponent(name), { timeoutMs: 60_000, ...options });
  }
}
