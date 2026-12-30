#!/usr/bin/env node
import { KookaBoxError } from "kookabox";
import { readArgs } from "./args.js";
import { commands } from "./commands.js";
import { Problem, say, UsageError } from "./ui.js";
import { VERSION } from "./version.js";

const HELP = `KookaBox: isolated Linux boxes, from your terminal.

  kookabox <command> [options]

${Object.entries(commands).filter(([, { hidden }]) => !hidden).map(([name, { does }]) => "  " + name.padEnd(11) + does).join("\n")}

A box is its name or its id. More about one command: kookabox <command> --help
Guide: https://docs.kookabox.dev/start/command-line
`;

const stop = new AbortController();
let stops = 0;
const stopNow = () => {
  // The first time we end the command in the box, and tidy up. Whoever presses it again wants to leave.
  if (++stops > 1) process.exit(130);
  stop.abort();
};

async function main([name, ...args]: string[]): Promise<number> {
  if (name === undefined || ["help", "--help", "-h"].includes(name)) {
    const about = args[0];
    if (about === undefined || !Object.hasOwn(commands, about)) return void process.stdout.write(HELP), name === undefined ? 2 : 0;
    [name, args] = [about, ["--help"]];
  }
  if (name === "--version" || name === "-v") return void process.stdout.write(VERSION + "\n"), 0;
  if (!Object.hasOwn(commands, name)) throw new UsageError("There is no command " + name + ". See them all: kookabox --help");
  const command = commands[name]!;
  const usage = "kookabox " + name + (command.use && " " + command.use);
  const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : command.command ? args.slice(0, command.words[1] + 1) : args;
  if (own.some((arg) => arg === "--help" || arg === "-h")) {
    process.stdout.write(command.does + ".\n\n  " + usage + "\n" + (command.help ? "\n" + command.help + "\n" : ""));
    return 0;
  }
  const call = readArgs(args, command.options ?? {}, command.command && command.words[1], command.command === "optional");
  const [least, most] = command.words;
  if (call.words.length < least || call.words.length > most || (command.command === true && call.command.length === 0)) throw new UsageError("Use it like this: " + usage);
  // A shell passes these on to the box, and where we only ask something, leaving at once is right.
  if (["run", "try", "cp", "create", "snapshot", "logs", "kill"].includes(name)) for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stopNow);
  return (await command.run({ ...call, signal: stop.signal })) ?? 0;
}

// `kookabox run demo -- cat big | head`: nobody reads on, so the command can end, and `try` still deletes its box.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => stop.abort());

const args = process.argv.slice(2);
/** `run` gives the command's exit code, so our own errors have one of their own there. */
const failed = args[0] === "run" || args[0] === "try" ? 125 : 1;
try {
  process.exitCode = await main(args);
} catch (err) {
  if (stop.signal.aborted) process.exitCode = 130;
  else if (err instanceof UsageError) {
    say(err.message);
    process.exitCode = failed === 125 ? 125 : 2;
  } else if (err instanceof KookaBoxError || err instanceof Problem || (err as NodeJS.ErrnoException)?.syscall) {
    const code = err instanceof KookaBoxError ? err.code : undefined;
    say((err as Error).message + (code === "unauthorized" ? " Sign in again: kookabox login" : code ? " (" + code + ")" : ""));
    process.exitCode = failed;
  } else {
    // A mistake of ours. Without the details, because they could have the key in them.
    say("Something went wrong in kookabox: " + (err instanceof Error ? err.name + ": " + err.message : "unknown") + ". Please tell hello@kookabox.dev.");
    process.exitCode = failed;
  }
}
