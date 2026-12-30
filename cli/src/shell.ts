import { socketAddress } from "./account.js";
import { Problem, say, UsageError } from "./ui.js";

/** What a program that was cut off may have left on: full screen, a hidden cursor, the mouse, colours. */
const BACK_TO_NORMAL = "\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[0m\r\n";

/** A terminal in the box, until it ends. */
export async function shell(boxId: string): Promise<number> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new UsageError("A shell needs a terminal. For one command, use: kookabox run <box> -- <command>");
  const socket = new WebSocket(await socketAddress(boxId, "shell"));
  socket.binaryType = "arraybuffer";
  const resize = () => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: "resize", cols: stdout.columns, rows: stdout.rows }));
  const type = (keys: Buffer) => void (socket.readyState === WebSocket.OPEN && socket.send(new Uint8Array(keys)));
  const normal = () => void stdin.setRawMode(false);
  let opened = false, ended: string | undefined, problem: string | undefined;
  try {
    await new Promise<void>((resolve) => {
      socket.onopen = () => {
        opened = true;
        process.on("exit", normal);
        stdin.setRawMode(true); // From here on Ctrl+C goes to the box.
        stdin.on("data", type).resume();
        stdout.on("resize", resize);
        resize();
      };
      socket.onmessage = ({ data }: MessageEvent) => {
        if (typeof data !== "string") return void stdout.write(new Uint8Array(data as ArrayBuffer));
        const message = JSON.parse(data) as { type?: string; reason?: string; message?: string };
        if (message.type === "exit") ended = message.reason ?? "";
        if (message.type === "error") problem = message.message;
      };
      socket.onclose = () => resolve();
      socket.onerror = () => {}; // "close" always follows
    });
  } finally {
    stdout.off("resize", resize);
    stdin.off("data", type).pause();
    process.off("exit", normal);
    normal();
  }
  if (!opened) throw new Problem("Couldn't open a shell in the box.");
  if (ended === undefined || ended === "idle" || ended === "time limit") stdout.write(BACK_TO_NORMAL);
  if (problem) throw new Problem(problem);
  if (ended === undefined) throw new Problem("The connection to the box was lost.");
  if (ended === "idle") say("Closed after 30 minutes without input.");
  if (ended === "time limit") say("Closed after 4 hours.");
  return 0;
}
