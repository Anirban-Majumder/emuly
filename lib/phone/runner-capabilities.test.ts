import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunnerCapabilities, CAPABILITIES_LIMIT, CAPABILITIES_TTL_MS, sharedCapabilityStore, type CapabilityStore } from "./runner-capabilities.ts";
import { appsCheck, type Capabilities } from "./apps-runner-gate.ts";

/** One Apps call as the API makes it: the feature check, then the phone. */
const appsCalls = (capabilities: Capabilities, phone: (userId: number, id: string, path: string) => Promise<Response>) =>
  async (userId: number, id: string, path: string, options?: { json?: Record<string, unknown> }) => {
    const { refused } = await appsCheck(capabilities)(userId, id, path, options, { agent: false, panel: false });
    return refused ? Response.json(refused.body, { status: refused.status }) : phone(userId, id, path);
  };

const FULL = ["apkUpload", "fileFetch", "urlInstall"];
const listOf = async (cache: ReturnType<typeof createRunnerCapabilities>, ...args: Parameters<typeof cache.report>) => (await cache.report(...args)).capabilities;

test("Apps calls ask the runner for /health once, not once per upload chunk", async () => {
  let clock = 0, calls = 0;
  let answer = () => Response.json({ ok: true, capabilities: FULL });
  const capabilities = createRunnerCapabilities(async () => { calls += 1; return answer(); }, () => clock);

  for (let chunk = 0; chunk < 3; chunk++) assert.deepEqual(await listOf(capabilities, 7, "p1"), FULL);
  assert.equal(calls, 1, "three chunks, one /health");

  await listOf(capabilities, 7, "p2");
  assert.equal(calls, 2, "each phone has its own entry");

  clock = CAPABILITIES_TTL_MS + 1;
  await listOf(capabilities, 7, "p1");
  assert.equal(calls, 3, "after 5 minutes /health is asked again");

  capabilities.forget(7, "p1");
  await listOf(capabilities, 7, "p1");
  assert.equal(calls, 4, "a runner upgrade clears the entry");

  answer = () => Response.json({ ok: true, capabilities: ["apkUpload"] });
  capabilities.forget(7, "p1");
  await listOf(capabilities, 7, "p1", ["fileFetch"]);
  await listOf(capabilities, 7, "p1", ["fileFetch"]);
  assert.equal(calls, 6, "an old runner is asked again before each refusal, so its update works at once");

  answer = () => new Response("down", { status: 502 });
  capabilities.forget(7, "p1");
  assert.deepEqual(await listOf(capabilities, 7, "p1"), [], "a failed /health gives no capabilities");
  answer = () => Response.json({ ok: true, capabilities: FULL });
  assert.deepEqual(await listOf(capabilities, 7, "p1"), FULL, "a failed /health is not kept");
});

test("the Apps runner call asks /health once over 3 upload chunks", async () => {
  let health = 0;
  const paths: string[] = [];
  let answer = FULL;
  const capabilities = createRunnerCapabilities(async () => { health += 1; return Response.json({ ok: true, capabilities: answer }); }, () => 0);
  const runner = appsCalls(capabilities, async (_userId, _id, path: string) => { paths.push(path); return new Response("ok"); });
  for (let chunk = 0; chunk < 3; chunk++) assert.equal((await runner(7, "p1", "/app-installs/u1/content")).status, 200);
  assert.equal(health, 1);
  answer = ["apkUpload"];
  const refused = await runner(7, "p2", "/file-fetches");
  assert.equal(refused.status, 503, "a runner without fileFetch is told to update");
  assert.equal((await refused.json()).error, "runner_update_required");
  assert.deepEqual(paths, ["/app-installs/u1/content", "/app-installs/u1/content", "/app-installs/u1/content"]);
});

test("apps/open with restart or clear_data needs a runner with appReset", async () => {
  let answer = ["appLaunch"];
  const capabilities = createRunnerCapabilities(async () => Response.json({ ok: true, capabilities: answer }), () => 0);
  const paths: string[] = [];
  const runner = appsCalls(capabilities, async (_userId, _id, path: string) => { paths.push(path); return new Response("ok"); });
  const refused = await runner(7, "p1", "/apps/open", { json: { packageId: "com.example.app", clear_data: true } });
  assert.equal(refused.status, 503, "an old runner would ignore clear_data and report success");
  assert.equal((await refused.json()).error, "runner_update_required");
  assert.equal((await runner(7, "p1", "/apps/open", { json: { packageId: "com.example.app" } })).status, 200, "a plain open still works");
  answer = ["appLaunch", "appReset"];
  assert.equal((await runner(7, "p2", "/apps/open", { json: { packageId: "com.example.app", restart: true } })).status, 200);
  assert.deepEqual(paths, ["/apps/open", "/apps/open"]);
});

test("app-installs refuses flags before calling an old runner", async () => {
  const calls: string[] = [];
  const runner = appsCalls({ report: async (_, id) => ({ status: "ok", version: null, capabilities: ["urlInstall", ...(id === "old" ? [] : ["apkInstallFlags"])] }) },
    async (_, id) => { calls.push(id); return new Response("ok"); });
  for (const json of [{ grantPermissions: true }, { abi: "x86_64" }]) {
    const refused = await runner(7, "old", "/app-installs", { json });
    assert.equal(refused.status, 503);
    const body = await refused.json();
    assert.equal(body.error, "runner_update_required");
    assert.match(body.message, /APK not installed.*apps\/update/);
    assert.ok((await runner(7, "new", "/app-installs", { json })).ok);
  }
  assert.ok((await runner(7, "old", "/app-installs", { json: {} })).ok);
  assert.deepEqual(calls, ["new", "new", "old"]);
});

/** A fake runner: `answer` is its /health reply, `calls` counts the requests. */
function fakeRunner(answer: () => Response | Promise<Response>, store?: CapabilityStore) {
  const runner = { answer, calls: 0, clock: 0 };
  return Object.assign(runner, { cache: createRunnerCapabilities(async () => { runner.calls += 1; return runner.answer(); }, () => runner.clock, store) });
}
const report = (capabilities: unknown, version = 124) => () => Response.json({ ok: true, version, capabilities });

test("130-A1: a runner with only streaming is asked once in 20 calls", async () => {
  const runner = fakeRunner(report(["sharedStream", "agentStream"]));
  for (let call = 0; call < 20; call++) assert.deepEqual(await listOf(runner.cache, 7, "p1", ["agentStream"]), ["sharedStream", "agentStream"]);
  assert.equal(runner.calls, 1);
  assert.deepEqual(await runner.cache.report(7, "p1"), { status: "ok", version: 124, capabilities: ["sharedStream", "agentStream"] });
});

test("130-A1: an empty list is a valid report that permits nothing", async () => {
  const runner = fakeRunner(report([]));
  for (let call = 0; call < 20; call++) assert.equal((await runner.cache.report(7, "p1")).status, "ok");
  assert.equal(runner.calls, 1);
  assert.deepEqual(await listOf(runner.cache, 7, "p1", ["agentStream"]), []);
  assert.equal(runner.calls, 2, "a call that needs a feature asks again before the refusal");
});

test("130-A2: at the limit the oldest entry leaves, and a renewed entry evicts nothing", async () => {
  const runner = fakeRunner(report(["agentStream"]));
  for (let phone = 0; phone < CAPABILITIES_LIMIT; phone++) await listOf(runner.cache, 7, `p${phone}`);
  await listOf(runner.cache, 7, "p5", ["fileFetch"]);
  assert.equal(runner.calls, CAPABILITIES_LIMIT + 1);
  await listOf(runner.cache, 7, "p0");
  assert.equal(runner.calls, CAPABILITIES_LIMIT + 1, "p0 is still kept");
  await listOf(runner.cache, 7, "one-more");
  await listOf(runner.cache, 7, "p1");
  await listOf(runner.cache, 7, "p5");
  assert.equal(runner.calls, CAPABILITIES_LIMIT + 2, "p1 and p5 are still kept");
  await listOf(runner.cache, 7, "p0");
  assert.equal(runner.calls, CAPABILITIES_LIMIT + 3, "p0 was the oldest");
});

test("130-A2: two users with the same phone id never share an entry", async () => {
  const asked: number[] = [];
  const cache = createRunnerCapabilities(async userId => { asked.push(userId); return userId === 7 ? report(FULL)() : new Response("not yours", { status: 404 }); }, () => 0);
  assert.deepEqual(await listOf(cache, 7, "p1"), FULL);
  assert.deepEqual(await listOf(cache, 8, "p1"), []);
  cache.forget(8, "p1");
  assert.deepEqual(await listOf(cache, 7, "p1"), FULL);
  assert.deepEqual(asked, [7, 8], "user 8 did not get or clear the entry of user 7");
});

for (const [name, answer, version, status = "failed"] of [
  ["a 502", () => new Response(JSON.stringify({ ok: true, capabilities: FULL }), { status: 502 }), null],
  ["a sign-in page with status 200", () => new Response("<html>Sign in</html>"), null],
  ["JSON null", () => Response.json(null), null],
  ["{ ok: true } alone", () => Response.json({ ok: true }), null, "incomplete"],
  ["a version with no capabilities, as from the first runners", () => Response.json({ ok: true, version: 3 }), 3, "incomplete"],
  ["ok: false", () => Response.json({ ok: false, version: 124, capabilities: FULL }), 124],
  ["a list that is a string", report("apkUpload fileFetch"), 124],
  ["a list with a number in it", report([...FULL, 5]), 124],
] as [string, () => Response, number | null, string?][]) {
  test(`130-A3: ${name} gives no capability and is not kept`, async () => {
    const runner = fakeRunner(answer);
    assert.deepEqual(await runner.cache.report(7, "p1"), { status, version, capabilities: [] });
    await listOf(runner.cache, 7, "p1");
    assert.equal(runner.calls, 2, "asked again");
    runner.answer = report(FULL);
    assert.deepEqual(await listOf(runner.cache, 7, "p1"), FULL, "works as soon as the runner answers");
  });
}

test("130-A3: an error from the request reaches the caller and is not kept", async () => {
  const runner = fakeRunner(() => { throw new Error("Phone is not available"); });
  await assert.rejects(listOf(runner.cache, 7, "p1"), /not available/);
  runner.answer = report(FULL);
  assert.deepEqual(await listOf(runner.cache, 7, "p1"), FULL);
});

test("130-A4: a removed feature passes for at most the TTL, counted from the request", async () => {
  const runner = fakeRunner(async () => { runner.clock += 9_000; return report(["fileFetch"])(); });
  await listOf(runner.cache, 7, "p1");
  runner.answer = report(["apkUpload"]);
  runner.clock = CAPABILITIES_TTL_MS - 1;
  assert.deepEqual(await listOf(runner.cache, 7, "p1", ["fileFetch"]), ["fileFetch"]);
  runner.clock = CAPABILITIES_TTL_MS;
  assert.deepEqual(await listOf(runner.cache, 7, "p1", ["fileFetch"]), ["apkUpload"]);
});

test("130-A4: a second copy of the module, as Next loads it, gets the same store", async () => {
  const path = "./runner-capabilities.ts?copy";
  const copy = await import(path) as { sharedCapabilityStore: typeof sharedCapabilityStore };
  assert.notEqual(copy.sharedCapabilityStore, sharedCapabilityStore);
  assert.equal(copy.sharedCapabilityStore(), sharedCapabilityStore());
});

test("130-A4: with one store, a forget from Apps clears the entry of the stream tickets", async () => {
  const store: CapabilityStore = { entries: new Map(), forgets: 0 };
  const apps = fakeRunner(report(["agentStream"]), store), stream = fakeRunner(report([]), store);
  await listOf(apps.cache, 7, "p1");
  assert.deepEqual(await listOf(stream.cache, 7, "p1", ["agentStream"]), ["agentStream"]);
  assert.equal(stream.calls, 0, "the second route uses the first route's answer");
  apps.cache.forget(7, "p1");
  assert.deepEqual(await listOf(stream.cache, 7, "p1"), []);
  assert.equal(stream.calls, 1);
  await listOf(apps.cache, 7, "p2");
  apps.cache.forget(7, "p1");
  await listOf(apps.cache, 7, "p2");
  assert.equal(apps.calls, 2, "another phone of this user keeps its entry");
});

test("130-A4: a failed question uses what is kept when it ends, not what was kept when it began", async () => {
  const cases: [string, (runner: ReturnType<typeof fakeRunner>) => unknown, "ok" | "failed", string[]][] = [
    ["forgotten", ({ cache }) => cache.forget(7, "p1"), "failed", []],
    ["replaced by a better report", runner => { runner.answer = report(["appsInventory", "apkUpload"]); return listOf(runner.cache, 7, "p1", ["apkUpload"]); }, "ok", ["appsInventory", "apkUpload"]],
    ["replaced by a report without the needed name", runner => { runner.answer = report(["links"], 60); return listOf(runner.cache, 7, "p1", ["links"]); }, "failed", []],
    ["expired", runner => { runner.clock = CAPABILITIES_TTL_MS; }, "failed", []],
    ["not changed", () => {}, "ok", ["appsInventory"]],
  ];
  for (const [name, meanwhile, status, capabilities] of cases) {
    let fail!: (response: Response) => void;
    const runner = fakeRunner(report(["appsInventory"], 60));
    await listOf(runner.cache, 7, "p1");
    runner.answer = () => new Promise<Response>(resolve => { fail = resolve; });
    const late = runner.cache.report(7, "p1", ["appsInventory"], ["apkUpload"]);
    await meanwhile(runner);
    fail(new Response("down", { status: 502 }));
    const { status: got, capabilities: list } = await late;
    assert.deepEqual({ got, list: [...list] }, { got: status, list: capabilities }, name);
  }
});

test("130-A4: an answer that was on its way during a forget is not kept", async () => {
  let reply!: (response: Response) => void;
  const runner = fakeRunner(() => new Promise<Response>(resolve => { reply = resolve; }));
  const early = listOf(runner.cache, 7, "p1");
  runner.cache.forget(7, "p1");
  reply(report(["fileFetch"])());
  await early;
  runner.answer = report(["apkUpload"]);
  assert.deepEqual(await listOf(runner.cache, 7, "p1", ["fileFetch"]), ["apkUpload"]);
  assert.equal(runner.calls, 2);
});

test("130-A5: a new action works at once after another process updated the runner", async () => {
  const runner = fakeRunner(report(["appsInventory"], 60));
  const apps = appsCalls(runner.cache, async () => new Response("ok"));
  assert.equal((await apps(7, "p1", "/apps")).status, 200);
  assert.equal((await apps(7, "p1", "/file-fetches")).status, 503);
  assert.equal(runner.calls, 2);
  runner.answer = report(FULL);
  assert.equal((await apps(7, "p1", "/file-fetches")).status, 200, "no forget, no wait");
  assert.equal(runner.calls, 3);
});

test("130-A5: a refusal on a cold cache asks once, and a limited runner takes 20 upload chunks with one /health", async () => {
  const runner = fakeRunner(report(["apkUpload"], 60));
  const apps = appsCalls(runner.cache, async () => new Response("ok"));
  assert.equal((await apps(7, "cold", "/file-fetches")).status, 503);
  assert.equal(runner.calls, 1);
  for (let chunk = 0; chunk < 20; chunk++) assert.equal((await apps(7, "p1", "/app-installs/u1/content")).status, 200);
  assert.equal(runner.calls, 2);
});
