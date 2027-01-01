/** KookaBox (https://kookabox.dev) as a sandbox provider for Sandcastle. */
import { createIsolatedSandboxProvider, type IsolatedSandboxHandle, type IsolatedSandboxProvider } from "@ai-hero/sandcastle";
import { KookaBox, KookaBoxError, type Box, type NetworkOptions } from "kookabox";
import { makeExec } from "./exec.js";
import { patientFetch } from "./fetch.js";
import { copyFileOut, copyIn } from "./files.js";

export interface KookaboxOptions {
  /** Default: `KOOKABOX_API_KEY`. */
  apiKey?: string;
  /** Default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev`. */
  baseUrl?: string;
  /** Environment variables for every command. Sandcastle adds `.sandcastle/.env` and the agent's own to them. */
  env?: Record<string, string>;
  /**
   * Variables that the agent may use but not read: the sites each may go to, such as `{ ANTHROPIC_API_KEY: ["api.anthropic.com"] }`. The box
   * gets a stand-in, and the real value is put in on the way to those sites. Name only sites you trust.
   */
  protectedSites?: Record<string, string[]>;
  /** What the box starts from. Default: `base`, with Node.js, Python and git. `coding-agents` also has Codex, OpenCode and Pi. */
  image?: string;
  /** Start from a snapshot of a box you set up yourself, instead of an image. */
  snapshot?: string;
  /** Packages to install before the agent starts, such as `{ npm: ["@anthropic-ai/claude-code"] }`. */
  packages?: { npm?: string[]; pip?: string[] };
  /** `gvisor` is the default. `microvm` is a Full Linux box with a kernel of its own, where `sudo`, `apt` and Docker work. */
  isolation?: "gvisor" | "microvm";
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  /** Limit which websites the box can reach. */
  network?: NetworkOptions;
  /** The box is deleted after this long, also when your own program is gone. Default: 24 hours. */
  timeoutSeconds?: number;
  /** The box sleeps after this long without work. Waiting for a model isn't work, so keep it long. Default: 1 hour. */
  sleepAfterSeconds?: number;
}

const WORKTREE = "/workspace/repo";

async function remove(box: Box): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await box.delete();
    } catch (error) {
      if (!(error instanceof KookaBoxError) || error.code === "not_found") return;
      if (tries >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * tries));
    }
  }
}

/** Runs each Sandcastle sandbox in a new KookaBox box, and deletes the box when Sandcastle closes it. */
export const kookabox = (options: KookaboxOptions = {}): IsolatedSandboxProvider => {
  const { apiKey, baseUrl, env, protectedSites = {}, timeoutSeconds = 86_400, sleepAfterSeconds = 3600, ...size } = options;
  return createIsolatedSandboxProvider({
    name: "kookabox",
    env,
    create: async ({ env: all }): Promise<IsolatedSandboxHandle> => {
      const missing = Object.keys(protectedSites).filter((name) => !all[name]);
      if (missing.length > 0) throw new Error(`kookabox(): protectedSites names ${missing.join(", ")}, but no such variable is set.`);
      const isProtected = ([name]: [string, string]) => name in protectedSites;
      const secrets = Object.entries(all).filter(isProtected);
      // The others go along with each command, so KookaBox never stores them.
      const plain = Object.fromEntries(Object.entries(all).filter((entry) => !isProtected(entry)));

      const box = await new KookaBox({ apiKey: apiKey || undefined, baseUrl, fetch: patientFetch }).boxes.create({
        ...size,
        name: "sandcastle",
        timeoutSeconds,
        onTimeout: "delete",
        sleepAfterSeconds,
        ...(secrets.length > 0 ? { secrets: Object.fromEntries(secrets), protectedSites } : {}),
      });
      try {
        if (size.packages) await box.waitForPackages();
        const exec = makeExec(box, { cwd: WORKTREE, env: plain });
        const made = await exec(`mkdir -p ${WORKTREE}`, { cwd: "/workspace" });
        if (made.exitCode !== 0) throw new Error(`kookabox(): could not create ${WORKTREE}: ${made.stderr.trim()}`);
        return {
          worktreePath: WORKTREE,
          sandboxId: box.id,
          exec,
          copyIn: (hostPath, sandboxPath) => copyIn(box, hostPath, sandboxPath),
          copyFileOut: (sandboxPath, hostPath) => copyFileOut(box, sandboxPath, hostPath),
          close: () => remove(box),
        };
      } catch (error) {
        // Nobody else knows of this box yet.
        await remove(box).catch(() => undefined);
        throw error;
      }
    },
  });
};
