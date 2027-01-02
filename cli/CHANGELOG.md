# Changelog of the command line tool

`kookabox-cli` on npm, newest first. How to use it: [docs.kookabox.dev/start/command-line](https://docs.kookabox.dev/start/command-line).

## Not released yet

- `kookabox show` says that a box stopped because it used all its memory, or because its server ran out. Before, it always named the server.

## 0.9.0 (2027-01-02)

- `kookabox audit` shows who did what in your account, and when, and how each command ended. `kookabox audit demo` is about one box. `--about` and `--by` narrow it down.

## 0.8.0 (2027-01-02)

- `--delete-after-stop <seconds>` for `create` and `set` deletes a box once it has been stopped for so long. Starting it cancels that. `kookabox show` says when.
- `create` and `try` never make a second box when the connection is lost: they ask again by themselves.

## 0.7.1 (2026-12-31)

- Only the readme changed: KookaBox is open to everyone, without an invitation. The code is the same.

## 0.7.0 (2026-12-30)

- `kookabox ssh demo` connects with the SSH of your computer, without an SSH key or an open port. `scp`, `rsync` and VS Code work too, after `kookabox ssh --setup`.
- `kookabox copy demo` makes a second box like it. The first one can go on running.

## 0.6.0 (2026-12-30)

- `kookabox create --full-linux` makes a box where `sudo`, `apt` and Docker work.

## 0.5.0 (2026-12-30)

- `kookabox create --repo owner/name` puts a public GitHub repo into the new box. `--branch` chooses a branch or tag.
- Programs of a paused or sleeping box are usually saved and go on afterwards. `kookabox show` says whether they are.

## 0.4.0 (2026-12-29)

- Protected secrets: with `--protect OPENAI_API_KEY=api.openai.com`, programs in the box can use the key for that site but can't read it.

## 0.3.0 (2026-12-28)

- For people in more than one team: `kookabox account` lists your accounts and switches between them.
- `--sleep 60` puts a box to sleep after a minute without use.

## 0.2.0 (2026-12-27)

- Programs in the background: `kookabox run --background`, `kookabox ps`, `kookabox kill`, and `kookabox logs --follow`.
- `kookabox show` says how a box is set up, and `kookabox restart` runs its start command again.
- `run` takes `--cwd` for the folder and `--env` for environment variables. `create` takes `--label`.

## 0.1.0 (2026-12-27)

- The first version: make, set up, pause, stop and delete boxes, run commands, open a terminal, copy files, open web apps, snapshots, and `kookabox try` for a copy of your folder.
