# KookaBox in your terminal

Isolated Linux boxes for AI agents and code. This is the official command line tool.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this tool: [sign up](https://app.kookabox.dev/sign-up), no card needed.

## Start

```bash
npm install --global kookabox-cli
kookabox login
```

It needs Node.js 22 or newer. `login` opens the page where you make an API key, and asks you to paste it. The key is kept in a file in your home folder, `.kookabox/keys.json`. `kookabox logout` removes it.

In more than one team? A key belongs to one of them. Run `kookabox login` once for each, then `kookabox account` lists them and `kookabox account "Wattle Salon"` switches.

```bash
kookabox create --name demo             # a new box
kookabox create --repo octocat/Hello-World   # or one with a public GitHub repo in it
kookabox create --full-linux           # or one where sudo, apt and Docker work
kookabox run demo -- npm test           # a command, with live output and its exit code
kookabox shell demo                     # a terminal in the box
kookabox ssh demo                       # the same with SSH: also for scp, rsync and VS Code
kookabox copy demo --name experiment    # a second box like it
kookabox cp ./site demo:site            # files and folders, both ways
kookabox open demo 3000                 # its web app, in your browser
kookabox stop demo                      # or start, or rm to delete it
```

A box is its name or its id. See [all commands](https://docs.kookabox.dev/start/command-line/commands) and their options, or use `kookabox --help` and `kookabox run --help`.

## Try code that you don't trust

In the folder of the code:

```bash
kookabox try -- "npm install && npm test"
```

This makes a box, copies the folder into it, runs the command there and deletes the box. The code never runs on your computer. `.git`, `node_modules`, `.env` files and files that usually hold keys aren't copied, and it tells you what it left out. Look at that list: a key in another file is copied.

The code can use the internet. To stop that, add `--no-internet`, or name the websites: `--allow packages,api.example.com`. `packages` stands for the sites of npm, pip and apt.

## Commands

- **More than one word stays more than one argument.** For `&&`, `|` or `*`, put the whole command in quotes: `kookabox run demo -- "ls | wc -l"`.
- **It runs in `/workspace`.** `--cwd app` is for another folder.
- **`--env PORT=3000`** gives it an environment variable, for this command only. `--env TOKEN` passes on your own value of `TOKEN`, so that it doesn't end up in your terminal's history.
- **A command may take up to 15 minutes.** For something longer, leave it running in the background.
- **Ctrl+C** stops the command in the box too.
- **Git Bash on Windows** changes paths that start with `/`. Put the command in quotes, or `MSYS_NO_PATHCONV=1` before it.

## Leave a program running

A web server never finishes. Start it in the background, and you get your terminal back:

```bash
kookabox run demo --background --cwd app --env PORT=3000 -- npm start
kookabox ps demo                        # its background programs, with their ids
kookabox logs demo <program> --follow   # the output, until it ends. Ctrl+C leaves, and the program goes on
kookabox kill demo <program>            # stop it
```

A box can run 8 programs at a time. They end when the box stops. When it is paused or falls asleep, they are usually saved and go on afterwards. If your app must come back by itself, use a start command: `kookabox set demo --start "npm start"`. `kookabox logs demo` shows its output, and `kookabox restart demo` runs it again after you changed the code.

## Change a box

```bash
kookabox set demo --sleep 600 --start "npm start"    # sleep when nobody uses it, and what runs at each start
kookabox set demo --no-internet                      # or --allow api.example.com, or --internet
kookabox set demo --private                          # only people with the full link can open its web apps
kookabox set demo --secret OPENAI_API_KEY            # from an environment variable of yours
kookabox set demo --sleep off                        # take a setting away
kookabox set demo --sleep 60                         # for separate commands: little to pay while it waits
```

Only what you name changes. `create` takes the same settings, and `kookabox set --help` lists them all. `kookabox show demo` shows how the box is set up, the names of its secrets and which websites it asked for but couldn't reach. `kookabox pause demo` freezes a box and saves its programs, so usually only its disk costs, and `kookabox resume demo` goes on.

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

## See who did what

```bash
kookabox audit                          # the newest 50 entries of your account
kookabox audit demo                     # one box. If it is deleted, give its id
kookabox audit --by agent --limit 20    # only what AI apps did
```

What is recorded, and for how long: [the guide](https://docs.kookabox.dev/guides/audit-log).

## Scripts, CI and coding agents

- Set `KOOKABOX_API_KEY` instead of signing in.
- `--json` prints JSON: with `ls`, `show`, `create`, `run`, `ps`, `try`, `snapshot`, `snapshots`, `audit`, `images` and `balance`.
- `create`, `snapshot` and `run --background` print only the id when a program reads the output: `BOX=$(kookabox create)`.
- `create --label team=web` gives a box a label of your own. `ls --json` has it as `metadata`.
- `rm` needs `--yes`.
- To give a box a secret, set it as an environment variable and name it: `kookabox create --secret OPENAI_API_KEY`. With `--protect OPENAI_API_KEY=api.openai.com`, programs in the box can use the key but not read it.

| Exit code | What it means |
|---|---|
| 0 | It worked |
| 1 | It didn't. The message says why |
| 2 | Something was typed wrong |
| 124, 125, 130 | Only `run` and `try`: it took too long, it couldn't be run, you stopped it. Any other code is the command's own |

## Good to know

- To use KookaBox from your own code, there are SDKs for [TypeScript](https://www.npmjs.com/package/kookabox) and [Python](https://pypi.org/project/kookabox/).
- Version 0: names may still change. [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/cli/CHANGELOG.md).
- Questions and problems: [open an issue](https://github.com/kookabox/kookabox-sdk/issues), or email hello@kookabox.dev. Security problems: security@kookabox.dev.
