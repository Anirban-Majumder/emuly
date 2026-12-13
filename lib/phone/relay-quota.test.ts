import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { addRelayBytes, relayBytesToday } from "./relay-quota.ts";

async function db() {
  const client = createClient({ url: ":memory:" });
  await client.executeMultiple(`CREATE TABLE users (id INTEGER PRIMARY KEY);
    INSERT INTO users (id) VALUES (1), (2);
    CREATE TABLE relay_upload_bytes (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(user_id, day));`);
  return client;
}
const day = Date.parse("2026-12-13T12:00:00Z");

test("adds bytes per user and UTC day", async () => {
  const client = await db();
  assert.equal(await addRelayBytes(client, 1, 4_000_000, day), 4_000_000);
  assert.equal(await addRelayBytes(client, 1, 1_000_000, day), 5_000_000);
  assert.equal(await relayBytesToday(client, 2, day), 0);
  assert.equal(await relayBytesToday(client, 1, day + 86_400_000), 0);
});

test("deletes rows older than 7 days on write", async () => {
  const client = await db();
  await addRelayBytes(client, 1, 10, day - 8 * 86_400_000);
  await addRelayBytes(client, 2, 10, day);
  const rows = (await client.execute("SELECT day FROM relay_upload_bytes ORDER BY day")).rows.map(row => row.day);
  assert.deepEqual(rows, ["2026-12-13"]);
});

test("ignores zero and bad sizes", async () => {
  const client = await db();
  assert.equal(await addRelayBytes(client, 1, 0, day), 0);
  assert.equal(await addRelayBytes(client, 1, -5, day), 0);
});
