# KookaBox in your terminal

Isolated Linux boxes for AI agents and code. This is the official command line tool.

> **KookaBox is a free preview, by invitation.** You need an API key to use this tool. Join the waitlist at [kookabox.dev](https://kookabox.dev).

## Start

```bash
npm install --global kookabox-cli
kookabox login
```

It needs Node.js 22 or newer. `login` opens the page where you make an API key, and asks you to paste it. The key is kept in a file in your home folder, `.kookabox/keys.json`. `kookabox logout` removes it.

```bash
kookabox create --name demo             # a new box
kookabox run demo -- npm test           # a command, with live output and its exit code
kookabox shell demo                     # a terminal in the box
kookabox cp ./site demo:site            # files and folders, both ways
kookabox open demo 3000                 # its web app, in your browser
kookabox stop demo                      # or start, or rm to delete it
```

A box is its name or its id. `kookabox --help` lists all commands, and `kookabox run --help` explains one.

## Try code that you don't trust

In the folder of the code:

```bash
kookabox try -- "npm install && npm test"
```

This makes a box, copies the folder into it, runs the command there and deletes the box. The code never runs on your computer. `.git`, `node_modules`, `.env` files and files that usually hold keys aren't copied, and it tells you what it left out. Look at that list: a key in another file is copied.

The code can use the internet. To stop that, add `--no-internet`, or name the websites: `--allow packages,api.example.com`. `packages` stands for the sites of npm, pip and apt.

## Commands

- **More than one word stays more than one argument.** For `&&`, `|` or `*`, put the whole command in quotes: `kookabox run demo -- "ls | wc -l"`.
- **A command may take up to 15 minutes.** For something longer, use `kookabox shell`, or give the box a start command: `kookabox create --start "npm start"`. `kookabox logs demo` shows its output.
- **Ctrl+C** stops the command in the box too.
- **Git Bash on Windows** changes paths that start with `/`. Put the command in quotes, or `MSYS_NO_PATHCONV=1` before it.

## Change a box

```bash
kookabox set demo --sleep 600 --start "npm start"    # sleep when nobody uses it, and what runs at each start
kookabox set demo --no-internet                      # or --allow api.example.com, or --internet
kookabox set demo --private                          # only people with the full link can open its web apps
kookabox set demo --secret OPENAI_API_KEY            # from an environment variable of yours
kookabox set demo --sleep off                        # take a setting away
```

Only what you name changes. `create` takes the same settings, and `kookabox set --help` lists them all. `kookabox pause demo` freezes a box with its programs in memory, and `kookabox resume demo` goes on.

## Copy files

A place in a box is its name, `:` and a path. A path that doesn't start with `/` is under `/workspace`.

```bash
kookabox cp notes.txt demo:             # into /workspace
kookabox cp ./site demo:site            # the folder, with this name in the box
kookabox cp demo:out/report.pdf .       # back to this folder
```

The last word is the new name. End it with `/` to copy into that folder instead. Files that are there already are replaced.

## Snapshots

```bash
kookabox snapshot demo --name tools     # save the box
kookabox create --snapshot tools        # a new box from it
kookabox snapshots                      # list them, or: kookabox snapshots rm tools
```

## Scripts, CI and coding agents

- Set `KOOKABOX_API_KEY` instead of signing in.
- `--json` prints JSON: with `ls`, `create`, `run`, `try`, `snapshot`, `snapshots`, `images` and `balance`.
- `create` and `snapshot` print only the id when a program reads the output: `BOX=$(kookabox create)`.
- `rm` needs `--yes`.
- To give a box a secret, set it as an environment variable and name it: `kookabox create --secret OPENAI_API_KEY`.

| Exit code | What it means |
|---|---|
| 0 | It worked |
| 1 | It didn't. The message says why |
| 2 | Something was typed wrong |
| 124, 125, 130 | Only `run` and `try`: it took too long, it couldn't be run, you stopped it. Any other code is the command's own |

## Good to know

- To use KookaBox from your own code, there are SDKs for [TypeScript](https://www.npmjs.com/package/kookabox) and [Python](https://pypi.org/project/kookabox/).
- Version 0: names may still change.
- Questions and problems: [open an issue](https://github.com/kookabox/kookabox-sdk/issues), or email hello@kookabox.dev. Security problems: security@kookabox.dev.
