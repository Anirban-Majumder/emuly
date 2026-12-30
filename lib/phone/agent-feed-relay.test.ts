import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import { createSetupCode, exchangeSetupCode } from "../data/agents.ts";
import { closeRunner, runnerCapabilities } from "./phone-runner.ts";
import { attachPhoneStreams } from "./phone-stream-proxy.mjs";
import { relayStream } from "./stream-relay.ts";

// The real relay, owner check, key check and capability cache. Only the runner and the tunnel are fake.
const g = globalThis as Record<string, unknown>;
const saved = { db: g.__emulyAsyncDb, links: g.__emulyLinks, version: g.__emulyLinksVersion, activity: g.__emulyActivity };
const count = { health: 0, sockets: 0, leases: 0, released: 0, closed: 0, targets: [] as string[] };
let health = () => Response.json({ ok: true, version: RUNNER_VERSION, capabilities: ["agentStream"] });
let key = "", port = 0, server: Server, runner: Server;
const database = createClient({ url: "file::memory:" });

before(async () => {
  await migrateForTest(database);
  for (const id of [1, 2]) await database.execute({ sql: `INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (?, ?, ?, X'00', 'codespace', '2026-01-01', '2026-01-01')`, args: [id, id, `fixture-${id}`] });
  for (const [id, user] of [["mine", 1], ["theirs", 2]] as const) await database.execute({ sql: `INSERT INTO phones (id, user_id, codespace_name, repo_full_name,
    machine, state, android_state, created_at) VALUES (?, ?, ?, 'fixture/template', 'm', 'running', 'ready', '2026-01-01')`, args: [id, user, `space-${id}`] });
  key = (await exchangeSetupCode(database, (await createSetupCode(database, 1)).code, "test agent"))!.key;
  runner = createServer();
  const sockets = new WebSocketServer({ server: runner });
  sockets.on("connection", (socket, request) => { count.sockets++; count.targets.push(request.url!); socket.on("error", () => {}); });
  runner.listen(0, "127.0.0.1"); await once(runner, "listening");
  const runnerPort = (runner.address() as { port: number }).port;
  Object.assign(g, { __emulyAsyncDb: database, __emulyLinksVersion: 14, __emulyActivity: { mark() {} }, __emulyLinks: {
    request: async () => { count.health++; return health(); },
    stream: async () => { count.leases++; return { url: `ws://127.0.0.1:${runnerPort}/stream`, headers: {}, signal: new AbortController().signal, release() { count.released++; } }; },
    close: () => { count.closed++; } } });
  server = createServer();
  attachPhoneStreams(server, () => {});
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  port = (server.address() as { port: number }).port;
});
after(async () => {
  Object.assign(g, { __emulyAsyncDb: saved.db, __emulyLinks: saved.links, __emulyLinksVersion: saved.version, __emulyActivity: saved.activity });
  for (const each of [server, runner]) { each.closeAllConnections(); each.close(); }
  database.close();
});
const reset = (answer: typeof health) => {
  health = answer; runnerCapabilities.forget(1, "mine");
  Object.assign(count, { health: 0, sockets: 0, leases: 0, released: 0, closed: 0, targets: [] });
};

/** The upgrade on the Node server: "open", or the HTTP refusal. */
async function connect(phone: string, authorization = `Bearer ${key}`) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/phones/${phone}/stream?control=0`, { headers: { authorization } });
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    socket.on("open", () => { socket.terminate(); resolve({ status: 101, body: "" }); });
    socket.on("unexpected-response", async (_request, response) => {
      let body = ""; for await (const part of response) body += part;
      resolve({ status: response.statusCode!, body });
    });
    socket.on("error", reject);
  });
}

const old = () => Response.json({ ok: true, version: RUNNER_VERSION - 1, capabilities: ["sharedStream"] });
const without = () => Response.json({ ok: true, version: RUNNER_VERSION, capabilities: ["sharedStream"] });
for (const [name, answer, status, error] of [["an old runner", old, 503, "runner_update_required"], ["a runner without the live feed", without, 422, "unsupported_action"],
  ["a failed check", () => new Response("", { status: 502 }), 502, "connection_unavailable"]] as const) {
  test(`131-A4: a direct read-only feed on ${name} is refused before the runner socket, on both servers`, async () => {
    reset(answer);
    const node = await connect("mine");
    assert.deepEqual([node.status, JSON.parse(node.body || "{}").error], [status, error]);
    const vercel = await relayStream({ userId: 1, id: "mine", query: new URLSearchParams("control=0"), needs: ["live_feed"] });
    assert.deepEqual([vercel.status, (await vercel.json()).error], [status, error]);
    assert.equal(count.sockets, 0, "no runner socket");
    assert.equal(count.released, count.leases, "each lease is given back");
  });
}

test("a runner with the live feed opens, from the kept report, and gets control=0", async () => {
  reset(() => Response.json({ ok: true, version: RUNNER_VERSION, capabilities: ["agentStream"] }));
  for (let open = 0; open < 3; open++) assert.equal((await connect("mine")).status, 101);
  assert.equal(count.health, 1);
  assert.equal(count.sockets, 3);
  assert.ok(count.targets.every(target => target.includes("control=0")));
});

test("no key and another user's phone are refused before the feature check", async () => {
  reset(old);
  assert.equal((await connect("mine", "Bearer emk_wrong")).status, 401);
  assert.equal((await connect("theirs")).status, 503);
  assert.deepEqual([count.health, count.leases, count.sockets], [0, 0, 0]);
});

test("the browser relay does not ask for the agent feed", async () => {
  reset(old);
  await relayStream({ userId: 1, id: "mine", query: new URLSearchParams(), needs: [] });
  assert.deepEqual([count.health, count.sockets], [0, 1]);
});

test("130-A4: closing a runner forgets what it could do, for that phone only", async () => {
  reset(old);
  await runnerCapabilities.report(1, "mine");
  closeRunner(1, "mine", "space-mine");
  health = without;
  assert.equal((await runnerCapabilities.report(1, "mine", ["sharedStream"])).version, RUNNER_VERSION);
  assert.deepEqual([count.health, count.closed], [2, 1]);
});
