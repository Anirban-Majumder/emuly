import assert from "node:assert/strict";
import { test } from "node:test";
import { COOLDOWN_AT, COOLDOWN_MS, createRepeatGuard, TIP_AT } from "./repeat-guard.ts";

const list = (...states: string[]) => ({ phones: states.map((state, i) => ({ id: `phone-${i}`, state })) });
const req = (path = "/v1/phones", key: string | null = "a", method = "GET") =>
  new Request(`https://emuly.test${path}`, { method, headers: key ? { authorization: `Bearer ${key}` } : {} });

/** One call through the guard, as the /v1 wrapper does it: "blocked", or what `seen` said. */
function setup() {
  let now = 1_000_000;
  const guard = createRepeatGuard(() => now);
  const call = async (body: unknown, request = req(), status = 200) => {
    now += 1_000;
    return guard.blocked(request) ? "blocked" as const : guard.seen(request, Response.json(body, { status }));
  };
  const repeat = async (times: number, body: unknown, request = () => req()) => {
    let last: Awaited<ReturnType<typeof call>> | undefined;
    for (let i = 0; i < times; i++) last = await call(body, request());
    return last;
  };
  return { guard, call, repeat, wait: (ms: number) => { now += ms; } };
}

test("equal answers get a tip, then a 60 s cooldown that never gets longer", async () => {
  const { guard, call, repeat, wait } = setup();
  const idle = list("stopped", "error");
  assert.deepEqual(await repeat(TIP_AT - 1, idle), { tip: false });
  assert.deepEqual(await call(idle), { tip: true });
  assert.deepEqual(await repeat(COOLDOWN_AT - TIP_AT, idle), { tip: true, report: { path: "GET /v1/phones", count: COOLDOWN_AT } });
  for (let round = 0; round < 5; round++) {
    const reply = guard.blocked(req())!;
    assert.equal(reply.status, 429);
    assert.equal(reply.headers.get("retry-after"), String(COOLDOWN_MS / 1000));
    const text = await reply.text();
    assert.equal(JSON.parse(text).error, "rate_limited");
    assert.ok(text.length < 500, `${text.length} bytes`);
    // Calls during the cooldown do not extend it.
    assert.equal(await call(idle), "blocked");
    wait(COOLDOWN_MS - 1_000);
    assert.deepEqual(await call(idle), { tip: true }, "one fresh answer after each cooldown, and no second log row");
  }
});

test("a late response cannot move the original deadline, even if it arrives after expiry", async () => {
  const { guard, repeat, wait } = setup();
  const idle = list("stopped");
  await repeat(29, idle);
  const reads = [req(), req(), req()];
  for (const r of reads) assert.equal(guard.blocked(r), undefined);
  await guard.seen(reads[0]!, Response.json(idle));
  wait(9_000);
  await guard.seen(reads[1]!, Response.json(idle));
  assert.equal(guard.blocked(req())?.headers.get("retry-after"), "51");
  wait(51_000);
  await guard.seen(reads[2]!, Response.json(idle));
  assert.equal(guard.blocked(req()), undefined);
});

test("successful writes clear counts without allowing a second daily report", async () => {
  const { call, repeat } = setup();
  await repeat(30, list("stopped"));
  await call({}, req("/v1/phones/p/start", "a", "POST"));
  assert.deepEqual(await repeat(30, list("stopped")), { tip: true });
});

test("a new answer ends the count, and other calls and callers are not blocked", async () => {
  const { guard, call, repeat, wait } = setup();
  await repeat(COOLDOWN_AT, list("stopped"));
  assert.ok(guard.blocked(req()));
  assert.equal(guard.blocked(req("/v1/phones", "b")), undefined);
  assert.equal(guard.blocked(req("/v1/phones/phone-0")), undefined);
  assert.equal(guard.blocked(req("/v1/phones/phone-0/ui")), undefined);
  assert.equal(guard.blocked(req("/v1/phones/phone-0?wait_for=ready")), undefined);
  wait(COOLDOWN_MS);
  assert.deepEqual(await call(list("stopped", "stopped")), { tip: false });
  assert.equal(guard.blocked(req()), undefined);
});

test("a successful change ends the cooldown at once; a failed one does not", async () => {
  const { guard, call, repeat } = setup();
  await repeat(COOLDOWN_AT, list("stopped"));
  await call({ error: "busy" }, req("/v1/phones/phone-0/start", "a", "POST"), 409);
  assert.ok(guard.blocked(req()));
  await call({ state: "booting" }, req("/v1/phones/phone-0/start", "a", "POST"), 202);
  assert.equal(guard.blocked(req()), undefined);
});

test("polling never counts while a phone runs or starts, with wait_for, for a browser, or on an error", async () => {
  const none = { tip: false };
  for (const state of ["running", "booting", "creating", "stopping"]) {
    assert.deepEqual(await setup().repeat(COOLDOWN_AT * 2, list("stopped", state)), none, state);
    assert.deepEqual(await setup().repeat(COOLDOWN_AT * 2, { id: "phone-0", state }, () => req("/v1/phones/phone-0")), none, state);
  }
  assert.deepEqual(await setup().repeat(COOLDOWN_AT * 2, { state: "stopped" }, () => req("/v1/phones/phone-0?wait_for=ready")), none);
  assert.deepEqual(await setup().repeat(COOLDOWN_AT * 2, list("stopped"), () => req("/v1/phones", null)), none);
  assert.deepEqual(await setup().repeat(COOLDOWN_AT * 2, list()), none, "no phones yet");
  const { call } = setup();
  for (let i = 0; i < COOLDOWN_AT * 2; i++) assert.deepEqual(await call({ error: "request_failed" }, req(), 502), none);
});

test("a program that asks once a minute is never slowed down", async () => {
  const { call, wait } = setup();
  for (let i = 0; i < 200; i++) { assert.notEqual(await call(list("stopped")), "blocked"); wait(59_000); }
});
