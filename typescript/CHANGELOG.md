# Changelog of the TypeScript SDK

`kookabox` on npm, newest first. How to use it: [docs.kookabox.dev/start/typescript-sdk](https://docs.kookabox.dev/start/typescript-sdk).

## 0.2.12 (2027-01-02)

- `kooka.auditLog.list()` shows who did what in your account, and when, and how each command ended: for one box, one person, one API key or a time.

## 0.2.11 (2027-01-02)

- `kooka.boxes.create()` never makes a second box when its answer gets lost: it asks again by itself, with the same key.
- `create(options, { idempotencyKey })` is for programs that may start again: the same text gives back the first box for 24 hours.
- `deleteAfterStoppedSeconds` deletes a box some time after it stopped. Later: `box.setDeleteAfterStop()` and `box.removeDeleteAfterStop()`. `box.deletesAt` says when.

## 0.2.10 (2026-12-31)

- Only the readme changed: KookaBox is open to everyone, without an invitation. The code is the same.

## 0.2.9 (2026-12-30)

- `box.copy()` makes a second box with the same files, packages, size, settings and secrets. The first one can go on running.

## 0.2.8 (2026-12-30)

- `isolation: "microvm"` makes a Full Linux box, with a kernel of its own, where `sudo`, `apt` and Docker work. The default, `"gvisor"`, is a Light box.
- Boxes and snapshots say of which kind they are: `box.isolation`.

## 0.2.7 (2026-12-30)

- `repo: { name: "owner/name" }` puts a public GitHub repo into a new box. `box.waitForRepo()` waits until it is there.
- `box.programsSaved` says whether the programs of a paused or sleeping box go on where they were.

## 0.2.6 (2026-12-29)

- Protected secrets: with `protectedSites`, programs in the box only see a stand-in, and the real value is put in on the way to the sites you name.

## 0.2.5 (2026-12-28)

- `createdBy` on boxes and snapshots says who in your team made them. Only admins of a team see it.
- A box may sleep after 60 seconds without use. With `wakeOnVisit` it is 300.

## 0.2.4 (2026-12-27)

- `box.stoppedFor` says why we stopped a box: `memory`, `balance` or `spend_limit`.
- The balance has `plan`: what is left of this month's credit from a monthly plan.

## 0.2.3 (2026-12-27)

- Snapshots: `box.saveSnapshot()` saves a box, `kooka.snapshots` lists and deletes them, and `snapshot` in `create()` starts a new box from one.

## 0.2.2 (2026-12-27)

- Limit which websites a box can reach: `box.setNetwork()`, or `network` in `create()`. `box.getNetwork()` also shows what was refused.

## 0.2.1 (2026-12-27)

- Private preview links: `box.setPrivatePreviews(true)`, or `privatePreviews` in `create()`. `box.newPreviewKey()` ends the links you gave before.

## 0.2.0 (2026-12-26)

- `box.run()` can show the output while the command runs: `onStdout` and `onStderr`.
- `box.programs` starts programs in the background, follows their output, sends them input and stops them.
- `env` gives one command its own environment variables.

## 0.1.1 (2026-12-25)

- Fixed: on Node.js 22 a call could wait forever once its answer had started.

## 0.1.0 (2026-12-25)

- The first version: make, start, pause, stop and delete boxes, run commands, move files, preview links, secrets, start commands, sleep and spend limits.
