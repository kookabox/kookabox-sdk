import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const api: any = JSON.parse(readFileSync(new URL("../../openapi.json", import.meta.url), "utf8"));

const named = { ...api.components.schemas };
/** The same with every reference to a named schema filled in. */
const filledIn = (value: any): any => {
  if (value === null || typeof value !== "object") return value;
  if (value.$ref) return filledIn(named[value.$ref.split("/").pop()]);
  return Array.isArray(value) ? value.map(filledIn) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, filledIn(v)]));
};
for (const name of Object.keys(named)) api.components.schemas[name] = filledIn(named[name]);

/** An answer that fits a schema, with every field filled in. */
export function sample(schema: any): any {
  if (schema.$ref) return sample(api.components.schemas[schema.$ref.split("/").pop()]);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf ?? schema.oneOf) return sample((schema.anyOf ?? schema.oneOf)[0]);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === "array") return [sample(schema.items)];
  if (type === "object") {
    if (!schema.properties) return { my_label: "x" };
    return Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, sample(v)]));
  }
  return type === "string" ? "text" : type === "boolean" ? true : 1;
}

export type Seen = { method: string; path: string; query: URLSearchParams; headers: IncomingMessage["headers"]; body: string };
type Answer = { status?: number; headers?: Record<string, string>; body?: string; hangUp?: boolean; /** Never ends. With a body, the answer starts. */ stuck?: boolean; /** The body starts, and then the connection breaks. */ breaks?: boolean };

/** Live output, for a command and for a program. Written here, because the openapi.json that the docs publish leaves it out. */
const LIVE = '{"type":"ping"}\n{"type":"stdout","data":"ready\\n","cursor":"6"}\n{"type":"end","exit_code":0,"ended_by":"itself"}\n';

/** The real API's calls, answered with samples. `answers` come first, one for each call. */
export async function fakeApi(...answers: Answer[]) {
  const seen: Seen[] = [], operations = new Set<string>();
  let hungUp = 0;
  const routes = Object.entries<any>(api.paths).flatMap(([path, methods]) =>
    Object.entries<any>(methods).filter(([, op]) => op.responses).map(([method, op]) => ({
      method: method.toUpperCase(), op, at: new RegExp("^" + path.replace(/\{\w+\}/g, "[^/]+") + "$"),
    })));
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (part) => (body += part)).on("end", () => {
      const url = new URL(req.url!, "http://x");
      seen.push({ method: req.method!, path: url.pathname, query: url.searchParams, headers: req.headers, body });
      const answer = answers.shift();
      if (answer?.hangUp) return void req.socket.destroy();
      if (answer?.stuck) {
        res.on("close", () => hungUp++);
        return void (answer.body && res.writeHead(200).write(answer.body));
      }
      if (answer?.breaks) return void res.writeHead(200).write(answer.body, () => setTimeout(() => res.destroy(), 50));
      if (answer) return void res.writeHead(answer.status ?? 200, answer.headers).end(answer.body ?? "");
      const route = routes.find((r) => r.method === req.method && r.at.test(url.pathname));
      if (!route) return void res.writeHead(404).end();
      operations.add(route.op.operationId);
      if (route.op.operationId === "programs_output" || (route.op.operationId === "boxes_exec" && JSON.parse(body).stream)) return void res.writeHead(200).end(LIVE);
      const content: any = Object.entries<any>(route.op.responses).find(([status]) => Number(status) < 300)![1].content;
      if (!content) return void res.writeHead(204).end();
      if (!content["application/json"]) return void res.writeHead(200).end("file text");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(sample(content["application/json"].schema)));
    });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => (server.closeAllConnections(), server.close()));
  return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, seen, operations, hungUp: () => hungUp };
}
