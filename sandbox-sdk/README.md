# @kookabox/sandbox-sdk

[KookaBox](https://kookabox.dev) as a provider for [Sandbox SDK](https://github.com/polishedsh/sandbox-sdk): the code you wrote for `@opencoredev/sandbox-sdk` runs in KookaBox's isolated Linux boxes.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this package: [sign up](https://app.kookabox.dev/sign-up), no card needed.

```bash
npm install @kookabox/sandbox-sdk @opencoredev/sandbox-sdk
```

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as `KOOKABOX_API_KEY`. Then:

```ts
import { createSandbox } from "@opencoredev/sandbox-sdk";
import { kookabox } from "@kookabox/sandbox-sdk";

const box = await createSandbox(kookabox(), { idleTimeoutMs: 5 * 60_000 });

await box.files.write("hello.py", "print(2 + 2)");
const result = await box.run("python3 hello.py");
console.log(result.stdout); // 4

await box.destroy();
```

It needs Node.js 22.12 or later, and Sandbox SDK 1.7 or a later 1.x.

## Options

`kookabox({ ... })` takes:

| Option | What it does |
|---|---|
| `apiKey` | Your key. Default: `KOOKABOX_API_KEY` |
| `baseUrl` | Another address of the API. Default: `KOOKABOX_API_URL`, or else `https://api.kookabox.dev` |
| `image` | The [image](https://docs.kookabox.dev/good-to-know/image-marketplace) of new sandboxes. Default: `base`, with Node.js, Python and git |
| `isolation` | `"microvm"` makes [Full Linux](https://docs.kookabox.dev/guides/light-or-full-linux) sandboxes, with a kernel of their own, where `sudo`, `apt` and Docker work. Default: `"gvisor"` |
| `privatePreviews` | `true` makes preview links private. `box.preview()` then gives the key in `headers` |

## What works

| Sandbox SDK | On KookaBox |
|---|---|
| Commands, files, background processes, git, previews | Yes |
| `pause`, `resume` | Yes. Programs go on where they were |
| `snapshot`, `deleteSnapshot`, and `from` with a snapshot | Yes |
| `size` | `small` is 1 vCPU and 2 GB, `medium` 2 vCPU and 4 GB, `large` 4 vCPU and 8 GB, or give your own numbers. Your account has [limits](https://docs.kookabox.dev/good-to-know/limits) |
| `network` | `all`, `none`, or `{ allow: ["api.example.com", "*.example.org"] }` |
| `idleTimeoutMs` | The sandbox falls asleep, and wakes at the next command. From 1 minute to 1 hour |
| `timeoutMs` | The sandbox is deleted after this time. At least 1 minute |
| `box.native` | The box of the [`kookabox`](https://docs.kookabox.dev/start/typescript-sdk) package |

## What doesn't

- `box.terminal()`, and building or deleting templates. For your own setup, save a snapshot and use it as `from`.
- Snapshots that expire. They stay until you delete them.
- Commands over 15 minutes. Use `box.start()` for those.
- Files over 100 MB, and reading or writing a file through a symlink.
- Secrets named `PATH`, `HOME` or `KOOKA_...`.

What KookaBox can't do throws a `SandboxError` with the code `unsupported`, or `invalid_argument`. It is never left out silently.

## Good to know

- **Calls are limited** to 120 a minute for your account, and Sandbox SDK makes several for some of its methods. When you reach the limit, this package waits until the next minute instead of failing. The time limit of a command goes on during the wait.
- **Keys are best effort.** Two programs that create a sandbox with the same new `key` at the same moment can get two sandboxes.
- **Preview links** show people a page first, which says that a KookaBox user made the app. The `headers` of `box.preview()` skip it.
- [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/sandbox-sdk/CHANGELOG.md).

## Tests

```bash
npm ci
npm test                                 # offline
KOOKABOX_API_KEY=... npm run test:live   # Sandbox SDK's own conformance suite and ours, with real boxes. About 4 minutes
```

The conformance suite runs with nothing under `unsupported`. `snapshotExpiry` is `"refused"`, because snapshots don't expire.

On Windows, `files.upload()` needs Windows' own `tar`. In Git Bash, another `tar` can come first, and then it fails with "Cannot connect to C:".

Questions and problems: [open an issue](https://github.com/kookabox/kookabox-sdk/issues) or email [hello@kookabox.dev](mailto:hello@kookabox.dev).
