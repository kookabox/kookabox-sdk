import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";

/** Works like a coding agent, without a model: reads its prompt, changes a file and commits it. */
const agent: AgentProvider = {
  name: "stand-in",
  env: {},
  captureSessions: false,
  buildPrintCommand: ({ prompt }) => ({
    command: `grep -q "make the file" && printf "made by the agent" > made.txt && git add made.txt && git commit -qm "by the agent" && echo "done <promise>COMPLETE</promise>"`,
    stdin: prompt,
  }),
  parseStreamLine: (line) => [{ type: "text", text: line }, { type: "result", result: line }],
};

export const run = (sandbox: Sandbox) => sandbox.run({ agent, prompt: "Please make the file." });
