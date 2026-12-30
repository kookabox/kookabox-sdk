import { UsageError } from "./ui.js";

/** `flag` takes no value. A `list` can be given more than once, or with commas. `each` too, but a comma is part of its value. */
export type Kind = "flag" | "text" | "number" | "list" | "each";
export type Options = Record<string, Kind>;
export type Values = { flag: Set<string>; text: Record<string, string>; number: Record<string, number>; list: Record<string, string[]> };

/**
 * Reads options and words. With `commandAfter`, everything after so many words is a command for the box, and isn't read: `run demo npm test --all`.
 * `--` says so too, but it can't be needed: PowerShell takes it away. With `anything`, that rest may start with an option.
 */
export function readArgs(args: string[], options: Options, commandAfter = Infinity, anything = false): Values & { words: string[]; command: string[] } {
  const values: Values = { flag: new Set(), text: {}, number: {}, list: {} };
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      const rest = args.slice(i + 1);
      return commandAfter === Infinity ? { ...values, words: [...words, ...rest], command: [] } : { ...values, words, command: rest };
    }
    if (anything && words.length >= commandAfter) return { ...values, words, command: args.slice(i) };
    if (!arg.startsWith("-") || arg === "-") {
      if (words.length >= commandAfter) return { ...values, words, command: args.slice(i) };
      words.push(arg);
      continue;
    }
    const [, name, inline] = /^--([a-z-]+)(?:=([^]*))?$/.exec(arg === "-y" ? "--yes" : arg) ?? [];
    const kind = name !== undefined && Object.hasOwn(options, name) ? options[name] : undefined;
    if (!name || !kind) throw new UsageError("Unknown option: " + arg);
    if (kind === "flag") {
      if (inline !== undefined) throw new UsageError("--" + name + " takes no value.");
      values.flag.add(name);
      continue;
    }
    const value = inline ?? args[++i];
    if (value === undefined) throw new UsageError("--" + name + " needs a value.");
    if (kind === "text") values.text[name] = value;
    if (kind === "list") (values.list[name] ??= []).push(...value.split(",").map((v) => v.trim()).filter(Boolean));
    if (kind === "each") (values.list[name] ??= []).push(value);
    if (kind === "number") {
      if (!/^\d+(\.\d+)?$/.test(value)) throw new UsageError("--" + name + " needs a number, not \"" + value + "\".");
      values.number[name] = Number(value);
    }
  }
  return { ...values, words, command: [] };
}

/** One word is a line for the shell, as it is. More words are a program and its arguments: each stays one argument. */
export const commandLine = (command: string[]): string => (command.length === 1 ? command[0]! : command.map(quoted).join(" "));

export const quoted = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'");
