<p align="center">
  <a href="https://kookabox.dev"><img src=".github/assets/cover.png" alt="KookaBox. Box the chaos. Free the agent. Isolated Linux sandboxes for AI agents." width="100%"></a>
</p>

<h1 align="center">KookaBox SDKs and command line tool</h1>

<p align="center">
  Run code you don't trust in an isolated Linux sandbox in the cloud, not on your computer.<br>
  From TypeScript, Python, your terminal, or any language that can send a web request.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/kookabox"><img src="https://img.shields.io/npm/v/kookabox?label=npm&color=872a91" alt="npm version"></a>
  <a href="https://pypi.org/project/kookabox/"><img src="https://img.shields.io/pypi/v/kookabox?label=PyPI&color=872a91" alt="PyPI version"></a>
  <a href="https://www.npmjs.com/package/kookabox-cli"><img src="https://img.shields.io/npm/v/kookabox-cli?label=CLI&color=872a91" alt="Command line tool version"></a>
  <a href="https://github.com/kookabox/kookabox-sdk/actions/workflows/test.yml"><img src="https://github.com/kookabox/kookabox-sdk/actions/workflows/test.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-872a91" alt="MIT licence"></a>
</p>

<p align="center">
  <a href="https://docs.kookabox.dev"><b>Docs</b></a> ·
  <a href="https://docs.kookabox.dev/start/quickstart"><b>Quickstart</b></a> ·
  <a href="https://app.kookabox.dev/sign-up"><b>Sign up</b></a> ·
  <a href="https://kookabox.dev/compare/"><b>Compare</b></a> ·
  <a href="https://docs.kookabox.dev/good-to-know/whats-new"><b>What's new</b></a>
</p>

> **KookaBox is a free preview (beta), open to everyone.** [Sign up](https://app.kookabox.dev/sign-up), no card needed.

**On this page:** [Packages](#packages) · [Quick start](#quick-start) · [What you can do](#what-you-can-do) · [Images](#images) · [AI agents and MCP](#ai-agents-and-mcp) · [Any other language](#any-other-language) · [Help](#help)

## Why a box?

AI agents write code and install packages that nobody has read. In a box, that code can't reach your files, your network or your other boxes.

- **Isolated.** A kernel stands between the code and the machine it runs on: [gVisor](https://gvisor.dev) in a Light box, a microVM in a Full Linux box. [How isolation works](https://docs.kookabox.dev/good-to-know/isolation).
- **A real Linux machine.** Ubuntu with Node.js, Python, git and a C/C++ compiler. Full Linux boxes also have `sudo`, `apt` and Docker.
- **You set the limits.** Choose which websites a box can reach, and give it API keys that its code can use but not read.
- **Results you can open.** Every web app in a box gets a link, public or private.
- **Nothing to clean up.** Delete the box and everything in it is gone. Or save it, and start new ones from it.

## Packages

| For | Install | Needs at least | Guide |
|---|---|---|---|
| **TypeScript and JavaScript** | `npm install kookabox` | Node.js 22.12 or Bun | [typescript](typescript) |
| **Python**, sync and async | `pip install kookabox` | Python 3.10 | [python](python) |
| **Your terminal**, scripts and CI | `npm install --global kookabox-cli` | Node.js 22.12 | [cli](cli) |
| [**LangChain Deep Agents**](https://docs.langchain.com/oss/python/deepagents/overview) | `pip install langchain-kookabox` | Python 3.11 | [langchain](langchain) |
| [**Sandbox SDK**](https://github.com/polishedsh/sandbox-sdk) | `npm install @kookabox/sandbox-sdk @opencoredev/sandbox-sdk` | Node.js 22.12 | [sandbox-sdk](sandbox-sdk) |
| [**Sandcastle**](https://github.com/mattpocock/sandcastle) | `npm install --save-dev @kookabox/sandcastle @ai-hero/sandcastle` | Node.js 22 | [sandcastle](sandcastle) |

Go, Ruby, Java, PHP or something else? Use [the API](#any-other-language).

## Quick start

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as an environment variable:

```bash
export KOOKABOX_API_KEY="kb_live_..."
```

### TypeScript

```ts
import { KookaBox } from "kookabox";

const kooka = new KookaBox(); // reads KOOKABOX_API_KEY
const box = await kooka.boxes.create({ name: "demo" });

await box.files.write("/workspace/hello.py", "print(2 + 2)");
const result = await box.run("python3 hello.py");
console.log(result.stdout, result.exitCode); // 4, and 0

await box.delete();
```

### Python

```python
from kookabox import KookaBox

kooka = KookaBox()  # reads KOOKABOX_API_KEY
box = kooka.boxes.create(name="demo")

box.files.write("/workspace/hello.py", "print(2 + 2)")
result = box.run("python3 hello.py")
print(result.stdout, result.exit_code)  # 4, and 0

box.delete()
```

`AsyncKookaBox` has the same methods, with `await`:

```python
import asyncio
from kookabox import AsyncKookaBox

async def main():
    async with AsyncKookaBox() as kooka:
        box = await kooka.boxes.create(name="demo")
        one, two = await asyncio.gather(box.run("echo one"), box.run("echo two"))
        print(one.stdout, two.stdout)
        await box.delete()

asyncio.run(main())
```

### Command line

```bash
kookabox create --name demo
kookabox run demo -- python3 --version
kookabox shell demo        # a terminal in the box
kookabox rm demo
```

Have a folder of code that you don't trust? This copies it into a new box, runs the command there and deletes the box:

```bash
kookabox try -- "npm install && npm test"
```

## What you can do

Each example goes on from a `kooka` and a `box` as above. Open the language you use.

### See output while a command runs

A command is stopped after 60 seconds, unless you give it more time, up to 15 minutes. One that fails doesn't throw: look at the exit code.

<details open>
<summary><b>TypeScript</b></summary>

```ts
const tests = await box.run("npm test", {
  timeoutSeconds: 600,
  onStdout: (text) => { process.stdout.write(text); },
  onStderr: (text) => { process.stderr.write(text); },
});
if (tests.exitCode !== 0) console.log("The tests failed");
```

</details>
<details>
<summary><b>Python</b></summary>

```python
tests = box.run(
    "npm test",
    timeout_seconds=600,
    on_stdout=lambda text: print(text, end=""),
    on_stderr=lambda text: print(text, end=""),
)
if tests.exit_code != 0:
    print("The tests failed")
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox run demo -- npm test    # live output, and the command's own exit code
```

</details>

### Start a web app and share its link

Start it in the background, listening on `0.0.0.0`. Anyone with the link can open it, unless you make the links private.

<details open>
<summary><b>TypeScript</b></summary>

```ts
await box.files.write("/workspace/site/index.html", "<h1>Hello</h1>");
await box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site");
await box.setPrivatePreviews(true); // leave this out for a public link
console.log(box.previewUrl(8000));
```

</details>
<details>
<summary><b>Python</b></summary>

```python
box.files.write("/workspace/site/index.html", "<h1>Hello</h1>")
box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site")
box.set_private_previews(True)  # leave this out for a public link
print(box.preview_url(8000))
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox cp ./site demo:site
kookabox run demo --background -- python3 -m http.server 8000 --bind 0.0.0.0 --directory site
kookabox set demo --private    # leave this out for a public link
kookabox open demo 8000
```

</details>

### Choose which websites a box can reach

`packages` stands for the sites of npm, pip and apt. You can also block every website. [What it can't do](https://docs.kookabox.dev/guides/limit-connections).

<details open>
<summary><b>TypeScript</b></summary>

```ts
await box.setNetwork({ mode: "list", allow: ["api.example.com", "packages"] });
console.log((await box.getNetwork()).refused); // what it asked for and couldn't reach
```

</details>
<details>
<summary><b>Python</b></summary>

```python
box.set_network("list", ["api.example.com", "packages"])
print(box.get_network().refused)  # what it asked for and couldn't reach
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox set demo --allow api.example.com,packages
kookabox set demo --no-internet
kookabox show demo             # also what it asked for and couldn't reach
```

</details>

### Give it an API key that its code can't read

Programs in the box get a stand-in. The real key is put in on the way to the sites you name, and works nowhere else. [How protected secrets work](https://docs.kookabox.dev/guides/secrets#protect-a-secret).

<details open>
<summary><b>TypeScript</b></summary>

```ts
const agentBox = await kooka.boxes.create({
  secrets: { OPENAI_API_KEY: process.env.OPENAI_API_KEY! },
  protectedSites: { OPENAI_API_KEY: ["api.openai.com"] },
});
```

</details>
<details>
<summary><b>Python</b></summary>

```python
import os

agent_box = kooka.boxes.create(
    secrets={"OPENAI_API_KEY": os.environ["OPENAI_API_KEY"]},
    protected_sites={"OPENAI_API_KEY": ["api.openai.com"]},
)
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox create --secret OPENAI_API_KEY --protect OPENAI_API_KEY=api.openai.com
```

</details>

### Set up once, start many

Copy a box, or save it as a snapshot and start new boxes from that. Secrets aren't saved. [More about snapshots](https://docs.kookabox.dev/guides/snapshots).

<details open>
<summary><b>TypeScript</b></summary>

```ts
const twin = await box.copy({ name: "experiment" });

const snapshot = await box.saveSnapshot({ name: "tools" });
await snapshot.wait();
const another = await kooka.boxes.create({ snapshot: snapshot.id });
```

</details>
<details>
<summary><b>Python</b></summary>

```python
twin = box.copy(name="experiment")

snapshot = box.save_snapshot(name="tools")
snapshot.wait()
another = kooka.boxes.create(snapshot=snapshot.id)
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox copy demo --name experiment

kookabox snapshot demo --name tools
kookabox create --snapshot tools
```

</details>

### Use Docker, sudo and apt

Make a Full Linux box. It has a Linux kernel of its own. [Light or Full Linux?](https://docs.kookabox.dev/guides/light-or-full-linux)

<details open>
<summary><b>TypeScript</b></summary>

```ts
const linux = await kooka.boxes.create({ isolation: "microvm", diskMb: 4096 });
await linux.run("start-docker", { timeoutSeconds: 600 }); // the first time, this installs Docker
await linux.run("docker run --rm hello-world");
```

</details>
<details>
<summary><b>Python</b></summary>

```python
linux = kooka.boxes.create(isolation="microvm", disk_mb=4096)
linux.run("start-docker", timeout_seconds=600)  # the first time, this installs Docker
linux.run("docker run --rm hello-world")
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox create --name linux --full-linux --disk 4096
kookabox run linux -- start-docker    # the first time, this installs Docker
kookabox run linux -- docker run --rm hello-world
```

</details>

### Pause it, or let it sleep

A paused or sleeping box keeps its files, and usually its programs go on where they were. A sleeping box wakes at the next command.

<details open>
<summary><b>TypeScript</b></summary>

```ts
await box.setSleep(600); // after 10 minutes without use
await box.pause();
await box.resume();
```

</details>
<details>
<summary><b>Python</b></summary>

```python
box.set_sleep(600)  # after 10 minutes without use
box.pause()
box.resume()
```

</details>
<details>
<summary><b>Command line</b></summary>

```bash
kookabox set demo --sleep 600    # after 10 minutes without use
kookabox pause demo
kookabox resume demo
```

</details>

**There is more:** [npm and pip packages from the start](https://docs.kookabox.dev/guides/install-packages), [apps that keep running](https://docs.kookabox.dev/guides/keep-an-app-running), [SSH and VS Code](https://docs.kookabox.dev/guides/ssh), [your own domain](https://docs.kookabox.dev/guides/custom-domains), [teams](https://docs.kookabox.dev/guides/work-in-a-team).

## Images

A box starts from an image. Without one, you get `base`.

| Image | What it's for |
|---|---|
| `base` | Node.js, Python, git and a C/C++ compiler. A good start for anything |
| `browser` | Playwright and Chromium: open pages, take screenshots, run browser tests |
| `coding-agents` | Codex, OpenCode, Pi and Grok, ready to write and run code |
| `data` | pandas, NumPy, matplotlib, scikit-learn and Jupyter |
| `desktop` | A live screen with Chromium that you and your agent share |

Choose one with `image: "browser"` in TypeScript, `image="browser"` in Python or `--image browser` in the terminal. [Versions and details](https://docs.kookabox.dev/good-to-know/image-marketplace).

## AI agents and MCP

No code needed: connect Claude, ChatGPT, Codex, Cursor, VS Code or another app to our MCP server, and its agent can make and use boxes by itself.

```
https://mcp.kookabox.dev
```

In Claude Code:

```bash
claude mcp add --transport http --scope user kookabox https://mcp.kookabox.dev
```

[Set up your app](https://docs.kookabox.dev/mcp/setup) · [All tools](https://docs.kookabox.dev/mcp/tools)

Building an agent of your own? Use [LangChain Deep Agents](langchain), [Sandbox SDK](sandbox-sdk) or [Sandcastle](sandcastle) with KookaBox, or call an SDK from your own tools.

## Any other language

Everything above is also a plain HTTP API with JSON. With `curl`:

```bash
# Make a box. The answer has its id.
curl -X POST https://api.kookabox.dev/v1/boxes \
  -H "Authorization: Bearer $KOOKABOX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "demo"}'

export BOX="a1b2c3d4e5f6"

# Run a command in it.
curl -X POST https://api.kookabox.dev/v1/boxes/$BOX/exec \
  -H "Authorization: Bearer $KOOKABOX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command": "python3 --version"}'

# Delete it.
curl -X DELETE https://api.kookabox.dev/v1/boxes/$BOX \
  -H "Authorization: Bearer $KOOKABOX_API_KEY"
```

[`openapi.json`](openapi.json) describes the whole API, and many tools can make a client for your language from it. It is a copy of [the published one](https://docs.kookabox.dev/openapi.json), and our tests fail when an SDK lacks something that is in it.

## Help

- **Questions and problems:** [open an issue](https://github.com/kookabox/kookabox-sdk/issues), or email [hello@kookabox.dev](mailto:hello@kookabox.dev).
- **An error you don't know:** [all error codes](https://docs.kookabox.dev/good-to-know/errors).
- **Security problems:** [security@kookabox.dev](mailto:security@kookabox.dev), not an issue. See [SECURITY.md](SECURITY.md).
- **What changed:** [TypeScript](typescript/CHANGELOG.md), [Python](python/CHANGELOG.md), [command line](cli/CHANGELOG.md), [LangChain](langchain/CHANGELOG.md), [Sandbox SDK](sandbox-sdk/CHANGELOG.md), [Sandcastle](sandcastle/CHANGELOG.md). These are version 0: names may still change.

[MIT licence](LICENSE)
