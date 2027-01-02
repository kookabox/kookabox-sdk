// The API's shapes in camelCase. A test compares them with openapi.json, so a change in the API can't be missed here.

export type BoxStatus = "running" | "paused" | "sleeping" | "stopped" | "blocked" | "unreachable";

/** `open`: every website. `list`: only those in `allow`. `none`: no website. */
export type NetworkMode = "open" | "list" | "none";

export interface BoxNetwork {
  mode: NetworkMode;
  /** Empty, unless the mode is `list`. */
  allow: string[];
}

/** Where a box can connect, and what it was refused. */
export interface NetworkDetails extends BoxNetwork {
  /** The last 20 websites that the box asked for and couldn't reach, the newest first. */
  refused: { name: string; at: number }[];
}

export interface NetworkOptions {
  mode: NetworkMode;
  /** For `list`, up to 100: `api.example.com`, `*.example.com` for every name under it, or `packages` for the sites of npm, pip and apt. */
  allow?: string[];
}

/** Someone in your team. */
export interface Creator {
  id: string;
  name: string | null;
  /** Whether it was you: whoever made this API key. */
  self: boolean;
  /** Whether they have left the team since. */
  left: boolean;
}

export type Isolation = "gvisor" | "microvm";

export interface BoxData {
  id: string;
  /** `stopped` ends programs and keeps the files. `paused` and `sleeping` usually keep the programs too: see `programsSaved`. */
  status: BoxStatus;
  name: string | null;
  metadata: Record<string, string>;
  resources: { cpu: number; memoryMb: number; diskMb: number | null };
  image: string;
  imageVersion: string | null;
  /** The kind of box: `gvisor` is a Light box, `microvm` a Full Linux box with a kernel of its own. */
  isolation: Isolation;
  /** The snapshot it was made from. */
  snapshotId: string | null;
  packages: { npm: string[]; pip: string[]; status: "installing" | "installed" | "failed"; error: string | null } | null;
  /** The GitHub repo from `create()`. The box works while it is still `downloading`. */
  repo: { name: string; branch: string | null; status: "downloading" | "ready" | "failed"; error: string | null } | null;
  /** In Unix seconds, like every time here. */
  createdAt: number;
  timeoutSeconds: number | null;
  onTimeout: "stop" | "delete" | null;
  expiresAt: number | null;
  /** It is deleted this long after a stop. `null`: a stopped box stays. */
  deleteAfterStoppedSeconds: number | null;
  /** When it will be deleted, unless it is started before. `null` while it isn't stopped. */
  deletesAt: number | null;
  sleepAfterSeconds: number | null;
  sleptAt: number | null;
  wakeOnVisit: boolean;
  /**
   * `true` while the box is paused or asleep and its programs are saved. They go on where they were, and until then only disk costs.
   * `false` on a paused box: its server had no room for them, so it costs like a running one. On a sleeping box: they have ended.
   */
  programsSaved: boolean;
  startCommand: {
    command: string;
    status: "waiting" | "running" | "finished" | "failed" | null;
    exitCode: number | null;
    error: string | null;
  } | null;
  /**
   * Why we stopped the box, until it starts again. `memory`: the box used all its memory, or its server
   * ran out of memory while the box used more than its reserved part.
   * `balance`: your balance is used up. `spend_limit`: the box has cost as much as it may. `null` otherwise.
   */
  stoppedFor: "memory" | "balance" | "spend_limit" | null;
  /** In Australian dollars, like every amount here. `null` while boxes are free. */
  pricePerHour: number | null;
  costSoFar: number | null;
  spendLimit: number | null;
  previewUrlTemplate: string;
  /** Whether only people with the full link can open the box's preview links. */
  privatePreviews: boolean;
  /** The secret in a private link. Treat it like a password. `null` when anyone with a link can open it. */
  previewKey: string | null;
  /** Which websites the box can reach. `null` while we can't reach its server. */
  network: BoxNetwork | null;
  /** Who made the box. Only in a team, and only for its admins. */
  createdBy?: Creator;
  /** Present when part of a request couldn't be applied. */
  warnings?: string[];
}

export interface CreateBoxOptions {
  /** A name for you to recognise the box by. */
  name?: string;
  /** Your own labels. */
  metadata?: Record<string, string>;
  /** What the box starts from, such as `browser`. Default: `base`. */
  image?: string;
  /**
   * The kind of box, which can't change later. `gvisor`, the default, is a Light box and starts fastest. `microvm` is a Full Linux box with a
   * kernel of its own, where `sudo`, `apt` and Docker work. Leave it out with `snapshot`: its boxes are of the kind it was saved from.
   */
  isolation?: Isolation;
  /**
   * The id of a snapshot to start from, instead of an image. The box also gets the start command, sleep setting and limit on connections that were
   * saved, unless you give others: `startCommand: ""` and `sleepAfterSeconds: 0` are for none. Secrets aren't in it: give them again.
   */
  snapshot?: string;
  /** Installed in the background once the box runs: see `box.waitForPackages()`. */
  packages?: { npm?: string[]; pip?: string[] };
  /**
   * A public GitHub repo to download into `/workspace`, as `{ name: "owner/name" }`, in the background: see `box.waitForRepo()`.
   * `branch` is a branch or tag. Not with `snapshot`.
   */
  repo?: { name: string; branch?: string };
  /** vCPUs. */
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  /** End the box after this long, whatever it is doing. */
  timeoutSeconds?: number;
  /** What happens then. `stop` keeps the files. Default: `stop`. */
  onTimeout?: "stop" | "delete";
  /** Delete the box and its files for good once it has been stopped for this long, from 3600. Starting it cancels that. Without it, a stopped box stays. */
  deleteAfterStoppedSeconds?: number;
  /**
   * Put the box to sleep after this long without use, from 60, or from 300 with `wakeOnVisit`. Its files are kept, and
   * usually its programs. A program that only waits doesn't count as use. `0` is never. Without it, most new boxes sleep after 900, but not on a monthly plan.
   */
  sleepAfterSeconds?: number;
  /** Runs each time the box starts, such as `npm start`. */
  startCommand?: string;
  /** Let visitors of a preview link wake the box with a Start button. Needs `sleepAfterSeconds` and `startCommand`. */
  wakeOnVisit?: boolean;
  /** Make the preview links private from the start: only people with the full link from `box.previewUrl()` can open them. */
  privatePreviews?: boolean;
  /** Limit which websites the box can reach, from the start. With `packages`, add `packages` to the list. */
  network?: NetworkOptions;
  /** Environment variables for the programs in the box, such as API keys. We store them encrypted. */
  secrets?: Record<string, string>;
  /**
   * Protects some of the `secrets`: the sites each may go to, such as `{ OPENAI_API_KEY: ["api.openai.com"] }`. Programs in the box get a stand-in, and the
   * real value is put in on the way to those sites.
   */
  protectedSites?: Record<string, string[]>;
  /** The most this box may cost in its whole life, in Australian dollars. */
  spendLimit?: number;
}

export interface SnapshotData {
  id: string;
  name: string | null;
  /** A box can start from it once it is `ready`. */
  status: "saving" | "ready" | "failed";
  /** Why it failed. */
  error: string | null;
  /** Everything in it that isn't in our image. It counts towards your account's disk. */
  sizeMb: number;
  /** The box it was made from. That box may be gone by now. */
  boxId: string;
  image: string;
  imageVersion: string | null;
  /** New boxes from it are of this kind. */
  isolation: Isolation;
  startCommand: string | null;
  sleepAfterSeconds: number | null;
  wakeOnVisit: boolean;
  network: BoxNetwork;
  /** The packages from `create()` that are installed in it. */
  packages: { npm: string[]; pip: string[] };
  /** The secrets that the box had. Only their names: a new box needs the values again. */
  secretNames: string[];
  createdAt: number;
  /** Who made the snapshot. Only in a team, and only for its admins. */
  createdBy?: Creator;
}

export interface RunOptions {
  /** The folder to run in. Default: `/workspace`. */
  cwd?: string;
  /** Stop the command after this long, up to 900. Default: 60. */
  timeoutSeconds?: number;
  /** Default: `sandbox`. */
  user?: "sandbox" | "root";
  /** Environment variables for this command only. They win over the box's secrets of the same name. We don't keep them. */
  env?: Record<string, string>;
}

/** Called with the output while the command runs. The command waits when your function is slow, also when it returns a promise. */
export interface LiveOptions {
  onStdout?: (text: string) => void | Promise<void>;
  onStderr?: (text: string) => void | Promise<void>;
}

export interface CommandResult {
  /** `0` usually means that it worked. */
  exitCode: number;
  stdout: string;
  stderr: string;
  /** It ran past `timeoutSeconds` and was stopped. */
  timedOut: boolean;
  /** There was more output than fits in one answer, and the rest was dropped. */
  truncated?: boolean;
}

export interface StartProgramOptions {
  /** The folder to run in. Default: `/workspace`. */
  cwd?: string;
  /** Default: `sandbox`. */
  user?: "sandbox" | "root";
  /** Environment variables for this program only. They win over the box's secrets of the same name. We don't keep them. */
  env?: Record<string, string>;
  /** Let it take input later, with `write()`. Without it, the program sees the end of its input at once. */
  stdin?: boolean;
  /** End the program after this long, up to 24 hours. No limit unless you set one. */
  timeoutSeconds?: number;
}

export interface ProgramData {
  id: string;
  /** We keep it and show it, so never put keys in it. */
  command: string;
  cwd: string;
  user: "sandbox" | "root";
  stdin: boolean;
  timeoutSeconds: number | null;
  /** Its process number in the box. */
  pid: number | null;
  status: "running" | "ended";
  /** `null` while it runs, and when its box ended it. */
  exitCode: number | null;
  /** `box`: the box stopped or went down. */
  endedBy: "itself" | "stop" | "time_limit" | "box" | null;
  startedAt: number;
  endedAt: number | null;
}

/** A piece of a program's output. */
export interface ProgramOutput {
  stream: "stdout" | "stderr";
  text: string;
  /** The same, exactly as the program wrote it. */
  bytes: Uint8Array;
  /** Where the next piece begins, for `output({ cursor })`. */
  cursor: string;
  /** So many bytes before this piece are gone, because the program wrote faster than you read, or long ago. Usually 0. */
  skipped: number;
}

export interface UploadedFile {
  path: string;
  size: number;
  /** Only for a tar archive: how many entries were unpacked. */
  entries?: number;
}

export interface SecretInfo {
  name: string;
  updatedAt: number;
  /** The sites a protected secret may go to. Empty: a normal secret, which programs in the box can read. */
  protectedSites: string[];
}

export interface Image {
  name: string;
  title: string;
  description: string;
  publisher: string;
  version: string;
  sizeMb: number;
  tools: { name: string; version: string }[];
  versions: { version: string; status: "available" | "retired" | "blocked"; notes: string }[];
}

export interface Balance {
  currency: "aud";
  /** `trial`, `plan` and `paid` together, used in that order. All `null` while boxes are free. */
  total: number | null;
  trial: number | null;
  /** What is left of this month's credit from a monthly plan. */
  plan: number | null;
  paid: number | null;
}

/** How something was done. `agent`: through the MCP server. `visitor`: someone who opened a preview link. `kookabox`: by us. */
export type AuditBy = "dashboard" | "api_key" | "agent" | "visitor" | "kookabox";

export interface AuditLogOptions {
  /** Only about this box. It can be deleted already. */
  boxId?: string;
  /** Only actions that begin with this word, such as `box`, `command`, `file`, `secret` or `api_key`. */
  about?: string;
  by?: AuditBy;
  /** Only what this person did, with their API keys too. */
  personId?: string;
  apiKeyId?: string;
  /** Not before this time: a `Date`, or Unix seconds. */
  since?: Date | number;
  /** Before this time. */
  until?: Date | number;
  /** The most entries to get. Default: 50. */
  limit?: number;
  /** The id of the last entry you have, to get older ones. */
  startingAfter?: string;
}

/** One thing that someone did. */
export interface AuditEntry {
  id: string;
  createdAt: number;
  /** What was done, such as `box.deleted`, `command.run` or `secret.set`. New ones are added over time. */
  action: string;
  by: {
    type: AuditBy;
    /** For an API key, the person who made it. */
    person: Creator | null;
    apiKey: { id: string; name: string | null } | null;
    /** The AI app, by the name it gives itself. Anyone can choose that name. */
    app: string | null;
  };
  /** With the name it had at that time. */
  box: { id: string; name: string | null } | null;
  /** More about it, depending on the action. A changed setting has `from` and `to`. */
  details: Record<string, unknown>;
  /** The command, if your account records commands: at most 2,000 characters, without the secrets we found in it. */
  command: string | null;
  /** The path of a written file, if your account records commands. */
  path: string | null;
  /** `started`: a command that still runs, or whose end we didn't see. */
  status: "started" | "done" | "failed";
  exitCode: number | null;
  /** Why a command failed without a result, such as `timed_out`. */
  error: string | null;
  /** How long a command took. */
  seconds: number | null;
  requestId: string | null;
}
