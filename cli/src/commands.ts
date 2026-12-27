import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { parse, posix, resolve, sep } from "node:path";
import { KookaBoxError, type Box, type CommandResult, type CreateBoxOptions, type KookaBox, type Snapshot } from "kookabox";
import { connect, forgetKey, keysPage, keyFile, saveKey } from "./account.js";
import { commandLine, type Options, type Values } from "./args.js";
import { downloadFile, downloadFolder, filesIn, isFolderName, kindHere, kindInBox, nameOf, placeOf, uploadFile, uploadFolder, type Copied } from "./copy.js";
import { shell } from "./shell.js";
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
  /** Then comes a command for the box. */
  command?: true;
  /** Answers with the exit code, when that isn't 0. */
  run: (call: Call) => Promise<number | void>;
};

const NEW_BOX: Options = {
  image: "text", snapshot: "text", cpu: "number", memory: "number", disk: "number", npm: "list", pip: "list", secret: "list", allow: "list", "no-internet": "flag",
};
const NEW_BOX_HELP = `  --image <name>         what it starts from, such as browser. Default: base
  --snapshot <id>        or start from a snapshot: its id or name
  --cpu <number>         vCPUs
  --memory <MB>          memory
  --disk <MB>            disk
  --npm <a,b>            packages to install from npm
  --pip <a,b>            packages to install from PyPI
  --secret <NAME>        give the box this environment variable of yours, as a secret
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

async function newBox(kooka: KookaBox, { text, number, list, flag }: Call): Promise<CreateBoxOptions> {
  if (flag.has("no-internet") && list.allow) throw new UsageError("Use --allow or --no-internet, not both.");
  const secrets = list.secret?.map((name) => {
    const value = process.env[name];
    if (value === undefined) throw new UsageError(name.includes("=") ? "--secret takes only a name: a value here would stay in your terminal's history. Set it as an environment variable first." : "The environment variable " + name + " isn't set.");
    return [name, value];
  });
  return {
    image: text.image,
    snapshot: text.snapshot && (await find(await kooka.snapshots.list(), text.snapshot, "snapshots")).id,
    cpu: number.cpu, memoryMb: number.memory, diskMb: number.disk,
    packages: list.npm || list.pip ? { npm: list.npm, pip: list.pip } : undefined,
    secrets: secrets && Object.fromEntries(secrets),
    network: flag.has("no-internet") ? { mode: "none" } : list.allow ? { mode: "list", allow: list.allow } : undefined,
  };
}

/** The longest that one command may take. */
const LONGEST = 900;

async function runIn(box: Box, line: string, { number, flag, signal }: Call): Promise<number> {
  const timeoutSeconds = number.timeout ?? LONGEST;
  const quiet = flag.has("json");
  if (process.platform === "win32" && /\b[a-z]:\/[^"']*\/Git\//i.test(line)) say("Git Bash seems to have changed a path in your command. Put the command in quotes, or MSYS_NO_PATHCONV=1 before kookabox.");
  const result: CommandResult = await box.run(line, {
    timeoutSeconds, signal, user: flag.has("root") ? "root" : undefined,
    ...(quiet ? {} : { onStdout: (text) => write(process.stdout, text), onStderr: (text) => write(process.stderr, text) }),
  });
  if (quiet) json(result);
  if (result.timedOut) say(`Stopped after ${timeoutSeconds} seconds.` + (number.timeout ? "" : " For something that runs longer, use: kookabox shell"));
  return result.timedOut ? 124 : result.exitCode;
}

const copied = ({ files, bytes, leftOut }: Copied): string => count(files, "file") + ", " + size(bytes) + (leftOut.length ? ". Left out: " + some(leftOut) : "");
const some = (names: string[]): string => names.slice(0, 5).join(", ") + (names.length > 5 ? " and " + (names.length - 5) + " more" : "");

/** For `try`: what code that you don't trust shouldn't see, and what it doesn't need. */
const NOT_FOR_TRY = /^(\.git|node_modules|\.venv|\.env(?!\.example$).*|\.npmrc|\.pypirc|\.netrc|\.aws|\.ssh|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx))$/i;

export const commands: Record<string, Command> = {
  login: {
    use: "", does: "Sign in on this computer, once", words: [0, 0],
    help: `Opens the page where you make an API key, and asks you to paste it. The key is kept in a file that only you can read.
In a script or CI, set the environment variable KOOKABOX_API_KEY instead.`,
    run: async () => {
      if (process.stdin.isTTY) {
        say("Make a key on this page, copy it, and paste it here: " + keysPage());
        openBrowser(keysPage());
      }
      const key = await readSecret("API key (it isn't shown): ");
      if (!/^\S+$/.test(key)) throw new Problem("That isn't an API key. Nothing was saved.");
      try {
        await connect(key).balance();
      } catch (err) {
        if (err instanceof KookaBoxError && err.code === "unauthorized") throw new Problem("KookaBox doesn't know this key. Nothing was saved.");
        throw err;
      }
      saveKey(key);
      say("You're signed in. The key is in " + keyFile());
      if (process.env.KOOKABOX_API_KEY) say("KOOKABOX_API_KEY is set too, and that one is used first.");
    },
  },
  logout: {
    use: "", does: "Remove the key from this computer", words: [0, 0],
    run: async () => {
      say(forgetKey() ? "The key is removed from this computer. It still works: delete it on " + keysPage() : "There was no key on this computer.");
      if (process.env.KOOKABOX_API_KEY) say("KOOKABOX_API_KEY is still set.");
    },
  },
  ls: {
    use: "", does: "List your boxes", words: [0, 0], options: { json: "flag" },
    run: async ({ flag }) => {
      const boxes = await connect().boxes.list();
      if (flag.has("json")) return json(boxes.map(plain));
      if (boxes.length === 0) return say("You have no boxes. Make one: kookabox create --name demo");
      table(["NAME", "ID", "STATUS", "IMAGE", "MADE"], boxes.map((b) => [b.name ?? "-", b.id, b.status, b.image, ago(b.createdAt)]));
    },
  },
  create: {
    use: "[options]", does: "Make a box", words: [0, 0],
    options: { ...NEW_BOX, name: "text", sleep: "number", start: "text", private: "flag", json: "flag" },
    help: `  --name <name>          so that you can say which one you mean
${NEW_BOX_HELP}
  --sleep <seconds>      sleep after this long without use, from 300
  --start <command>      runs each time the box starts, such as "npm start"
  --private              only people with the full link can open its preview links
  --json                 print the box as JSON`,
    run: async (call) => {
      const { text, number, flag } = call;
      const kooka = connect();
      const box = await kooka.boxes.create({ ...(await newBox(kooka, call)), name: text.name, sleepAfterSeconds: number.sleep, startCommand: text.start, privatePreviews: flag.has("private") || undefined });
      for (const warning of box.warnings ?? []) say(warning);
      if (!flag.has("json")) say("Made " + titleOf(box) + ".");
      if (box.packages) {
        say("Installing packages…");
        await box.waitForPackages({ signal: call.signal }).catch((err) => {
          throw err instanceof KookaBoxError && err.code === "packages_failed" ? new Problem("The box is there, but its packages couldn't be installed: " + err.message) : err;
        });
      }
      if (flag.has("json")) json(plain(box));
      else if (!process.stdout.isTTY) out(box.id);
    },
  },
  run: {
    use: "<box> [options] -- <command>", does: "Run a command in a box", words: [1, 1], command: true,
    options: { timeout: "number", root: "flag", json: "flag" },
    help: `You see the output while it runs. The exit code is the command's own.
Our own exit codes are 124 (it took too long), 125 (it couldn't be run) and 130 (you stopped it).

  kookabox run demo -- npm test
  kookabox run demo -- "cd app && ls | wc -l"      quotes, for more than one command

  --timeout <seconds>    stop it after this long. Default and most: 900
  --root                 run it as root
  --json                 print exitCode, stdout and stderr as JSON, at the end`,
    run: async (call) => runIn(await theBox(call.words[0]!), commandLine(call.command), call),
  },
  shell: {
    use: "<box>", does: "Open a terminal in a box", words: [1, 1],
    help: 'Type "exit" to leave. It closes after 30 minutes without input.',
    run: async ({ words }) => shell((await theBox(words[0]!)).id),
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
    use: "<box>", does: "Show the last output of a box's start command", words: [1, 1],
    run: async ({ words }) => {
      const box = await theBox(words[0]!);
      if (!box.startCommand) throw new Problem(titleOf(box) + " has no start command.");
      await write(process.stdout, await box.startCommandOutput());
    },
  },
  start: {
    use: "<box>…", does: "Start a stopped box", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.start(), "Started")),
  },
  stop: {
    use: "<box>…", does: "Stop a box. Its programs end, its files stay", words: [1, 50],
    run: async ({ words }) => each(words, async (box) => (await box.stop(), "Stopped")),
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
  try: {
    use: "[options] -- <command>", does: "Run a command on a copy of this folder, in a new box, then delete the box", words: [0, 0], command: true,
    options: { ...NEW_BOX, timeout: "number", root: "flag", json: "flag", keep: "flag" },
    help: `For code that you don't trust. It never runs on your computer, and nothing is copied back.
These aren't copied: .git, node_modules, .venv, .env files, and files that usually hold keys.
The code can use the internet, unless you say --no-internet or --allow.

  kookabox try -- "npm install && npm test"
  kookabox try --no-internet -- python3 script.py

${NEW_BOX_HELP}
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
