# KookaBox

Isolated Linux boxes for AI agents and code. This is the official SDK for TypeScript and JavaScript.

> **KookaBox is a free preview, by invitation.** You need an API key to use this package. Join the waitlist at [kookabox.dev](https://kookabox.dev).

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

If you stop waiting, with `signal`, or if the connection is lost, the command is stopped too. Start anything longer in the background.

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
await box.run("nohup python3 -m http.server 8000 --bind 0.0.0.0 --directory site > /tmp/app.log 2>&1 &");
console.log(box.previewUrl(8000));
```

Anyone with the link can open it.

## Packages, secrets and sleep

```ts
const box = await kooka.boxes.create({
  packages: { npm: ["typescript"], pip: ["pandas"] },
  secrets: { OPENAI_API_KEY: process.env.OPENAI_API_KEY! },
  sleepAfterSeconds: 900,
});
await box.waitForPackages();
```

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

[All error codes](https://docs.kookabox.dev/reference/errors). After "too many requests" the SDK waits and tries again. Calls that only read are also
repeated when the connection fails. Making a box or running a command never is, because it could happen twice.

## Good to know

- Needs Node.js 22.12 or newer, or Bun. It has no dependencies.
- Don't use it in a browser: every visitor could read your API key. The SDK refuses to start there.
- Version 0: names may still change.

[Docs](https://docs.kookabox.dev) · [hello@kookabox.dev](mailto:hello@kookabox.dev) · MIT licence
