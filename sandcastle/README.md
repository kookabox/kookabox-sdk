# @kookabox/sandcastle

[KookaBox](https://kookabox.dev) as a sandbox provider for [Sandcastle](https://github.com/mattpocock/sandcastle): your coding agents work in an isolated Linux box in the cloud, and their commits come back to your repo.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this package: [sign up](https://app.kookabox.dev/sign-up), no card needed.

```bash
npm install --save-dev @kookabox/sandcastle @ai-hero/sandcastle
```

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as `KOOKABOX_API_KEY` in your shell. Don't put it in `.sandcastle/.env`: the agent gets everything in that file. Then:

```ts
import { claudeCode, run } from "@ai-hero/sandcastle";
import { kookabox } from "@kookabox/sandcastle";

await run({
  agent: claudeCode("opus"),
  sandbox: kookabox({
    packages: { npm: ["@anthropic-ai/claude-code"] },
    memoryMb: 2048,
  }),
  promptFile: "./.sandcastle/prompt.md",
});
```

Each sandbox is a new box. Your repo goes to `/workspace/repo`, and the box is deleted when Sandcastle closes the sandbox.

For Codex, OpenCode or Pi, use `image: "coding-agents"` instead of `packages`: they are installed there.

## Keep your API key away from the agent

An agent that reads a bad web page can be talked into sending your keys somewhere. With `protectedSites` it can use a key, but not read it:

```ts
kookabox({
  packages: { npm: ["@anthropic-ai/claude-code"] },
  protectedSites: { ANTHROPIC_API_KEY: ["api.anthropic.com"] },
});
```

The value still comes from `.sandcastle/.env` or `env`. In the box there is only a stand-in, and KookaBox puts the real key in on the way to the sites you name. Name only sites you trust. [How protected secrets work](https://docs.kookabox.dev/guides/secrets).

## Options

`kookabox({ ... })` takes:

| Option | What it does |
|---|---|
| `apiKey` | Your key. Default: `KOOKABOX_API_KEY` |
| `baseUrl` | Another address of the API. Default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev` |
| `env` | Environment variables for every command, next to those from `.sandcastle/.env` and the agent |
| `protectedSites` | Variables the agent can use but not read, and the sites each may go to |
| `image` | The [image](https://docs.kookabox.dev/good-to-know/image-marketplace) to start from. Default: `base`, with Node.js, Python and git |
| `snapshot` | Start from a [snapshot](https://docs.kookabox.dev/guides/snapshots) of a box you set up yourself, instead of an image |
| `packages` | Packages to install before the agent starts: `{ npm: [...], pip: [...] }` |
| `isolation` | `"microvm"` makes a [Full Linux](https://docs.kookabox.dev/guides/light-or-full-linux) box, with a kernel of its own, where `sudo`, `apt` and Docker work. Default: `"gvisor"` |
| `cpu`, `memoryMb`, `diskMb` | The size. Default: 1 vCPU, 1 GB of memory and 2 GB of disk. Your account has [limits](https://docs.kookabox.dev/good-to-know/limits) |
| `network` | The websites the box can reach, such as `{ mode: "list", allow: ["api.anthropic.com", "packages"] }` |
| `timeoutSeconds` | The box is deleted after this long, also when your own program is gone. Default: 24 hours |
| `sleepAfterSeconds` | The box sleeps after this long without work. Waiting for a model isn't work, so keep it long. Default: 1 hour |

## Good to know

- **Agents can work for hours.** Only commands that Sandcastle runs without reading along, such as its git commands, have a limit of 15 minutes.
- **Big repos** go in with their whole history, in pieces. Give the box enough `diskMb`. One file on the way back can have up to 100 MB.
- **`sudo: true` in a hook** runs as root. In a Light box, `apt` still doesn't work.
- **Calls are limited** to 120 a minute for your account. When you reach the limit, this package waits instead of failing.
- **`interactive()`** doesn't work in a box. `run()` and `createSandbox()` do.
- [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/sandcastle/CHANGELOG.md).

## Tests

```bash
npm ci
npm test                                 # offline
KOOKABOX_API_KEY=... npm run test:live   # the whole way with Sandcastle and a real box. About 1 minute
```

Questions and problems: [open an issue](https://github.com/kookabox/kookabox-sdk/issues) or email [hello@kookabox.dev](mailto:hello@kookabox.dev).
