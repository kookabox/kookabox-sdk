// Fails when the API has something that the SDK doesn't. Then add it, or put it on the list below on purpose.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import ts from "typescript";
import { KookaBox } from "../src/index.js";
import { camel } from "../src/http.js";
import { api, fakeApi } from "./fake.js";

/** Custom domains are only by request during the free preview. */
const LEFT_OUT = /^domains_/;

describe("the SDK and the API", () => {
  it("every call is there, and sends what the API knows", async () => {
    const fake = await fakeApi();
    const kooka = new KookaBox({ apiKey: "kb_live_test", baseUrl: fake.url });
    const box = await kooka.boxes.create({
      name: "a", metadata: { my_key: "b" }, image: "base", isolation: "gvisor", snapshot: "snap_0123456789ab", packages: { npm: ["x"], pip: ["y"] }, repo: { name: "a/b", branch: "c" }, cpu: 1, memoryMb: 1024, diskMb: 1024, timeoutSeconds: 60,
      onTimeout: "stop", deleteAfterStoppedSeconds: 3600, sleepAfterSeconds: 300, startCommand: "c", wakeOnVisit: true, privatePreviews: true, network: { mode: "list", allow: ["a.com"] }, secrets: { MY_KEY: "d" }, protectedSites: { MY_KEY: ["a.com"] }, spendLimit: 1,
    });
    await kooka.boxes.list();
    await kooka.boxes.get("text");
    for (const call of ["refresh", "start", "stop", "pause", "resume", "removeTimeout", "removeDeleteAfterStop", "removeSleep", "removeStartCommand", "restartStartCommand", "removeSpendLimit"] as const) assert.equal(await box[call](), box);
    await box.setTimeout(60, { onTimeout: "delete" });
    await box.setDeleteAfterStop(3600);
    await box.setSleep(300, { wakeOnVisit: true });
    await box.setPrivatePreviews(true);
    await box.newPreviewKey();
    await box.setNetwork({ mode: "list", allow: ["a.com"] });
    assert.deepEqual(await box.getNetwork(), { mode: "open", allow: ["text"], refused: [{ name: "text", at: 1 }] });
    assert.notEqual(await box.copy({ name: "a" }), box);
    const snapshot = await box.saveSnapshot({ name: "a" });
    assert.equal(await snapshot.refresh(), snapshot);
    await kooka.snapshots.list();
    await (await kooka.snapshots.get("text")).delete();
    await box.setStartCommand("npm start");
    await box.setSpendLimit(5);
    assert.equal(await box.startCommandOutput(), "text");
    assert.equal((await box.run("ls", { cwd: "/", timeoutSeconds: 5, user: "root", env: { A_B: "x" } })).exitCode, 1);
    assert.equal((await box.run("ls", { cwd: "/", timeoutSeconds: 5, user: "root", env: { A_B: "x" }, onStdout: () => {} })).exitCode, 0);
    const program = await box.programs.start("ls", { cwd: "/", timeoutSeconds: 5, user: "root", env: { A_B: "x" }, stdin: true });
    await box.programs.list();
    await box.programs.get("text");
    for await (const part of program.output({ cursor: "1" })) assert.equal(part.stream, "stdout");
    await Promise.all([program.write("a"), program.write("b"), program.closeInput()]);
    assert.equal(await program.stop("KILL"), program);
    assert.deepEqual(await box.secrets.set({ A_B: "x" }, { protectedSites: { A_B: ["a.com"] } }), [{ name: "text", updatedAt: 1, protectedSites: ["text"] }]);
    await box.secrets.list();
    await box.secrets.delete("A_B");
    assert.equal(await box.files.read("/a b.txt"), "file text");
    await box.files.write("/a", "x", { format: "tar" });
    await kooka.images.list();
    await kooka.images.get("base");
    await kooka.balance();
    const [entry] = await kooka.auditLog.list({ boxId: "text", about: "box", by: "agent", personId: "a", apiKeyId: "b", since: 1, until: new Date(2500), startingAfter: "c", limit: 1 });
    assert.equal(entry!.by.person!.name, "text");
    const known = api.paths["/v1/audit-log"].get.parameters.map((p: any) => p.name);
    assert.deepEqual([...fake.seen.at(-1)!.query.keys()].sort(), known.sort());
    await box.delete();

    const all = Object.values<any>(api.paths).flatMap((methods) => Object.values<any>(methods)).filter((op) => op.responses).map((op) => op.operationId as string);
    assert.deepEqual(all.filter((id) => !LEFT_OUT.test(id) && !fake.operations.has(id)), []);

    // Every field of every body, by its name in the API.
    const bodies: Record<string, any> = { CreateBox: 0, RunCommand: 0, SetTimeout: 0, SetDeleteAfterStop: 0, SetSpendLimit: 0, SetStartCommand: 0, SetSecrets: 0, SetSleep: 0, SetPreviewAccess: 0, SetNetwork: 0, StartProgram: 0, ProgramInput: 0, StopProgram: 0, SaveSnapshot: 0 };
    for (const [path, methods] of Object.entries<any>(api.paths)) {
      const ref = methods.post?.requestBody?.content["application/json"]?.schema.$ref?.split("/").pop();
      if (!(ref in bodies)) continue;
      const sent = Object.assign({}, ...fake.seen.filter((s) => s.method === "POST" && s.path === path.replace(/\{\w+\}/g, "text")).map((s) => JSON.parse(s.body)));
      const schema = api.components.schemas[ref];
      assert.deepEqual(Object.keys(sent).sort(), Object.keys(schema.properties).sort(), ref);
      for (const key of ["resources", "packages", "repo", "network"]) if (sent[key]) assert.deepEqual(Object.keys(sent[key]).sort(), Object.keys(schema.properties[key].properties).sort());
      delete bodies[ref];
    }
    assert.deepEqual(bodies, {});
  });

  it("the types are those of the API", () => {
    const file = fileURLToPath(new URL("../src/types.ts", import.meta.url));
    const program = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022 });
    const checker = program.getTypeChecker();
    const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)!)!);
    const wrong: string[] = [];

    const compare = (where: string, type: ts.Type, schema: any): void => {
      const parts = schema.anyOf ?? schema.oneOf ?? [schema];
      const types: string[] = parts.flatMap((p: any) => p.type);
      const members = type.isUnion() ? type.types : [type];
      const has = (flag: ts.TypeFlags) => members.some((m) => m.flags & flag);
      if (has(ts.TypeFlags.Null) !== types.includes("null")) wrong.push(where + ": null");
      if (has(ts.TypeFlags.StringLike) !== types.includes("string")) wrong.push(where + ": string");
      if (has(ts.TypeFlags.NumberLike) !== (types.includes("number") || types.includes("integer"))) wrong.push(where + ": number");
      if (has(ts.TypeFlags.BooleanLike) !== types.includes("boolean")) wrong.push(where + ": boolean");
      const words = parts.flatMap((p: any) => p.enum ?? (p.const !== undefined ? [p.const] : []));
      if (words.length > 0) assert.deepEqual(members.filter((m) => m.isStringLiteral()).map((m) => (m as ts.StringLiteralType).value).sort(), [...words].sort(), where);
      const object = parts.find((p: any) => p.type === "object" || p.type === "array");
      const inner = members.find((m) => m.flags & ts.TypeFlags.Object);
      if (!object !== !inner) return void wrong.push(where + ": object");
      if (!object || !inner) return;
      if (object.type === "array") return compare(where + "[]", checker.getTypeArguments(inner as ts.TypeReference)[0]!, object.items);
      if (!object.properties) return;
      const fields = new Map(inner.getProperties().map((p) => [p.name, p]));
      for (const [key, value] of Object.entries<any>(object.properties)) {
        if (key === "object") continue;
        const name = Object.keys(camel({ [key]: 0 }) as object)[0]!;
        const field = fields.get(name);
        fields.delete(name);
        if (!field) { wrong.push(where + "." + name + ": missing"); continue; }
        const optional = (field.flags & ts.SymbolFlags.Optional) !== 0;
        if (optional === (object.required ?? []).includes(key)) wrong.push(where + "." + name + ": optional");
        const type = checker.getTypeOfSymbol(field);
        compare(where + "." + name, optional ? checker.getNonNullableType(type) : type, value);
      }
      for (const extra of fields.keys()) wrong.push(where + "." + extra + ": not in the API");
    };
    const { CreateBox, RunCommand, ...schemas } = api.components.schemas;
    const { resources, ...create } = CreateBox.properties;
    // stream and encoding are up to the SDK: onStdout and onStderr use them.
    const { command: _, stream: _s, encoding: _e, ...run } = RunCommand.properties;
    const { command: _c, ...start } = schemas.StartProgram.properties;
    const pairs: Record<string, any> = {
      BoxData: schemas.Box, CommandResult: schemas.CommandResult, UploadedFile: schemas.UploadedFile, Image: schemas.Image, Balance: schemas.Balance,
      NetworkDetails: schemas.Network, NetworkOptions: schemas.SetNetwork,
      SecretInfo: schemas.SecretList.properties.data.items,
      CreateBoxOptions: { type: "object", properties: { ...create, ...resources.properties } },
      RunOptions: { type: "object", properties: run },
      ProgramData: schemas.Program,
      SnapshotData: schemas.Snapshot, AuditEntry: schemas.AuditEntry,
      StartProgramOptions: { type: "object", properties: start },
    };
    for (const [name, schema] of Object.entries(pairs)) compare(name, checker.getDeclaredTypeOfSymbol(exported.find((s) => s.name === name)!), schema);
    assert.deepEqual(wrong, []);
  });
});
