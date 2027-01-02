// Fails when the API has something that this tool doesn't. Then add it, or put it on the lists below on purpose.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { api, sample } from "../../typescript/test/fake.js";
import { commands } from "../src/commands.js";
import { folder, kookabox, live, serve } from "./kit.js";

const LEFT_OUT: Record<string, string> = {
  domains_list: "only by request during the free preview, as in the SDKs",
  domains_add: "the same",
  domains_check: "the same",
  domains_remove: "the same",
  domains_setName: "the same",
  domains_removeName: "the same",
  images_get: "`images --json` has all of it",
  programs_input: "`shell` is better for typing something",
  boxes_setDeleteAfterStop: "comes with 0.8.0, once the TypeScript SDK 0.2.11 is on npm",
  boxes_removeDeleteAfterStop: "the same",
};
/** Fields of a body that no option sets. */
const LEFT_OUT_FIELDS: Record<string, string[]> = { StartProgram: ["stdin"], CreateBox: ["delete_after_stopped_seconds"] };

const COMMANDS = `
ls
show text
create --name a --label k=v --image base --full-linux --snapshot text --npm x --pip y --repo a/b --branch c --cpu 1 --memory 1024 --disk 1024 --delete-after 60 --sleep 300 --start c --wake --private --allow a.com --secret MY_KEY --protect MY_KEY=a.com,b.com --spend-limit 1
set text --sleep 600 --wake --start c --delete-after 60 --spend-limit 1 --allow a.com --private --secret MY_KEY --protect MY_KEY=a.com --remove-secret OLD
set text --new-link
set text --sleep off --start off --time-limit off --spend-limit off
start text
stop text
pause text
resume text
restart text
logs text
run text --cwd app --env A=b --timeout 5 --root ls
run text --background --cwd app --env A=b --timeout 5 --root ls
ps text
logs text text
kill text text --signal KILL
cp a.txt text:a.txt
cp text:a.txt b.txt
snapshot text --name a
copy text --name a
snapshots rm text --yes
images
balance
rm text --yes`.trim().split("\n");

describe("this tool and the API", () => {
  it("has every call, and every field that can be sent", async () => {
    const operations = new Set<string>(), bodies: Record<string, Set<string>> = {};
    const routes = Object.entries<any>(api.paths).flatMap(([path, methods]) => Object.entries<any>(methods).filter(([, op]) => op.responses).map(([method, op]) => ({ method: method.toUpperCase(), op, at: new RegExp("^" + path.replace(/\{\w+\}/g, "[^/]+") + "$") })));
    let killed = false;
    const fake = await serve(({ method, path, body }) => {
      const op = routes.find((r) => r.method === method && r.at.test(path))?.op;
      if (!op) return { status: 404 };
      operations.add(op.operationId);
      const schema = op.requestBody?.content["application/json"]?.schema;
      if (schema) for (const field of body.length ? Object.keys(JSON.parse(String(body))) : []) (bodies[op.operationId] ??= new Set()).add(field);
      if (op.operationId === "programs_stop") killed = true;
      if (op.operationId === "programs_output") return live(0, "x");
      if (op.operationId === "boxes_exec") return JSON.parse(String(body)).stream ? live(0, "x") : { json: { exit_code: 0, stdout: String(body).includes("b.txt") ? "nothing\n" : "file\n", stderr: "", timed_out: false } };
      const content = Object.entries<any>(op.responses).find(([status]) => Number(status) < 300)![1].content;
      if (!content?.["application/json"]) return content ? { body: "x" } : { json: {} };
      const json = sample(content["application/json"].schema);
      // What the tool waits for has happened when it asks again.
      if (json.packages?.status) json.packages.status = method === "POST" ? "installing" : "installed";
      if (json.repo?.status) json.repo.status = method === "POST" ? "downloading" : "ready";
      if (json.object === "snapshot") json.status = method === "POST" ? "saving" : "ready";
      if (json.object === "program" && killed) json.status = "ended";
      return { json };
    });
    const here = folder();
    await (await import("node:fs/promises")).writeFile(here + "/a.txt", "x");
    // At once, but `kill` alone: it changes what a program's status is.
    const run = async (line: string) => {
      const { code, stderr } = await kookabox(line.split(" "), { url: fake.url, cwd: here, env: { MY_KEY: "d" } });
      assert.equal(code, 0, line + ": " + stderr);
    };
    const queue = COMMANDS.filter((line) => !line.startsWith("kill"));
    await Promise.all(Array.from({ length: 4 }, async () => { for (let line; (line = queue.shift()); ) await run(line); }));
    await run(COMMANDS.find((line) => line.startsWith("kill"))!);

    const all = routes.map((r) => r.op.operationId as string);
    assert.deepEqual(all.filter((id) => !operations.has(id)).sort(), Object.keys(LEFT_OUT).sort());

    const missing: string[] = [];
    for (const { op } of routes) {
      const schema = op.requestBody?.content["application/json"]?.schema;
      if (!schema || op.operationId in LEFT_OUT) continue;
      const name = schema.$ref?.split("/").pop() ?? "", fields = (schema.properties ?? api.components.schemas[name].properties) as object;
      for (const field of Object.keys(fields)) if (!bodies[op.operationId]?.has(field) && !LEFT_OUT_FIELDS[name]?.includes(field)) missing.push(op.operationId + "." + field);
    }
    assert.deepEqual(missing, []);
  });

  it("explains every option in the help", () => {
    const silent = Object.entries(commands).flatMap(([name, { options = {}, help = "" }]) => Object.keys(options).filter((o) => !new RegExp("^  .*--" + o + "\\b", "m").test(help)).map((o) => name + " --" + o));
    assert.deepEqual(silent, []);
  });
});
