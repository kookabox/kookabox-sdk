# KookaBox

Isolated Linux boxes for AI agents and code. This is the official SDK for TypeScript and JavaScript.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this package: [sign up](https://app.kookabox.dev/sign-up), no card needed.

```bash
npm install kookabox
```

Or `pnpm add kookabox`, `yarn add kookabox` or `bun add kookabox`.

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as `KOOKABOX_API_KEY`. Then:

```ts
import { KookaBox } from "kookabox";

const kooka = new KookaBox();
const box = await kooka.boxes.create({ name: "demo" });

const result = await box.run("python3 -c 'print(2 + 2)'");
console.log(result.stdout, result.exitCode);

await box.delete();
```

`run()` waits until the command is done. It doesn't throw when the command fails: look at `exitCode`.

A command is stopped after 60 seconds, unless you give it more time, up to 900 seconds:

```ts
await box.run("npm test", { timeoutSeconds: 600 });
```

To see the output while it runs:

```ts
await box.run("npm test", { onStdout: (text) => { process.stdout.write(text); }, onStderr: (text) => { process.stderr.write(text); } });
```

If you stop waiting, with `signal`, or if the connection is lost, the command is stopped too. Start anything longer in the background.

## Programs in the background

A program doesn't need a connection. It runs until it ends, you stop it, or the box stops.

```ts
const server = await box.programs.start("npm run dev");

for await (const part of server.output()) {
  process.stdout.write(part.text);
  if (part.text.includes("ready")) break; // The program goes on.
}

await server.stop();
```

- `output()` also gives what was written before, up to the last 2 MB. It finds its way back after a lost connection.
- `wait()` waits for the end: `const { exitCode } = await server.wait()`.
- Start it with `{ stdin: true }` to send input: `await program.write("yes\n")`, and `closeInput()` when that was all.
- `box.programs.list()` shows what runs, and `box.programs.get(id)` gets one back, from another process too.
- A box runs up to 8 at a time. A quiet program doesn't keep a box awake.

## Files

```ts
await box.files.write("/workspace/notes.txt", "hello");
const text = await box.files.read("/workspace/notes.txt");
```

`readBytes()` gives bytes. With `{ format: "tar" }` you read or write a whole folder as an archive.

## Show a web app

Start it in the background, listening on `0.0.0.0`:

```ts
await box.files.write("/workspace/site/index.html", "<h1>Hello</h1>");
await box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site");
console.log(box.previewUrl(8000));
```

Anyone with the link can open it. To let in only the people you send it to, make the links private:

```ts
await box.setPrivatePreviews(true);
console.log(box.previewUrl(8000)); // now with a secret key in it
await box.newPreviewKey(); // every link from before stops working
```

## Limit where a box can connect

For code that you don't trust, name the websites it may reach:

```ts
await box.setNetwork({ mode: "list", allow: ["api.example.com", "*.example.org", "packages"] });
console.log((await box.getNetwork()).refused); // the last websites it couldn't reach
```

`packages` stands for the sites of npm, pip and apt. `{ mode: "none" }` blocks every website, and `{ mode: "open" }` lifts the limit. To limit a box from the start, give `network` to `create()`. What it can't do: [the guide](https://docs.kookabox.dev/guides/limit-connections).

## Packages, secrets and sleep

```ts
const box = await kooka.boxes.create({
  packages: { npm: ["typescript"], pip: ["pandas"] },
  secrets: { OPENAI_API_KEY: process.env.OPENAI_API_KEY! },
  sleepAfterSeconds: 900,
});
await box.waitForPackages();
```

To let programs in the box use a key but not read it, add `protectedSites: { OPENAI_API_KEY: ["api.openai.com"] }`. They get a stand-in, and the real key only goes to those sites. What it can't do: [the guide](https://docs.kookabox.dev/guides/secrets#protect-a-secret).

## Save a box and start new ones from it

Set a box up once, save it, and start as many as you like:

```ts
const twin = await box.copy({ name: "experiment" }); // a second box like it
const snapshot = await box.saveSnapshot({ name: "tools installed" });
await snapshot.wait(); // a few seconds, or longer with many gigabytes
const another = await kooka.boxes.create({ snapshot: snapshot.id });
```

A box from a snapshot also gets its start command, sleep setting and limit on connections, unless you give others. Secrets aren't saved: give them again. But a key that you wrote into a file is saved with the file. What else to know: [the guide](https://docs.kookabox.dev/guides/snapshots).

## See who did what

```ts
for (const entry of await kooka.auditLog.list({ boxId: box.id, limit: 20 })) {
  console.log(new Date(entry.createdAt * 1000), entry.action, entry.by.person?.name, entry.by.app, entry.exitCode);
}
```

The newest come first, and deleted boxes are in it too. The commands themselves are only there if an admin turned that on in the dashboard. What is recorded, and for how long: [the guide](https://docs.kookabox.dev/guides/audit-log).

## When something goes wrong

```ts
import { KookaBoxError } from "kookabox";

try {
  await kooka.boxes.get("000000000000");
} catch (err) {
  if (err instanceof KookaBoxError && err.code === "not_found") console.log("No such box");
  else throw err;
}
```

[All error codes](https://docs.kookabox.dev/good-to-know/errors). After "too many requests" the SDK waits and tries again. Calls that only read are also
repeated when the connection fails. Making a box, running a command or starting a program never is, because it could happen twice.

## Good to know

- Needs Node.js 22.12 or newer, or Bun. It has no dependencies.
- Don't use it in a browser: every visitor could read your API key. The SDK refuses to start there.
- Version 0: names may still change. [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/typescript/CHANGELOG.md).

[Docs](https://docs.kookabox.dev) · [hello@kookabox.dev](mailto:hello@kookabox.dev) · MIT licence
