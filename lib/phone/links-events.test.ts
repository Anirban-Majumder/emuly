import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import { handleRunnerEvent, runnerEventKey } from "./runner-events.ts";
import { decideLinksEvent, linksPushOn, parseLinksEvent } from "./links-state.ts";
import { storedLinks } from "./links-events.ts";
import { signEvent } from "../../phone/runner/events.mjs";

const SECRET = "s".repeat(48);
const NOW = Date.parse("2026-11-29T10:00:00.000Z");
const egress = { mode: "direct", port: null, lock: false, laptop_connected: null, udp: "open" };
const links = [{ port: 3000, route: "ssh", open: false }];

async function database() {
  const client = createClient({ url: ":memory:" });
  await migrateForTest(client);
  await client.executeMultiple(`
    INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES
      (1, 11, 'a', X'00', 'codespace', '2026-01-01', '2026-01-01');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at, idle_timeout_min) VALUES
      ('p1', 1, 'space-a', 'r/t', 'm', 'running', '2026-11-01', 30),
      ('p3', 1, 'space-stopped', 'r/t', 'm', 'stopped', '2026-11-01', 30);`);
  return client;
}

function event(seq: number, body: Record<string, unknown> = {}, codespace = "space-a", secret = SECRET) {
  const text = JSON.stringify({ type: "links.state", seq, links, egress, ...body });
  return new Request("https://emuly.example/api/runner/events", { method: "POST", body: text,
    headers: { "x-emuly-phone": codespace, "x-emuly-signature": signEvent(runnerEventKey(codespace, secret), text) } });
}

async function send(client: ReturnType<typeof createClient>, request: Request) {
  const response = await handleRunnerEvent(request, { database: client, secrets: [SECRET], baseUrl: "https://emuly.example",
    clock: () => NOW, confirmBooted: async () => true });
  return { status: response.status, body: await response.json() as { result?: string; error?: string } };
}

const installVersion = async (client: ReturnType<typeof createClient>) =>
  Number((await client.execute("SELECT install_version FROM user_changes WHERE user_id = 1")).rows[0]?.install_version ?? 0);

test("links push needs runner 43 and an events URL", () => {
  assert.equal(linksPushOn(42, "https://x/events"), false);
  assert.equal(linksPushOn(43, "https://x/events"), true);
  assert.equal(linksPushOn(null, "https://x/events"), false);
  assert.equal(linksPushOn(43, undefined), false);
});

test("parseLinksEvent rejects bad ports, routes, modes and types", () => {
  const ok = { seq: 1, links, egress };
  assert.ok(parseLinksEvent(ok));
  const bad: Record<string, unknown>[] = [
    { ...ok, seq: 0 }, { ...ok, seq: 1.5 }, { ...ok, seq: "1" },
    { ...ok, links: [{ port: 0, route: "ssh", open: true }] },
    { ...ok, links: [{ port: 70000, route: "ssh", open: true }] },
    { ...ok, links: [{ port: 3000, route: "tcp", open: true }] },
    { ...ok, links: [{ port: 3000, route: "ssh", open: "yes" }] },
    { ...ok, links: [{ port: 3000, route: "ssh", open: true }, { port: 3000, route: "relay", open: true }] },
    { ...ok, links: Array.from({ length: 17 }, (_, index) => ({ port: 3000 + index, route: "ssh", open: true })) },
    { ...ok, links: "none" },
    { ...ok, egress: { ...egress, mode: "vpn" } },
    { ...ok, egress: { ...egress, port: 0 } },
    { ...ok, egress: { ...egress, lock: 1 } },
    { ...ok, egress: { ...egress, laptop_connected: "no" } },
    { ...ok, egress: { ...egress, udp: "dropped" } },
    { ...ok, egress: null },
  ];
  for (const value of bad) assert.equal(parseLinksEvent(value), undefined, JSON.stringify(value));
});

test("decideLinksEvent: older seq is stale, same seq or body is already", () => {
  assert.equal(decideLinksEvent(undefined, { seq: 1, body: "a" }), "apply");
  assert.equal(decideLinksEvent({ seq: 5, body: "a" }, { seq: 4, body: "b" }), "stale");
  assert.equal(decideLinksEvent({ seq: 5, body: "a" }, { seq: 5, body: "b" }), "already");
  assert.equal(decideLinksEvent({ seq: 5, body: "a" }, { seq: 6, body: "a" }), "already");
  assert.equal(decideLinksEvent({ seq: 5, body: "a" }, { seq: 6, body: "b" }), "apply");
});

test("a links event is stored once, raises install_version and keeps order", async () => {
  const client = await database();
  const fullVersion = async () => Number((await client.execute("SELECT version FROM user_changes WHERE user_id = 1")).rows[0]?.version ?? 0);
  const versionBefore = await fullVersion();
  assert.deepEqual((await send(client, event(2))).body.result, "applied");
  assert.equal(await installVersion(client), 1);
  assert.equal((await send(client, event(2))).body.result, "already");
  assert.equal((await send(client, event(1, { links: [] }))).body.result, "stale");
  assert.equal((await send(client, event(3, { links: [{ port: 3000, route: "ssh", open: true }] }))).body.result, "applied");
  assert.equal(await installVersion(client), 2);
  const row = (await client.execute("SELECT seq, body FROM phone_links_state WHERE phone_id = 'p1'")).rows[0]!;
  assert.equal(Number(row.seq), 3);
  assert.deepEqual(JSON.parse(String(row.body)), { links: [{ port: 3000, route: "ssh", open: true }], egress });
  assert.equal(await fullVersion(), versionBefore, "no full page render");
});

test("a newer empty summary keeps a delayed open port from reappearing", async () => {
  const client = await database();
  assert.equal((await send(client, event(3, { links: [] }))).body.result, "applied");
  assert.equal((await send(client, event(5, { links: [] }))).body.result, "already");
  assert.equal((await send(client, event(4, { links: [{ port: 3000, route: "ssh", open: true }] }))).body.result, "stale");
  assert.deepEqual(await storedLinks(client, 1, "p1"), { links: [], egress });
  assert.equal(await installVersion(client), 1);
});

test("forged, bad, too large and stopped-phone events change nothing", async () => {
  const client = await database();
  assert.equal((await send(client, event(1, {}, "space-a", "x".repeat(48)))).status, 401);
  assert.equal((await send(client, event(1, { egress: { ...egress, mode: "vpn" } }))).status, 400);
  const big = Array.from({ length: 16 }, (_, index) => ({ port: 3000 + index, route: "relay", open: true }));
  const padded = await send(client, event(1, { links: big, pad: "x".repeat(400) }));
  assert.equal(padded.status, 400);
  assert.equal((await send(client, event(1, {}, "space-stopped"))).body.result, "stale");
  assert.equal((await client.execute("SELECT count(*) AS n FROM phone_links_state")).rows[0]!.n, 0);
});

const setStarted = (client: ReturnType<typeof createClient>, phone: string, at: string | null) =>
  client.execute({ sql: "UPDATE phones SET last_started_at = ? WHERE id = ?", args: [at, phone] });
const updatedAt = async (client: ReturnType<typeof createClient>) =>
  String((await client.execute("SELECT updated_at FROM phone_links_state WHERE phone_id = 'p1'")).rows[0]?.updated_at);

test("the phone page gets the stored links of this run only", async () => {
  const client = await database();
  assert.equal(await storedLinks(client, 1, "p1"), null, "no push yet: the panel reads the runner once");
  await send(client, event(1));
  assert.deepEqual(await storedLinks(client, 1, "p1"), { links, egress });
  assert.equal(await storedLinks(client, 2, "p1"), null, "never another user's phone");
  // A start after the last push: the row is from the previous run, and its links may be gone.
  await setStarted(client, "p1", new Date(NOW + 60_000).toISOString());
  assert.equal(await storedLinks(client, 1, "p1"), null);
  await setStarted(client, "p1", new Date(NOW - 60_000).toISOString());
  assert.deepEqual(await storedLinks(client, 1, "p1"), { links, egress }, "a push after the start is current");
  await setStarted(client, "p1", null);
  assert.deepEqual(await storedLinks(client, 1, "p1"), { links, egress }, "no start time: the row counts");
  await client.execute("UPDATE phones SET state = 'stopped' WHERE id = 'p1'");
  assert.equal(await storedLinks(client, 1, "p1"), null, "a stopped phone shows no links");
});

test("a damaged stored row reads as none, so the panel asks the runner", async () => {
  const client = await database();
  await client.execute("INSERT INTO phone_links_state (phone_id, seq, body, updated_at) VALUES ('p1', 1, '{not json', '2026-11-29T10:00:00.000Z')");
  assert.equal(await storedLinks(client, 1, "p1"), null);
  await client.execute("UPDATE phone_links_state SET body = '{\"links\":\"x\"}' WHERE phone_id = 'p1'");
  assert.equal(await storedLinks(client, 1, "p1"), null);
});

test("an unchanged push at a runner start marks the row current, without a version bump", async () => {
  const client = await database();
  const at = (ms: number) => handleRunnerEvent(event(ms === NOW ? 1 : 2), { database: client, secrets: [SECRET],
    baseUrl: "https://emuly.example", clock: () => ms, confirmBooted: async () => true });
  await at(NOW);
  assert.equal(await updatedAt(client), new Date(NOW).toISOString());
  const version = await installVersion(client);
  // The phone stops and starts again. The runner sends the same state with the next seq.
  const later = NOW + 3_600_000;
  await setStarted(client, "p1", new Date(later - 1_000).toISOString());
  assert.equal(await storedLinks(client, 1, "p1"), null, "before the runner push the old row is not used");
  const reply = await (await at(later)).json() as { result?: string };
  assert.equal(reply.result, "already");
  assert.equal(await updatedAt(client), new Date(later).toISOString());
  assert.deepEqual(await storedLinks(client, 1, "p1"), { links, egress });
  assert.equal(await installVersion(client), version, "nothing shown changed, so no stream render");
});

test("an older seq does not mark the row current", async () => {
  const client = await database();
  await send(client, event(5));
  const before = await updatedAt(client);
  await handleRunnerEvent(event(4), { database: client, secrets: [SECRET], baseUrl: "https://emuly.example",
    clock: () => NOW + 60_000, confirmBooted: async () => true });
  assert.equal(await updatedAt(client), before);
});
