import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import { createDeviceCode } from "../data/agents.ts";
import { AGENT_DEVICE_MESSAGE } from "./scope.ts";
import { approveDeviceRequest, denyDeviceRequest, DEVICE_LIMIT_MESSAGE, lookUpDeviceRequest } from "./device-approval.ts";

const NOW = Date.parse("2026-06-01T00:00:00Z");

async function fixture() {
  const client = createClient({ url: "file::memory:" });
  await migrateForTest(client);
  await client.execute(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (1, 123, 'test-user', X'00', 'codespace', '2026-01-01', '2026-01-01')`);
  return client;
}

const rows = async (client: Awaited<ReturnType<typeof fixture>>) =>
  (await client.execute("SELECT status, user_id FROM agent_device_codes")).rows.map(row => ({ ...row }));

for (const [name, act, done] of [
  ["approve", approveDeviceRequest, "approved"],
  ["deny", denyDeviceRequest, "denied"],
] as const) {
  test(`an agent key cannot ${name} a device sign-in and nothing changes; a session can`, async () => {
    const client = await fixture();
    try {
      const { userCode } = await createDeviceCode(client, NOW);
      const before = await rows(client);
      assert.deepEqual(await act(client, { id: 1, authKind: "agent" }, userCode, NOW + 1_000),
        { ok: false, message: AGENT_DEVICE_MESSAGE });
      assert.deepEqual(await rows(client), before, "the request stays pending");
      assert.equal(before[0]!.status, "pending");

      const result = await act(client, { id: 1, authKind: "session" }, userCode, NOW + 2_000);
      assert.equal(result.ok, true);
      assert.equal((await rows(client))[0]!.status, done);
    } finally {
      client.close();
    }
  });
}

test("one user gets ten code checks a minute across the page, approve and deny; other users are not affected", async () => {
  const client = await fixture();
  try {
    const { userCode } = await createDeviceCode(client, NOW);
    const user = { id: 1, authKind: "session" } as const;
    // Eight parallel wrong lookups, one wrong approve and one wrong deny use up the ten checks.
    const wrong = userCode === "AAAA-2222" ? "BBBB-3333" : "AAAA-2222";
    const lookups = await Promise.all(Array.from({ length: 8 }, () => lookUpDeviceRequest(client, 1, wrong, NOW)));
    assert.ok(lookups.every(result => result === null));
    for (const act of [approveDeviceRequest, denyDeviceRequest])
      assert.notEqual((await act(client, user, wrong, NOW)).message, DEVICE_LIMIT_MESSAGE);

    // Now even the right code is refused, and the request does not change.
    const limited = { ok: false, message: DEVICE_LIMIT_MESSAGE };
    assert.deepEqual(await approveDeviceRequest(client, user, userCode, NOW + 59_999), limited);
    assert.deepEqual(await denyDeviceRequest(client, user, userCode, NOW + 59_999), limited);
    assert.equal(await lookUpDeviceRequest(client, 1, userCode, NOW + 59_999), "limited");
    assert.equal((await rows(client))[0]!.status, "pending");

    const other = await lookUpDeviceRequest(client, 2, userCode, NOW + 59_999);
    assert.ok(other && other !== "limited" && other.status === "pending");
    assert.equal((await approveDeviceRequest(client, user, userCode, NOW + 60_000)).ok, true);
  } finally {
    client.close();
  }
});

test("parallel code checks cannot pass the limit", async () => {
  const client = await fixture();
  try {
    const results = await Promise.all(Array.from({ length: 30 }, () => lookUpDeviceRequest(client, 1, "AAAA-2222", NOW)));
    assert.equal(results.filter(result => result !== "limited").length, 10);
  } finally {
    client.close();
  }
});
