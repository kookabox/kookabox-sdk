// Every version needs an entry in its CHANGELOG.md, in words that customers understand.
//
//   node scripts/changelog.mjs                 every package: the version it has now, and the order of the entries
//   node scripts/changelog.mjs python          one of them. Publishing runs this first and stops without an entry

import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const VERSIONS = {
  typescript: () => JSON.parse(read("typescript/package.json")).version,
  python: () => /"(.+)"/.exec(read("python/src/kookabox/_version.py"))[1],
  cli: () => JSON.parse(read("cli/package.json")).version,
  "sandbox-sdk": () => JSON.parse(read("sandbox-sdk/package.json")).version,
  sandcastle: () => JSON.parse(read("sandcastle/package.json")).version,
  langchain: () => /^version = "(.+)"$/m.exec(read("langchain/pyproject.toml"))[1],
};

const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) < 0;
};

let failed = false;
const fail = (text) => {
  failed = true;
  console.error("FAIL  " + text);
};

const only = process.argv[2];
if (only && !VERSIONS[only]) throw new Error("which package? " + Object.keys(VERSIONS).join(", "));
for (const name of only ? [only] : Object.keys(VERSIONS)) {
  const file = name + "/CHANGELOG.md";
  const version = VERSIONS[name]();
  const entries = read(file).split(/^## /m).slice(1).map((text) => {
    const [title, ...lines] = text.split("\n");
    return { title, version: /^(\d+\.\d+\.\d+) \(\d{4}-\d\d-\d\d\)$/.exec(title)?.[1], text: lines.join("\n").trim() };
  });
  for (const { title, version, text } of entries) {
    if (!version) fail(`${file}: "## ${title}" must look like "## 1.2.3 (2027-01-31)"`);
    if (!text.startsWith("- ")) fail(`${file}: ${title} says nothing`);
  }
  if (entries[0]?.version !== version) fail(`${file} starts with ${entries[0]?.version}, but the package is ${version}. Say on top what is new for customers.`);
  for (let i = 1; i < entries.length; i++) if (entries[i].version && entries[i - 1].version && !older(entries[i].version, entries[i - 1].version)) fail(`${file}: ${entries[i].version} comes after ${entries[i - 1].version}`);
  if (!failed) console.log(`ok    ${name} ${version}\n${only ? entries[0].text + "\n" : ""}`.trimEnd());
}
process.exit(failed ? 1 : 0);
