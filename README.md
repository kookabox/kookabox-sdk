# KookaBox SDKs and command line tool

Official SDKs and the command line tool for [KookaBox](https://kookabox.dev): isolated Linux boxes for AI agents and code.

```ts
import { KookaBox } from "kookabox";

const kooka = new KookaBox(); // reads KOOKABOX_API_KEY
const box = await kooka.boxes.create({ name: "demo" });

const result = await box.run("python3 -c 'print(2 + 2)'");
console.log(result.stdout); // 4

await box.delete();
```

| Language | Folder | Install |
|---|---|---|
| TypeScript and JavaScript | [typescript](typescript) | `npm install kookabox` |
| Python | [python](python) | `pip install kookabox` |
| Command line | [cli](cli) | `npm install --global kookabox-cli` |
| LangChain Deep Agents | [langchain](langchain) | `pip install langchain-kookabox` |

For any other language, use [the API](https://docs.kookabox.dev).

KookaBox is a free preview, by invitation: you need an API key. Join the waitlist at [kookabox.dev](https://kookabox.dev). Already invited? Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys).

`openapi.json` is a copy of [the API's description](https://docs.kookabox.dev/openapi.json). The tests fail when an SDK lacks something that is in it.

Questions and problems: open an issue, or email [hello@kookabox.dev](mailto:hello@kookabox.dev). Report security problems to
[security@kookabox.dev](mailto:security@kookabox.dev), not in an issue.
