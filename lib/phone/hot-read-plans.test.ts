import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { BOUNDED_EVENTS, hotReadPlanFaults } from "./hot-read-plans.ts";

async function migrated(t: { after(callback: () => void): void }) {
  const database = createClient({ url: "file::memory:" });
  t.after(() => database.close());
  await migrateHosted(database);
  await database.executeMultiple(`
    INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (1, 1, 'plan', X'00', 'codespace', '2026-11-29', '2026-11-29');
    INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('plan-session', 1, '2026-11-29', '9999-01-01T00:00:00.000Z');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at)
    VALUES ('phone-plan', 1, 'plan-space', 'plan/template', 'plan-machine', 'running', '2026-11-29');
  `);
  return database;
}
const target = { sessionId: "plan-session", userId: 1, phoneId: "phone-plan", codespace: "plan-space" };

test("every stream read and push read uses an index on the large tables", async t => {
  assert.deepEqual(await hotReadPlanFaults(await migrated(t), target), []);
});

test("a read by phone and time is allowed only with a time bound", async t => {
  const database = await migrated(t);
  const allowed = async (where: string) => (await database.execute(
    `EXPLAIN QUERY PLAN SELECT max(ts) FROM events INDEXED BY events_phone_ts WHERE phone_id = 'phone-plan' ${where}`))
    .rows.some(row => BOUNDED_EVENTS.test(String(row.detail)));
  assert.equal(await allowed("AND ts >= '2026-11-29'"), true);
  assert.equal(await allowed("AND message = 'adb shell'"), false);
});

test("a dropped events index is a fault", async t => {
  const database = await migrated(t);
  await database.execute("DROP INDEX events_user_phone_id");
  const faults = await hotReadPlanFaults(database, target);
  assert.ok(faults.some(fault => fault.startsWith("not events_user_phone_id")), faults.join("\n"));
});
