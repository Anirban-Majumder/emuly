import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunnerCapabilities } from "./runner-capabilities.ts";
import { createRunnerUpgrade } from "./runner-upgrade.ts";

/** A phone whose runner loses `fileFetch` while setup runs, with the real capability cache. */
async function phoneWith(setup: () => Promise<{ state: "ready" | "working" | "failed" }>) {
  let names = ["apkUpload", "fileFetch"], asked = 0, setups = 0;
  const closed: string[] = [];
  const cache = createRunnerCapabilities(async () => { asked += 1; return Response.json({ ok: true, version: 1000, capabilities: names }); });
  const upgrade = createRunnerUpgrade({
    lease: (_id, work) => work(), phone: async (_userId, id) => id === "p1" ? { codespace_name: "cs" } : null,
    setup: async () => { setups += 1; names = ["apkUpload"]; return setup(); },
    changed: cache.forget, ready: (_userId, _id, codespaceName) => { closed.push(codespaceName); },
  });
  const list = async () => [...(await cache.report(7, "p1", ["apkUpload"])).capabilities];
  assert.deepEqual(await list(), ["apkUpload", "fileFetch"]);
  return { upgrade, list, closed, asked: () => asked, setups: () => setups };
}

for (const [name, setup, error] of [
  ["setup answers failed", async () => ({ state: "failed" as const }), /Phone setup failed/],
  ["setup throws", async () => { throw new Error("ssh ended"); }, /ssh ended/],
] as const) test(`130-A4: after an update that fails (${name}), the runner is asked again`, async () => {
  const phone = await phoneWith(setup);
  await assert.rejects(phone.upgrade(7, "p1"), error);
  assert.deepEqual(await phone.list(), ["apkUpload"], "setup can fail after it replaced the runner, so the old report must not serve");
  assert.equal(phone.asked(), 2);
  assert.deepEqual(phone.closed, [], "the connection stays after a failure");
  await assert.rejects(phone.upgrade(7, "p1"), error);
  assert.equal(phone.setups(), 2, "a failed update does not block the next try");
});

test("an update that works clears the report and closes the connection; one that still runs does not close it", async () => {
  for (const [state, closed] of [["ready", ["cs"]], ["working", []]] as const) {
    const phone = await phoneWith(async () => ({ state }));
    assert.deepEqual(await phone.upgrade(7, "p1"), { status: state });
    assert.deepEqual(await phone.list(), ["apkUpload"]);
    assert.deepEqual(phone.closed, closed);
  }
});

test("two updates of one phone at once run setup once, and an unknown phone runs none", async () => {
  const phone = await phoneWith(async () => ({ state: "ready" }));
  await Promise.all([phone.upgrade(7, "p1"), phone.upgrade(7, "p1")]);
  await assert.rejects(phone.upgrade(7, "p2"), /Phone not found/);
  assert.equal(phone.setups(), 1);
});
