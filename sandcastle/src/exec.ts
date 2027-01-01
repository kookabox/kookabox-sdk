import { randomUUID } from "node:crypto";
import type { ExecResult, IsolatedSandboxHandle } from "@ai-hero/sandcastle";
import { KookaBoxError, type Box, type Program } from "kookabox";

type Exec = IsolatedSandboxHandle["exec"];
type ExecOptions = NonNullable<Parameters<Exec>[1]>;

/** The longest that one plain command can take on KookaBox. */
const LONGEST_SECONDS = 900;
/** How much of a streamed command's output is kept for its result, as with Sandcastle's own providers. `onLine` gets all of it. */
const KEPT = 64 * 1024;
/** On every process of one command, so that an abort finds them all. */
const MARK = "SANDCASTLE_KOOKABOX_RUN";

/** Cuts text into lines, and keeps the end of it. */
class Lines {
  #rest = "";
  #tail = "";

  constructor(readonly onLine?: (line: string) => void) {}

  add(text: string): void {
    if (!this.onLine) return void (this.#tail += text);
    this.#tail = (this.#tail + text).slice(-KEPT);
    const lines = (this.#rest + text).split("\n");
    this.#rest = lines.pop()!;
    for (const line of lines) this.onLine(line);
  }

  end(): string {
    if (this.#rest) this.onLine?.(this.#rest);
    this.#rest = "";
    return this.#tail;
  }
}

async function give(program: Program, stdin: string): Promise<void> {
  try {
    if (stdin) await program.write(stdin);
    await program.closeInput();
  } catch (error) {
    // A command may end before it has read all of its input. That is its own business.
    if ((await program.refresh()).status !== "ended") throw error;
  }
}

/** Agents work for longer than one plain command may, so they run as a program in the background, and we follow its output. */
async function follow(program: Program, { onLine, stdin, signal }: ExecOptions): Promise<ExecResult> {
  const stdout = new Lines(onLine);
  let stderr = "";
  const read = async () => {
    for await (const part of program.output({ signal })) {
      if (part.skipped > 0 && !onLine) throw new Error(`kookabox(): ${part.skipped} bytes of output were lost`);
      if (part.stream === "stdout") stdout.add(part.text);
      else stderr = onLine ? (stderr + part.text).slice(-KEPT) : stderr + part.text;
    }
  };
  await Promise.all([read(), stdin === undefined ? undefined : give(program, stdin)]);
  await program.wait({ signal });
  if (program.endedBy === "box") throw new Error("kookabox(): the box stopped while the command ran");
  // Without an exit code it was ended by a signal.
  return { stdout: stdout.end(), stderr, exitCode: program.exitCode ?? 137 };
}

/** Ends a command with everything it started, also what has left its process group: agents run their tools like that. */
async function end(box: Box, program: Program, mark: string, user: "root" | undefined): Promise<void> {
  await program.stop("KILL");
  const left = `left() { for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' <"$f" 2>/dev/null | grep -qxF ${MARK}=${mark} && f=\${f%/environ} && echo "\${f#/proc/}"; done; }`;
  await box.run(`${left}\nfor i in 1 2 3 4 5 6 7 8 9 10; do l=$(left); [ -z "$l" ] && exit 0; kill -KILL $l 2>/dev/null; sleep 0.2; done; exit 1`, { user, timeoutSeconds: 60 });
}

export function makeExec(box: Box, defaults: { cwd: string; env: Record<string, string> }): Exec {
  return async (command, options = {}) => {
    const { onLine, stdin, signal, sudo } = options;
    signal?.throwIfAborted();
    const how = { cwd: options.cwd ?? defaults.cwd, env: defaults.env, user: sudo ? ("root" as const) : undefined };

    if (!onLine && stdin === undefined && !signal) {
      const result = await box.run(command, { ...how, timeoutSeconds: LONGEST_SECONDS });
      if (result.timedOut) throw new Error(`kookabox(): the command ran for more than ${LONGEST_SECONDS / 60} minutes and was stopped`);
      if (result.truncated) throw new Error("kookabox(): the command printed more than fits in one answer");
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    }

    // Without the signal: an aborted start could leave a program behind that nobody knows of.
    const mark = randomUUID();
    const program = await box.programs.start(command, { ...how, env: { ...how.env, [MARK]: mark }, stdin: stdin !== undefined });
    try {
      signal?.throwIfAborted();
      return await follow(program, options);
    } catch (error) {
      // Aborted, or its output can't be read any more: end it, with everything it started.
      await end(box, program, mark, how.user).catch((why: unknown) => {
        if (!(why instanceof KookaBoxError)) throw why;
      });
      signal?.throwIfAborted();
      throw error;
    }
  };
}
