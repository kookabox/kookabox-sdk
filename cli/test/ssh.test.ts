import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { folder, kookabox } from "./kit.js";

const ID = "0123456789ab";
const frame = (kind: number, data: Buffer) => Buffer.concat([Buffer.from([0x80 | kind, data.length]), data]);

/** An API with one box, that answers a WebSocket by hand: it sends back what it gets, in capitals, or closes with a reason. */
async function api({ refuse, silent }: { refuse?: string; /** Never answers the end. */ silent?: boolean } = {}) {
  const asked: string[] = [];
  const server = createServer((socket) => {
    let open = false;
    socket.on("error", () => {}).on("data", (data) => {
      if (open) {
        // Two can come at once.
        for (let rest = data; rest.length > 0; rest = rest.subarray(6 + (rest[1]! & 127))) {
          const kind = rest[0]! & 15, size = rest[1]! & 127, mask = rest.subarray(2, 6);
          if (kind === 8) return void (silent || socket.end(frame(8, Buffer.from([3, 232]))));
          const text = Buffer.from(rest.subarray(6, 6 + size).map((byte, i) => byte ^ mask[i % 4]!)).toString();
          socket.write(frame(2, Buffer.from(text.toUpperCase())));
        }
        return;
      }
      const head = data.toString(), [method, path] = head.split(" ");
      asked.push(method + " " + path);
      const key = /sec-websocket-key: (.+)\r/i.exec(head)?.[1];
      if (key) {
        open = true;
        const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
        socket.write(refuse ? frame(8, Buffer.concat([Buffer.from([4000 >> 8, 4000 & 255]), Buffer.from(refuse)])) : frame(2, Buffer.from("SSH-2.0\n")));
        return;
      }
      const body = JSON.stringify(path!.endsWith("/tickets") ? { ticket: "t1" } : { data: [{ id: ID, name: "Demo", resources: {}, metadata: {} }] });
      socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
    });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, asked };
}

describe("ssh", { concurrency: 4 }, () => {
  it("passes on what ssh and the box say, for a box by its name", async () => {
    const { url, asked } = await api();
    // Its input stays open until the answer is there, as ssh's does.
    const result = await kookabox(["ssh-proxy", "Demo.kookabox"], { url, input: "hello" });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^SSH-2\.0\n/);
    assert.deepEqual(asked, ["GET /v1/boxes", "POST /v1/boxes/" + ID + "/shell/tickets", "GET /v1/boxes/" + ID + "/ssh?ticket=t1"]);
  });

  it("ends with ssh, also when the other side says nothing any more", async () => {
    const { url } = await api({ silent: true });
    const from = Date.now();
    assert.equal((await kookabox(["ssh-proxy", ID + ".kookabox"], { url, input: "x" })).code, 0);
    assert.ok(Date.now() - from < 10_000);
  });

  it("says why the box's server ended it", async () => {
    const { url } = await api({ refuse: "Too many connections." });
    const result = await kookabox(["ssh-proxy", ID + ".kookabox"], { url, input: "" });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Too many connections/);
  });

  it("sets up the ssh of this computer once, and keeps what is in its file", async () => {
    const home = folder(), config = join(home, ".ssh", "config");
    mkdirSync(join(home, ".ssh"));
    writeFileSync(config, "Host work\n  User me\n");
    assert.equal((await kookabox(["ssh", "--setup"], { home })).code, 0);
    const once = readFileSync(config, "utf8");
    assert.match(once, /^Include kookabox_config\n\nHost work\n  User me\n$/);
    assert.match(readFileSync(join(home, ".ssh", "kookabox_config"), "utf8"), /^Host \*\.kookabox\n  User sandbox\n  ProxyCommand .* ssh-proxy %n$/m);
    // Windows' own ssh knows this name too. With NUL, the one of Git Bash makes a file called NUL.
    assert.match(readFileSync(join(home, ".ssh", "kookabox_config"), "utf8"), /UserKnownHostsFile \/dev\/null\n/);
    assert.equal((await kookabox(["ssh", "--setup"], { home })).code, 0);
    assert.equal(readFileSync(config, "utf8"), once);
  });

  it("asks for a box, and keeps its helper out of the help", async () => {
    const [none, both, help] = await Promise.all([["ssh"], ["ssh", "--setup", "demo"], ["--help"]].map((args) => kookabox(args)));
    assert.deepEqual([none!.code, both!.code], [2, 2]);
    assert.match(help!.stdout, /\n +ssh /);
    assert.ok(!help!.stdout.includes("ssh-proxy"));
  });
});
