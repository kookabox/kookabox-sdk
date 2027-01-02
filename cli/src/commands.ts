import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { parse, posix, resolve, sep } from "node:path";
import { KookaBoxError, type AuditEntry, type Box, type CommandResult, type CreateBoxOptions, type KookaBox, type NetworkOptions, type Program, type Snapshot } from "kookabox";
import { type Account, accountOf, connect, forgetKey, keyFile, keysHere, keysPage, accountName, saveKey, theCurrentKey, theKey } from "./account.js";
import { commandLine, type Options, type Values } from "./args.js";
import { downloadFile, downloadFolder, filesIn, isFolderName, kindHere, kindInBox, nameOf, placeOf, uploadFile, uploadFolder, type Copied } from "./copy.js";
import { shell } from "./shell.js";
import { DOMAIN, proxy, setUp, ssh } from "./ssh.js";
import { ago, confirm, count, json, openBrowser, out, Problem, readSecret, say, size, table, UsageError, write } from "./ui.js";

export type Call = Values & { words: string[]; command: string[]; /** Aborted by Ctrl+C. */ signal: AbortSignal };
export type Command = {
  /** What comes after the name, as in the help. */
  use: string;
  does: string;
  help?: string;
  options?: Options;
  /** How many words it takes: at least, and at most. */
  words: [number, number];
  /** Then comes a command for the box. "optional": or nothing, and it may start with an option. */
  command?: true | "optional";
  /** Not for people. */
  hidden?: true;
  /** Answers with the exit code, when that isn't 0. */
  run: (call: Call) => Promise<number | void>;
};

const NEW_BOX: Options = {
  image: "text", snapshot: "text", cpu: "number", memory: "number", disk: "number", npm: "list", pip: "list", secret: "list", protect: "each", allow: "list", "no-internet": "flag", "full-linux": "flag",
};
const NEW_BOX_HELP = `  --image <name>         what it starts from, such as browser. Default: base
  --snapshot <id>        or start from a snapshot: its id or name
  --full-linux           a box with a Linux kernel of its own, where sudo, apt and Docker work
  --cpu <number>         how many vCPUs
  --memory <MB>          memory
  --disk <MB>            disk
  --npm <a,b>            packages to install from npm
  --pip <a,b>            packages to install from PyPI
  --secret <NAME>        give the box this environment variable of yours, as a secret
  --protect <NAME=site>  programs in the box can use that secret, but not read it. It goes only
                         to these sites: --protect OPENAI_API_KEY=api.openai.com
  --allow <a.com,b.com>  it can reach only these websites. "packages" is npm, pip and apt
  --no-internet          it can reach no website`;

/** By id, or else by name. */
export async function find<T extends { id: string; name: string | null }>(all: T[], word: string, what: string): Promise<T> {
  const byId = all.find((x) => x.id === word);
  if (byId) return byId;
  const same = all.filter((x) => x.name === word);
  if (same.length > 1) throw new Problem(`There are ${same.length} ${what} with the name ${word}. Use an id: ${same.map((x) => x.id).join(", ")}`);
  if (!same[0]) throw new Problem(`There is no ${what === "boxes" ? "box" : "snapshot"} with the name or id ${word}.`);
  return same[0];
}
const theBox = async (word: string): Promise<Box> => find(await connect().boxes.list(), word, "boxes");
const titleOf = (thing: { id: string; name: string | null }): string => (thing.name ? thing.name + " (" + thing.id + ")" : thing.id);

/** For --json. The key of private preview links stays out: such output ends up in logs. `open --print` gives the link. */
function plain({ files: _f, secrets: _s, programs: _p, previewKey: _k, ...data }: Box): object {
  return data;
}

/** At most one of these options. */
function oneOf(given: Set<string>, ...names: string[]): string | undefined {
  const both = names.filter((name) => given.has(name));
  if (both.length > 1) throw new UsageError("Use --" + both[0] + " or --" + both[1] + ", not both.");
  return both[0];
}
const given = ({ flag, text, number, list }: Call): Set<string> => new Set([...flag, ...Object.keys(text), ...Object.keys(number), ...Object.keys(list)]);

/** The secrets that --secret names, with their values from this computer's environment. */
function secretsOf({ list }: Call): Record<string, string> | undefined {
  return list.secret && Object.fromEntries(list.secret.map((name) => {
    const value = process.env[name];
    if (value === undefined) throw new UsageError(name.includes("=") ? "--secret takes only a name: a value here would stay in your terminal's history. Set it as an environment variable first." : "The environment variable " + name + " isn't set.");
    return [name, value];
  }));
}

/** Which of those programs in the box can't read, and the sites each may go to. "off": programs can read it again. */
function protectedOf({ list }: Call): Record<string, string[]> | undefined {
  return list.protect && Object.fromEntries(list.protect.map((text) => {
    const at = text.indexOf("="), name = text.slice(0, at), sites = text.slice(at + 1).split(",").map((s) => s.trim()).filter(Boolean);
    if (at < 1 || !sites.length) throw new UsageError("Say the secret and its sites, such as --protect OPENAI_API_KEY=api.openai.com");
    if (!list.secret?.includes(name)) throw new UsageError("--protect needs the secret's value too: add --secret " + name);
    return [name, sites.join() === "off" ? [] : sites];
  }));
}

function networkOf(call: Call): NetworkOptions | undefined {
  const which = oneOf(given(call), "allow", "no-internet", "internet");
  if (!which) return undefined;
  return which === "allow" ? { mode: "list", allow: call.list.allow } : { mode: which === "internet" ? "open" : "none" };
}

/** The labels of --label, such as team=web. */
function labelsOf({ list }: Call): Record<string, string> | undefined {
  return list.label && Object.fromEntries(list.label.map((label) => {
    const at = label.indexOf("=");
    if (at < 1) throw new UsageError("--label needs a name and a value, such as --label team=web.");
    return [label.slice(0, at), label.slice(at + 1)];
  }));
}

/** What --env gives: NAME=value, or NAME for the value that it has on this computer. */
function envOf({ list }: Call): Record<string, string> | undefined {
  return list.env && Object.fromEntries(list.env.map((pair) => {
    const at = pair.indexOf("="), name = at < 0 ? pair : pair.slice(0, at), value = at < 0 ? process.env[name] : pair.slice(at + 1);
    if (!name) throw new UsageError("--env needs a name, such as --env PORT=3000.");
    if (value === undefined) throw new UsageError("The environment variable " + name + " isn't set.");
    return [name, value];
  }));
}

/** Where and as whom a command runs. The API wants the whole path of the folder. */
const howToRun = (call: Call) => ({ cwd: call.text.cwd && posix.resolve("/workspace", call.text.cwd), env: envOf(call), user: call.flag.has("root") ? ("root" as const) : undefined });

/** For `set`: a number, or "off". */
function numberOrOff(text: Record<string, string>, name: string): number | "off" | undefined {
  const value = text[name];
  if (value === undefined || value === "off") return value;
  if (!/^\d+(\.\d+)?$/.test(value)) throw new UsageError("--" + name + ' needs a number, or "off".');
  return Number(value);
}

/** Changes a box step by step, and says each step: if one fails, it's clear what was done before it. */
async function change(call: Call): Promise<void> {
  const { text, list, flag } = call, all = given(call);
  if (all.size === 0) throw new UsageError("Say what to change, such as --sleep 600. See: kookabox set --help");
  const sleep = numberOrOff(text, "sleep"), spend = numberOrOff(text, "spend-limit"), secrets = secretsOf(call), protectedSites = protectedOf(call), network = networkOf(call);
  const limit = oneOf(all, "time-limit", "delete-after"), seconds = limit ? numberOrOff(text, limit) : undefined;
  const gone = numberOrOff(text, "delete-after-stop");
  const access = oneOf(all, "private", "public"), wake = oneOf(all, "wake", "no-wake");
  if (flag.has("new-link") && access) throw new UsageError("--new-link is for previews that are private already.");
  if (sleep === "off" && wake === "wake") throw new UsageError("A box that never sleeps can't be woken: leave out --sleep off or --wake.");
  const box = await theBox(call.words[0]!);
  const after = typeof sleep === "number" ? sleep : (box.sleepAfterSeconds ?? undefined);
  if (wake && !after) throw new UsageError("Say when it sleeps too, such as --sleep 600.");

  const start = async () => {
    if (text.start === undefined) return;
    const none = text.start === "off" || text.start === "";
    await (none ? box.removeStartCommand() : box.setStartCommand(text.start));
    say(none ? "It has no start command any more." : "Start command: " + text.start);
  };
  const rest = async () => {
    if (sleep === "off") say((await box.removeSleep(), "It never sleeps."));
    else if (sleep !== undefined || wake) say((await box.setSleep(after!, { wakeOnVisit: wake ? wake === "wake" : undefined }), `It sleeps after ${after} seconds without use.` + (box.wakeOnVisit ? " A visitor can wake it." : "")));
  };
  // Waking needs a start command. So that one comes first, or goes last.
  const steps = text.start === "off" || text.start === "" ? [rest, start] : [start, rest];
  for (const step of steps) await step();
  if (seconds === "off") say((await box.removeTimeout(), "It has no time limit any more."));
  else if (seconds !== undefined) say((await box.setTimeout(seconds, { onTimeout: limit === "delete-after" ? "delete" : "stop" }), `${limit === "delete-after" ? "It is deleted" : "It stops"} ${seconds} seconds from now.`));
  if (gone === "off") say((await box.removeDeleteAfterStop(), "A stop doesn't delete it any more."));
  else if (gone !== undefined) say((await box.setDeleteAfterStop(gone), box.status === "stopped" ? `It is deleted for good ${gone} seconds from now, unless you start it before.` : `It is deleted for good once it has been stopped for ${gone} seconds.`));
  if (spend === "off") say((await box.removeSpendLimit(), "It has no spend limit any more."));
  else if (spend !== undefined) say((await box.setSpendLimit(spend), `It may cost at most A$${spend} in its whole life.`));
  if (network) say((await box.setNetwork(network), network.mode === "open" ? "It can reach every website." : network.mode === "none" ? "It can reach no website." : "It can reach only " + network.allow!.join(", ") + "."));
  if (access) say((await box.setPrivatePreviews(access === "private"), access === "private" ? "Its preview links are private. Get one: kookabox open " + (box.name ?? box.id) + " <port> --print" : "Anyone with a preview link can open it."));
  if (flag.has("new-link")) say((await box.newPreviewKey(), "Its private links from before stopped working. Get a new one: kookabox open " + (box.name ?? box.id) + " <port> --print"));
  if (secrets) say((await box.secrets.set(secrets, { protectedSites }), "Secrets set: " + Object.keys(secrets).join(", ") + (box.startCommand ? ". The start command restarts with them, if the box runs." : ". Programs that run already don't see them until they start again.")));
  for (const name of list["remove-secret"] ?? []) say((await box.secrets.delete(name), "Secret removed: " + name));
}

const dollars = (amount: number | null): string => "A$" + (amount ?? 0).toFixed(2);

async function newBox(kooka: KookaBox, call: Call): Promise<CreateBoxOptions> {
  const { text, number, list, flag } = call, network = networkOf(call), secrets = secretsOf(call);
  return {
    image: text.image,
    isolation: flag.has("full-linux") ? "microvm" : undefined,
    snapshot: text.snapshot && (await find(await kooka.snapshots.list(), text.snapshot, "snapshots")).id,
    cpu: number.cpu, memoryMb: number.memory, diskMb: number.disk,
    packages: list.npm || list.pip ? { npm: list.npm, pip: list.pip } : undefined,
    secrets, protectedSites: protectedOf(call), network,
  };
}

function repoOf({ text }: Call): CreateBoxOptions["repo"] {
  if (text.repo === undefined) {
    if (text.branch !== undefined) throw new UsageError("--branch needs --repo");
    return undefined;
  }
  const name = text.repo.replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "");
  if (!/^[^/\s]+\/[^/\s]+$/.test(name)) throw new UsageError("Say the repo as owner/name, such as --repo octocat/Hello-World");
  return { name, branch: text.branch };
}

/** What became of the programs of a paused or sleeping box. */
function programsOf({ status, programsSaved }: Box): string {
  if (status !== "paused" && status !== "sleeping") return "";
  if (programsSaved) return ". Its programs are saved, and only its disk costs";
  return status === "paused" ? ". There was no room to save its programs, so it costs like a running box" : ". Its programs have ended";
}

/** The longest that one command may take. */
const LONGEST = 900;

/** Git Bash turns /etc into C:/Program Files/Git/etc before we see it. */
function warnOfGitBash(...typed: (string | undefined)[]): void {
  if (process.platform === "win32" && typed.some((text) => text && /\b[a-z]:\/[^"']*\/Git\//i.test(text))) say("Git Bash seems to have changed a path in your command. Put the command in quotes, or MSYS_NO_PATHCONV=1 before kookabox.");
}

async function runIn(box: Box, line: string, call: Call): Promise<number> {
  const { number, flag, signal } = call;
  const timeoutSeconds = number.timeout ?? LONGEST;
  const quiet = flag.has("json");
  warnOfGitBash(line, call.text.cwd);
  const result: CommandResult = await box.run(line, {
    timeoutSeconds, signal, ...howToRun(call),
    ...(quiet ? {} : { onStdout: (text) => write(process.stdout, text), onStderr: (text) => write(process.stderr, text) }),
  });
  if (quiet) json(result);
  if (result.timedOut) say(`Stopped after ${timeoutSeconds} seconds.` + (number.timeout ? "" : " For something that runs longer, use: kookabox run --background"));
  return result.timedOut ? 124 : result.exitCode;
}

async function runInBackground(box: Box, line: string, call: Call): Promise<void> {
  warnOfGitBash(line, call.text.cwd);
  const program = await box.programs.start(line, { ...howToRun(call), timeoutSeconds: call.number.timeout });
  if (call.flag.has("json")) return json(program);
  say("Started " + program.id + ". See its output: kookabox logs " + (box.name ?? box.id) + " " + program.id);
  if (!process.stdout.isTTY) out(program.id);
}

const howItEnded = ({ exitCode, endedBy }: Program): string =>
  endedBy === "box" ? "ended with its box" : (endedBy === "stop" ? "stopped" : endedBy === "time_limit" ? "ran out of time" : "ended") + (exitCode === null ? "" : ", exit code " + exitCode);

/** The output of a background program. With `follow`, until it ends. */
async function showOutput(program: Program, follow: boolean, signal: AbortSignal): Promise<void> {
  for await (const part of program.output({ follow, signal })) {
    if (part.skipped) say("(" + size(part.skipped) + " of older output is gone)");
    await write(process[part.stream], part.bytes);
  }
  if (follow) say("It " + howItEnded(await program.refresh({ signal })) + ".");
}

/** Everything about one box, in lines. */
async function show(box: Box, asJson: boolean): Promise<void> {
  // Both are asked from the box's server. Without it, the rest can still be shown.
  const there = box.status !== "unreachable";
  const [secrets, network] = await Promise.all([there ? box.secrets.list() : null, there ? box.getNetwork() : null]);
  const secretNames = secrets && secrets.map((s) => s.name), refused = network && network.refused;
  const protectedSites = secrets && Object.fromEntries(secrets.filter((s) => s.protectedSites?.length).map((s) => [s.name, s.protectedSites]));
  if (asJson) return json({ ...plain(box), secretNames, protectedSites, refused });
  const { resources: r, packages: p, startCommand: s } = box, limit = network ?? box.network;
  const why = { memory: "it used all its memory, or its server ran out of memory", balance: "your balance is used up", spend_limit: "it reached its spend limit" };
  const lines: [string, string | false | null | undefined][] = [
    ["Name", box.name ?? "-"],
    ["Id", box.id],
    ["Status", box.status + (box.stoppedFor ? ": " + why[box.stoppedFor] : "") + programsOf(box)],
    ["Made", ago(box.createdAt)],
    ["Image", box.image + (box.imageVersion ? " " + box.imageVersion : "")],
    ["Kind", box.isolation === "microvm" ? "Full Linux" : "Light"],
    ["Snapshot", box.snapshotId],
    ["Size", r.cpu + " vCPU, " + r.memoryMb + " MB memory" + (r.diskMb === null ? "" : ", " + r.diskMb + " MB disk")],
    ["Labels", Object.entries(box.metadata).map(([name, value]) => name + "=" + value).join(", ")],
    ["Packages", p && [...p.npm, ...p.pip].join(", ") + " (" + p.status + (p.error ? ": " + p.error : "") + ")"],
    ["GitHub repo", box.repo && box.repo.name + (box.repo.branch ? ", " + box.repo.branch : "") + " (" + box.repo.status + (box.repo.error ? ": " + box.repo.error : "") + ")"],
    ["Start command", s && s.command + (s.status ? " (" + s.status + (s.error ? ": " + s.error : "") + ")" : "")],
    ["Sleeps", box.sleepAfterSeconds !== null && "after " + box.sleepAfterSeconds + " seconds without use" + (box.wakeOnVisit ? ", and a visitor can wake it" : "")],
    ["After a stop", box.deleteAfterStoppedSeconds != null && (box.deletesAt ? "deleted for good on " + new Date(box.deletesAt * 1000).toLocaleString() + ", unless you start it" : "deleted for good after " + box.deleteAfterStoppedSeconds + " seconds")],
    ["Time limit", box.timeoutSeconds !== null && box.timeoutSeconds + " seconds, then " + box.onTimeout + (box.expiresAt ? " (" + count(Math.max(0, Math.round((box.expiresAt - Date.now() / 1000) / 60)), "minute") + " left)" : "")],
    ["Websites", limit && (limit.mode === "open" ? "all" : limit.mode === "none" ? "none" : "only " + limit.allow.join(", "))],
    ["Refused", refused && [...new Set(refused.map((x) => x.name))].join(", ")],
    ["Secrets", secrets && secrets.map((s) => s.name + (s.protectedSites?.length ? " (protected, only for " + s.protectedSites.join(" and ") + ")" : "")).join(", ")],
    ["Preview links", box.privatePreviews ? "private" : "open to anyone with the link"],
    ["Cost", box.pricePerHour !== null && "A$" + box.pricePerHour + " an hour, " + dollars(box.costSoFar) + " so far"],
    ["Spend limit", box.spendLimit !== null && "A$" + box.spendLimit],
  ];
  for (const [what, value] of lines) if (value) out(what.padEnd(15) + value);
  if (!there) say("Its server doesn't answer right now, so its secrets aren't shown.");
}

const copied = ({ files, bytes, leftOut }: Copied): string => count(files, "file") + ", " + size(bytes) + (leftOut.length ? ". Left out: " + some(leftOut) : "");
const some = (names: string[]): string => names.slice(0, 5).join(", ") + (names.length > 5 ? " and " + (names.length - 5) + " more" : "");

/** For `try`: what code that you don't trust shouldn't see, and what it doesn't need. */
const NOT_FOR_TRY = /^(\.git|node_modules|\.venv|\.env(?!\.example$).*|\.npmrc|\.pypirc|\.netrc|\.aws|\.ssh|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx))$/i;

const WAYS = ["dashboard", "api_key", "agent", "visitor", "kookabox"] as const satisfies AuditEntry["by"]["type"][];
/** In this computer's time zone: 2027-01-02 15:40:28. */
const when = (unixSeconds: number): string => new Date(unixSeconds * 1000).toLocaleString("sv-SE");
function who({ by }: AuditEntry): string {
  if (by.type === "kookabox" || by.type === "visitor") return by.type === "visitor" ? "a visitor" : "KookaBox";
  const person = by.person ? (by.person.self ? "you" : (by.person.name ?? "unknown") + (by.person.left ? " (left)" : "")) : "unknown";
  const key = by.apiKey && "key " + (by.apiKey.name ?? by.apiKey.id);
  return [person, by.type === "dashboard" ? "dashboard" : by.type === "agent" ? "AI app " + (by.app ?? "unknown") : null, key].filter(Boolean).join(", ");
}
/** Only commands have one: everything else is in the log because it worked. */
function result(e: AuditEntry): string {
  if (e.action !== "command.run") return "-";
  if (e.status === "started") return "no end seen yet";
  return (e.error ?? "exit code " + e.exitCode) + (e.seconds === null ? "" : ", " + e.seconds + " s");
}

export const commands: Record<string, Command> = {
  login: {
    use: "", does: "Sign in on this computer, once", words: [0, 0],
    help: `Opens the page where you make an API key, and asks you to paste it. The key is kept in a file that only you can read.
In a script or CI, set the environment variable KOOKABOX_API_KEY instead.

A key belongs to one team: the one that was open when it was made. If you are in more than one, sign in once for each,
and switch with: kookabox account <team>`,
    run: async () => {
      if (process.stdin.isTTY) {
        say("Make a key on this page, copy it, and paste it here: " + keysPage());
        openBrowser(keysPage());
      }
      const key = await readSecret("API key (it isn't shown): ");
      if (!/^\S+$/.test(key)) throw new Problem("That isn't an API key. Nothing was saved.");
      let account: Account | null;
      try {
        account = await accountOf(key);
        // An older API doesn't have that question.
        if (!account) await connect(key).balance();
      } catch (err) {
        if (err instanceof KookaBoxError && err.code === "unauthorized") throw new Problem("KookaBox doesn't know this key. Nothing was saved.");
        throw err;
      }
      // A key saved by an older version doesn't say whose it is. Without this, a second team's key would replace it.
      const before = theCurrentKey();
      if (account && before && before !== key) {
        const old = await accountOf(before).catch(() => null);
        if (old) saveKey(before, old.id);
      }
      saveKey(key, account?.id);
      say("You're signed in" + (account?.team ? " to " + account.team : "") + ". The key is in " + keyFile());
      if (process.env.KOOKABOX_API_KEY) say("KOOKABOX_API_KEY is set too, and that one is used first.");
    },
  },
  logout: {
    use: "", does: "Remove the key from this computer", words: [0, 0],
    run: async () => {
      say(forgetKey() ? "The key is removed from this computer. It still works: delete it on " + keysPage() : "There was no key on this computer.");
      if (keysHere().length > 0) say("Keys for other teams are still here. See them: kookabox account");
      if (process.env.KOOKABOX_API_KEY) say("KOOKABOX_API_KEY is still set.");
    },
  },
  account: {
    use: "[team]", does: "See which team you're in, or switch to another", words: [0, 1],
    help: "Without a name it lists the teams you signed in to on this computer. To add one: kookabox login",
    run: async ({ words: [to] }) => {
      if (process.env.KOOKABOX_API_KEY) {
        if (to !== undefined) throw new Problem("KOOKABOX_API_KEY is set, and it decides which account is used. Remove it to switch.");
        const account = await accountOf(theKey());
        return out(account ? accountName(account) + ", from KOOKABOX_API_KEY" : "KOOKABOX_API_KEY is used");
      }
      const current = theCurrentKey(), keys = keysHere();
      if (keys.length === 0) theKey(); // says how to sign in
      const all = await Promise.all(
        keys.map(async (key) => {
          try {
            const account = await accountOf(key);
            return { key, account, name: account ? accountName(account) : "your account", note: account?.team ? account.role : "" };
          } catch (err) {
            // A deleted key, or a team they are no longer in. The others still work.
            if (err instanceof KookaBoxError && (err.status === 401 || err.status === 403)) return { key, account: null, name: "-", note: err.message };
            throw err;
          }
        }),
      );
      if (to === undefined) return table(["", "ACCOUNT", ""], all.map(({ key, name, note }) => [key === current ? "*" : "", name, note]));
      const found = all.filter(({ account, name }) => account && (name.toLowerCase() === to.toLowerCase() || account.id === to));
      if (found.length === 0) throw new Problem("You aren't signed in to " + to + " on this computer. See your teams: kookabox account");
      if (found.length > 1) throw new Problem("More than one team has this name. Use its id: " + found.map(({ account }) => account!.id).join(", "));
      saveKey(found[0]!.key, found[0]!.account!.id);
      say("You're in " + found[0]!.name + " now.");
    },
  },
  ls: {
    use: "", does: "List your boxes", words: [0, 0], options: { json: "flag" },
    help: "  --json                 print them as JSON, with all their settings",
    run: async ({ flag }) => {
      const boxes = await connect().boxes.list();
      if (flag.has("json")) return json(boxes.map(plain));
      if (boxes.length === 0) return say("You have no boxes. Make one: kookabox create --name demo");
      table(["NAME", "ID", "STATUS", "IMAGE", "MADE"], boxes.map((b) => [b.name ?? "-", b.id, b.status, b.image, ago(b.createdAt)]));
    },
  },
  show: {
    use: "<box>", does: "Show one box: its settings, limits and the names of its secrets", words: [1, 1], options: { json: "flag" },
    help: "It also shows which websites the box asked for and couldn't reach.\n\n  --json                 print it as JSON",
    run: async ({ words, flag }) => show(await theBox(words[0]!), flag.has("json")),
  },
  create: {
    use: "[options]", does: "Make a box", words: [0, 0],
    options: { ...NEW_BOX, repo: "text", branch: "text", name: "text", label: "each", sleep: "number", start: "text", wake: "flag", "time-limit": "number", "delete-after": "number", "delete-after-stop": "number", "spend-limit": "number", private: "flag", json: "flag" },
    help: `  --name <name>          so that you can say which one you mean
  --label <name=value>   a label of your own. Can be given more than once
${NEW_BOX_HELP}
  --repo <owner/name>    a public GitHub repo to download into /workspace
  --branch <name>        with --repo: this branch or tag, instead of the main one
  --sleep <seconds>      sleep after this long without use, from 60, or from 300 with --wake.
                         0 is never. Without it, most new boxes sleep after 900
  --start <command>      runs each time the box starts, such as "npm start"
  --wake                 a visitor of a preview link can wake it. Needs --sleep and --start
  --time-limit <seconds> stop it after this long, whatever it is doing
  --delete-after <s>     or delete it after this long
  --delete-after-stop <s>
                         delete it for good once it has been stopped for this long, from 3600
  --spend-limit <A$>     the most it may cost in its whole life
  --private              only people with the full link can open its preview links
  --json                 print the box as JSON`,
    run: async (call) => {
      const { text, number, flag } = call;
      const limit = oneOf(given(call), "time-limit", "delete-after");
      const kooka = connect();
      const box = await kooka.boxes.create({ ...(await newBox(kooka, call)), repo: repoOf(call), name: text.name, metadata: labelsOf(call), sleepAfterSeconds: number.sleep, startCommand: text.start, wakeOnVisit: flag.has("wake") || undefined, timeoutSeconds: limit ? number[limit] : undefined, onTimeout: limit === "delete-after" ? "delete" : undefined, deleteAfterStoppedSeconds: number["delete-after-stop"], spendLimit: number["spend-limit"], privatePreviews: flag.has("private") || undefined });
      for (const warning of box.warnings ?? []) say(warning);
      if (!flag.has("json")) say("Made " + titleOf(box) + ".");
      if (box.packages) {
        say("Installing packages…");
        await box.waitForPackages({ signal: call.signal }).catch((err) => {
          throw err instanceof KookaBoxError && err.code === "packages_failed" ? new Problem("The box is there, but its packages couldn't be installed: " + err.message) : err;
        });
      }
      if (box.repo) {
        say("Downloading " + box.repo.name + "…");
        await box.waitForRepo({ signal: call.signal }).catch((err) => {
          throw err instanceof KookaBoxError && err.code === "repo_failed" ? new Problem("The box is there, but its repo couldn't be downloaded: " + err.message) : err;
        });
      }
      if (flag.has("json")) json(plain(box));
      else if (!process.stdout.isTTY) out(box.id);
    },
  },
  set: {
    use: "<box> [options]", does: "Change a box's settings", words: [1, 1],
    options: {
      sleep: "text", start: "text", wake: "flag", "no-wake": "flag", "time-limit": "text", "delete-after": "text", "delete-after-stop": "text", "spend-limit": "text", allow: "list", "no-internet": "flag", internet: "flag",
      private: "flag", public: "flag", "new-link": "flag", secret: "list", protect: "each", "remove-secret": "list",
    },
    help: `Only what you name changes. For the first four, "off" takes the setting away.

  --sleep <seconds>      sleep after this long without use, from 60, or from 300 if a visitor can wake it
  --start <command>      runs each time the box starts, such as "npm start"
  --time-limit <seconds> stop it this long from now, whatever it is doing
  --spend-limit <A$>     the most it may cost in its whole life
  --delete-after <s>     delete it this long from now
  --delete-after-stop <s>
                         delete it for good once it has been stopped for this long, from 3600, or off
  --wake, --no-wake      a visitor of a preview link can wake it, or not
  --allow <a.com,b.com>  it can reach only these websites. "packages" is npm, pip and apt
  --no-internet          it can reach no website
  --internet             it can reach every website again
  --private, --public    only people with the full link can open its preview links, or anyone
  --new-link             private links from before stop working
  --secret <NAME>        give it this environment variable of yours, as a secret
  --protect <NAME=site>  with --secret: programs in the box can use it, but not read it. It goes only
                         to these sites: --protect OPENAI_API_KEY=api.openai.com. "NAME=off" ends it
  --remove-secret <NAME> take one away`,
    run: change,
  },
  run: {
    use: "<box> [options] -- <command>", does: "Run a command in a box", words: [1, 1], command: true,
    options: { background: "flag", cwd: "text", env: "each", timeout: "number", root: "flag", json: "flag" },
    help: `You see the output while it runs. The exit code is the command's own.
Our own exit codes are 124 (it took too long), 125 (it couldn't be run) and 130 (you stopped it).

  kookabox run demo -- npm test
  kookabox run demo -- "cd app && ls | wc -l"      quotes, for more than one command

  --background           start it and return at once, such as a web server. Then see: ps, logs, kill
  --cwd <folder>         the folder to run in. Default: /workspace
  --env <NAME=value>     an environment variable, for this command only. With just NAME, it gets your own value
  --timeout <seconds>    stop it after this long. Default and most: 900. With --background there is none, and the most is 86400
  --root                 run it as root
  --json                 print exitCode, stdout and stderr as JSON, at the end. With --background: the program`,
    run: async (call) => {
      const box = await theBox(call.words[0]!), line = commandLine(call.command);
      return call.flag.has("background") ? runInBackground(box, line, call) : runIn(box, line, call);
    },
  },
  ps: {
    use: "<box>", does: "List a box's background programs", words: [1, 1], options: { json: "flag" },
    help: "Those that run, and the last ones that ended. Start one: kookabox run <box> --background -- <command>\n\n  --json                 print them as JSON",
    run: async ({ words, flag }) => {
      const box = await theBox(words[0]!), programs = await box.programs.list();
      if (flag.has("json")) return json(programs);
      if (programs.length === 0) return say("It has no background programs. Start one: kookabox run " + (box.name ?? box.id) + " --background -- <command>");
      table(["ID", "STATUS", "STARTED", "COMMAND"], programs.map((p) => [p.id, p.status === "running" ? "running" : howItEnded(p), ago(p.startedAt), p.command.length > 60 ? p.command.slice(0, 59) + "…" : p.command]));
    },
  },
  kill: {
    use: "<box> <program>…", does: "Stop a background program, and all it started", words: [2, 51], options: { signal: "text" },
    help: `A program is its id: kookabox ps <box>

  --signal <name>        TERM asks it to end, and forces it after 10 seconds. INT is like Ctrl+C, and many
                         programs ignore it. KILL ends it at once. Default: TERM`,
    run: async ({ words: [word, ...ids], text, signal }) => {
      const how = (text.signal ?? "TERM").toUpperCase().replace(/^SIG/, "");
      if (how !== "TERM" && how !== "INT" && how !== "KILL") throw new UsageError("--signal is TERM, INT or KILL.");
      const box = await theBox(word!);
      for (const id of ids) {
        const program = await box.programs.get(id, { signal });
        if (program.status === "ended") {
          say(id + " had ended already.");
          continue;
        }
        const { status } = await program.stop(how, { signal });
        // INT may be ignored, so there is nothing to wait for.
        if (status === "running" && how !== "INT") await program.wait({ timeoutSeconds: 30, signal });
        say(status === "running" && how === "INT" ? "Asked " + id + " to end. It may ignore that: see kookabox ps " + (box.name ?? box.id) : "Stopped " + id + ".");
      }
    },
  },
  shell: {
    use: "<box>", does: "Open a terminal in a box", words: [1, 1],
    help: 'Type "exit" to leave. It closes after 30 minutes without input.',
    run: async ({ words }) => shell((await theBox(words[0]!)).id),
  },
  ssh: {
    use: "<box> [command, or options of ssh]", does: "Connect to a box with SSH", words: [0, 1], command: "optional", options: { setup: "flag", root: "flag" },
    help: `It uses the ssh of this computer, and signs in with your KookaBox key: a box needs no SSH key and no open port.

  kookabox ssh demo                               a terminal
  kookabox ssh demo git status                    one command
  kookabox ssh demo -N -L 8080:localhost:3000     port 3000 of the box, as port 8080 here

  --root       be root in the box. Say it before the name of the box
  --setup      once: lets ssh, scp, rsync and editors such as VS Code connect to <box>.kookabox.
               It adds one line to the file .ssh/config in your home folder

The box stays awake while you are connected. It closes after 30 minutes in which nothing happens.`,
    run: async ({ words, flag, command }) => {
      if (flag.has("setup")) {
        if (words[0]) throw new UsageError("--setup is for all your boxes, so leave out the name.");
        const { file, included } = setUp();
        say((included ? "Added one line to " + file : "Ready already, in " + file) + ". Now you can use: ssh <box>" + DOMAIN);
        return;
      }
      if (!words[0]) throw new UsageError("Say which box, such as: kookabox ssh demo");
      return ssh((await theBox(words[0])).id, command, flag.has("root"));
    },
  },
  "ssh-proxy": {
    use: "<box>.kookabox", does: "What ssh starts to reach a box", words: [1, 1], hidden: true,
    run: async ({ words }) => {
      const box = words[0]!.replace(/\.kookabox$/, "");
      // An id needs no search, so `kookabox ssh` connects sooner.
      return proxy(/^[a-f0-9]{12}$/.test(box) ? box : (await theBox(box)).id);
    },
  },
  cp: {
    use: "<from> <to>", does: "Copy a file or a folder to a box, or back", words: [2, 2],
    help: `A place in a box is its name, ":" and a path. A path that doesn't start with "/" is under /workspace.

  kookabox cp ./site demo:site          the folder, with this name in the box
  kookabox cp notes.txt demo:           into /workspace
  kookabox cp demo:out/report.pdf .     back to this folder

The last word is the new name. End it with "/" to copy into that folder instead.
Files that are there already are replaced. Links that lead out of a folder aren't copied.`,
    run: async ({ words, signal }) => {
      const [from, to] = words.map(placeOf) as [ReturnType<typeof placeOf>, ReturnType<typeof placeOf>];
      if (!from.box === !to.box) throw new UsageError(from.box ? "One of the two must be on this computer." : 'One of the two must be in a box, such as demo:notes.txt ("demo:" is its /workspace).');
      const box = await theBox((from.box ?? to.box)!);
      const source = from.box ? posix.resolve(from.path) : resolve(from.path);
      const kind = from.box ? await kindInBox(box, source) : kindHere(source);
      if (kind === "nothing") throw new Problem((from.box ? "In the box there is no " : "There is no ") + source);
      const name = from.box ? posix.basename(source) || "box" : nameOf(source) || "files";
      if (from.box) {
        const into = isFolderName(to.path) || (kind === "file" && kindHere(to.path) === "folder");
        const target = resolve(to.path, into ? name : "");
        say("Copied to " + target + ": " + copied(await (kind === "folder" ? downloadFolder : downloadFile)(box, source, target)));
      } else {
        const into = to.path.endsWith("/") || (kind === "file" && (await kindInBox(box, to.path)) === "folder");
        const target = posix.resolve(to.path, into ? name : "");
        const done = kind === "folder" ? await uploadFolder(box, source, target, filesIn(source), signal) : await uploadFile(box, source, target, signal);
        say("Copied to " + (box.name ?? box.id) + ":" + target + ": " + copied(done));
      }
    },
  },
  open: {
    use: "<box> <port>", does: "Open a box's web app in the browser", words: [2, 2], options: { print: "flag" },
    help: `The app must listen on 0.0.0.0. Anyone with the link can open it, unless the box's previews are private: then the link has a secret key in it.

  --print                only print the link`,
    run: async ({ words, flag }) => {
      const box = await theBox(words[0]!);
      const link = box.previewUrl(Number(words[1]));
      out(link);
      if (!flag.has("print")) openBrowser(link);
    },
  },
  logs: {
    use: "<box> [<program>]", does: "Show the last output of a box's start command, or of a background program", words: [1, 2], options: { follow: "flag" },
    help: `A program is its id: kookabox ps <box>

  --follow               go on until the program ends. Ctrl+C leaves, and the program goes on.
                         Not for the start command`,
    run: async ({ words, flag, signal }) => {
      if (!words[1] && flag.has("follow")) throw new UsageError("--follow is for a background program: kookabox logs <box> <program> --follow");
      const box = await theBox(words[0]!);
      if (words[1]) return showOutput(await box.programs.get(words[1], { signal }), flag.has("follow"), signal);
      if (!box.startCommand) throw new Problem(titleOf(box) + " has no start command. For a background program, add its id: kookabox ps " + (box.name ?? box.id));
      await write(process.stdout, await box.startCommandOutput());
    },
  },
  restart: {
    use: "<box>…", does: "Run a box's start command again, such as after you changed its code", words: [1, 50],
    help: "Only the start command. Other programs in the box go on. A sleeping box wakes up.",
    run: async ({ words }) => each(words, async (box) => (await box.restartStartCommand(), "Restarted the start command of")),
  },
  start: {
    use: "<box>…", does: "Start a stopped box", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.start(), "Started")),
  },
  stop: {
    use: "<box>…", does: "Stop a box. Its programs end, its files stay", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.stop(), "Stopped")),
  },
  pause: {
    use: "<box>…", does: "Freeze a box and save its programs", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.pause(), box.programsSaved ? "Paused, with its programs saved:" : "Paused, but at the price of a running box, as there was no room to save its programs:")),
  },
  resume: {
    use: "<box>…", does: "Go on with a paused box", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.resume(), "Resumed")),
  },
  rm: {
    use: "<box>…", does: "Delete a box and its files, for good", words: [1, 50], options: { yes: "flag" },
    help: "  -y, --yes              don't ask first",
    run: async ({ words, flag }) => {
      if (flag.has("yes")) return each(words, async (box) => (await box.delete(), "Deleted"));
      const boxes = await several(words);
      if (!(await confirm("Delete " + boxes.map(titleOf).join(", ") + " and every file in it?"))) return say("Nothing was deleted.");
      for (const box of boxes) {
        await box.delete();
        say("Deleted " + titleOf(box) + ".");
      }
    },
  },
  snapshot: {
    use: "<box> [options]", does: "Save a box, so that new boxes can start from it", words: [1, 1], options: { name: "text", json: "flag" },
    help: `Its files, packages and settings are saved. Secrets aren't, but a key that you wrote into a file is.
Then: kookabox create --snapshot <id>

  --name <name>          so that you know it later
  --json                 print the snapshot as JSON`,
    run: async ({ words, text, flag, signal }) => {
      const snapshot = await (await theBox(words[0]!)).saveSnapshot({ name: text.name });
      say("Saving " + titleOf(snapshot) + "…");
      await snapshot.wait({ signal });
      if (flag.has("json")) return json(snapshot);
      say("Saved, " + snapshot.sizeMb + " MB.");
      if (!process.stdout.isTTY) out(snapshot.id);
    },
  },
  copy: {
    use: "<box> [--name <name>]", does: "Make a second box like this one", words: [1, 1], options: { name: "text", json: "flag" },
    help: `The new box gets the files, packages, size, settings and secrets. The first one can go on running, and stands still
while its files are copied. Running programs aren't copied: the start command runs in the new box, and you start the
others there yourself. To copy files, use: kookabox cp

  --name <name>          without it: the name of the box, with "-copy" after it
  --json                 print the new box as JSON`,
    run: async ({ words, text, flag }) => {
      const box = await theBox(words[0]!);
      say("Copying " + titleOf(box) + "…");
      const copy = await box.copy({ name: text.name });
      if (flag.has("json")) return json(plain(copy));
      say("Made " + titleOf(copy) + ".");
      if (!process.stdout.isTTY) out(copy.id);
    },
  },
  snapshots: {
    use: "[rm <snapshot>]", does: "List your snapshots, or delete one", words: [0, 2], options: { json: "flag", yes: "flag" },
    help: "  --json                 print them as JSON\n  -y, --yes              don't ask before deleting",
    run: async ({ words, flag }) => {
      const all: Snapshot[] = await connect().snapshots.list();
      if (words.length > 0) {
        if (words[0] !== "rm" || !words[1]) throw new UsageError("To delete one, use: kookabox snapshots rm <snapshot>");
        const snapshot = await find(all, words[1], "snapshots");
        if (!flag.has("yes") && !(await confirm("Delete the snapshot " + titleOf(snapshot) + "?"))) return say("Nothing was deleted.");
        await snapshot.delete();
        return say("Deleted " + titleOf(snapshot) + ".");
      }
      if (flag.has("json")) return json(all);
      if (all.length === 0) return say("You have no snapshots. Save a box: kookabox snapshot <box>");
      table(["NAME", "ID", "STATUS", "SIZE", "MADE"], all.map((s) => [s.name ?? "-", s.id, s.status, s.sizeMb + " MB", ago(s.createdAt)]));
    },
  },
  audit: {
    use: "[<box>]", does: "Show who did what in your account, and when", words: [0, 1], options: { about: "text", by: "text", limit: "number", json: "flag" },
    help: `The newest come first. For a box that is deleted, give its id. The commands themselves are only there
if an admin turned that on: https://docs.kookabox.dev/guides/audit-log

  --about <word>         only these: box, command, program, file, terminal, secret, snapshot,
                         domain, api_key, team, billing, account or audit_log
  --by <way>             only what was done this way: dashboard, api_key, agent, visitor or kookabox
  --limit <number>       how many. Default: 50
  --json                 print them as JSON, with more details`,
    run: async ({ words: [box], text, number, flag }) => {
      if (text.by !== undefined && !WAYS.includes(text.by as never)) throw new UsageError("--by is one of: " + WAYS.join(", "));
      const entries = await connect().auditLog.list({ boxId: box && (/^[a-f0-9]{12}$/.test(box) ? box : (await theBox(box)).id), about: text.about, by: text.by as AuditEntry["by"]["type"] | undefined, limit: number.limit });
      if (flag.has("json")) return json(entries);
      if (entries.length === 0) return say("There is nothing in the audit log" + (box || text.about || text.by ? " about this." : " yet."));
      table(["WHEN", "WHO", "WHAT", "BOX", "RESULT", "COMMAND OR FILE"], entries.map((e) => [when(e.createdAt), who(e), e.action, e.box ? (e.box.name ?? e.box.id) : "-", result(e), (e.command ?? e.path ?? "").slice(0, 200)]));
    },
  },
  images: {
    use: "", does: "List the images that a box can start from", words: [0, 0], options: { json: "flag" },
    help: "Then: kookabox create --image <name>\n\n  --json                 print them as JSON, with all their tools",
    run: async ({ flag }) => {
      const images = await connect().images.list();
      if (flag.has("json")) return json(images);
      table(["NAME", "SIZE", "WHAT IT IS"], images.map((i) => [i.name, i.sizeMb + " MB", i.title]));
    },
  },
  balance: {
    use: "", does: "Show how much credit you have", words: [0, 0], options: { json: "flag" },
    help: "  --json                 print it as JSON",
    run: async ({ flag }) => {
      const balance = await connect().balance();
      if (flag.has("json")) return json(balance);
      if (balance.total === null) return out("Boxes are free for now.");
      const parts = [balance.trial && dollars(balance.trial) + " of it is trial credit", balance.plan && dollars(balance.plan) + " is this month's credit from your plan"].filter(Boolean);
      out(dollars(balance.total) + (parts.length ? " (" + parts.join(", ") + ")" : ""));
    },
  },
  try: {
    use: "[options] -- <command>", does: "Run a command on a copy of this folder, in a new box, then delete the box", words: [0, 0], command: true,
    options: { ...NEW_BOX, cwd: "text", env: "each", timeout: "number", root: "flag", json: "flag", keep: "flag" },
    help: `For code that you don't trust. It never runs on your computer, and nothing is copied back.
These aren't copied: .git, node_modules, .venv, .env files, and files that usually hold keys.
The code can use the internet, unless you say --no-internet or --allow.

  kookabox try -- "npm install && npm test"
  kookabox try --no-internet -- python3 script.py

${NEW_BOX_HELP}
  --cwd <folder>         the folder to run in. Default: /workspace, where the copy is
  --env <NAME=value>     an environment variable, for this command only. With just NAME, it gets your own value
  --timeout <seconds>    stop it after this long. Default and most: 900
  --root                 run it as root
  --keep                 don't delete the box
  --json                 print exitCode, stdout and stderr as JSON, at the end`,
    run: tryIt,
  },
};

async function several(words: string[]): Promise<Box[]> {
  const all = await connect().boxes.list();
  return [...new Set(await Promise.all(words.map((word) => find(all, word, "boxes"))))];
}

async function each(words: string[], act: (box: Box) => Promise<string>): Promise<void> {
  for (const box of await several(words)) say((await act(box)) + " " + titleOf(box) + ".");
}

function realHome(): string {
  try {
    return realpathSync.native(homedir());
  } catch {
    return resolve(homedir()); // There is none, as in some containers.
  }
}

async function tryIt(call: Call): Promise<number> {
  const { flag, number, signal } = call;
  // The real folders: a home folder is sometimes reached through a link.
  const here = realpathSync.native(process.cwd()), inside = here.endsWith(sep) ? here : here + sep;
  if (here === parse(here).root || (realHome() + sep).startsWith(inside)) throw new Problem("This is " + here + ", with everything of yours. Go to the folder of the code first.");
  const files = filesIn(here, (name) => NOT_FOR_TRY.test(name));
  const kooka = connect();
  const options = await newBox(kooka, call);
  say(`Copying ${here} to a new box…`);
  // If this computer goes off, or the box can't be deleted, it deletes itself after this long.
  const most = (number.timeout ?? LONGEST) + 1800;
  let box: Box | undefined;
  try {
    // Not stopped by Ctrl+C: the box could then be there without our knowing.
    box = await kooka.boxes.create({ ...options, name: "try", metadata: { made_by: "kookabox try" }, timeoutSeconds: most, onTimeout: "delete" });
    signal.throwIfAborted();
    say(copied(await uploadFolder(box, here, "/workspace", files, signal)));
    if (box.packages) {
      say("Installing packages…");
      await box.waitForPackages({ signal });
    }
    return await runIn(box, commandLine(call.command), call);
  } finally {
    if (box && flag.has("keep")) {
      await box.removeTimeout();
      say("The box is still there: " + box.id);
    } else if (box) await gone(box, most);
  }
}

async function gone(box: Box, most: number): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      await box.delete();
      return say("The box is deleted.");
    } catch (err) {
      if (err instanceof KookaBoxError && err.code === "not_found") return say("The box is deleted.");
      if (tries === 3) return say(`Couldn't delete the box ${box.id}. It deletes itself within ${Math.ceil(most / 60)} minutes, or use: kookabox rm ${box.id}`);
      await new Promise((resolve) => setTimeout(resolve, 1000 * tries));
    }
  }
}
