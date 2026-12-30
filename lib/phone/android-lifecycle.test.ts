import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAndroidLifecycle } from "../../phone/runner/android-lifecycle.mjs";
import { bootOptions } from "../../phone/runner/routes.mjs";

type Env = Record<string, string | undefined>;
type Script = { name: string; env?: Env; end: () => void; fail: () => void };

/** Lets every queued promise step and file read finish. The mock timers do not touch setImmediate. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const root = mkdtempSync(join(tmpdir(), "emuly-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /** Every step in order: "boot.sh", "boot.sh ended", "afterBoot" and so on. */
  const steps: string[] = [];
  const running: Script[] = [];
  const events: unknown[][] = [];
  let up = false;
  const step = (name: string) => () => { steps.push(name); };
  const lifecycle = createAndroidLifecycle({
    root, booted: async () => up,
    script: (name, options) => {
      steps.push(name);
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      running.push({ name, env: options?.env, end: () => { steps.push(`${name} ended`); up = name === "boot.sh"; resolve(); },
        fail: () => { steps.push(`${name} failed`); reject(new Error("exit 1")); } });
      return promise;
    },
    beforeBoot: step("beforeBoot"), afterBoot: async () => step("afterBoot")(),
    prepareStop: async () => step("prepareStop")(), beforeStop: step("beforeStop"),
    onBoot: (...event) => { events.push(event); },
  });
  /** The script that runs now. */
  const next = async (name: string) => {
    await settle();
    const script = running.shift();
    assert.equal(script?.name, name);
    return script!;
  };
  const scripts = () => steps.filter(name => name.endsWith(".sh"));
  return { lifecycle, next, scripts, steps, events, root, running };
}

test("two boots at once run boot.sh once and report the newer attempt", async t => {
  const f = setup(t);
  const boots = [f.lifecycle.boot({ attempt: "a1" }), f.lifecycle.boot({ attempt: "a2" })];
  assert.equal(f.lifecycle.booting(), true);
  assert.equal(f.lifecycle.work(), 2, "the queued work and the boot itself");
  const script = await f.next("boot.sh");
  t.mock.timers.tick(12_000);
  script.end();
  assert.deepEqual(await Promise.all(boots), [{ booted: true, seconds: 12 }, { booted: true, seconds: 12 }]);
  await settle();
  assert.deepEqual(f.steps, ["beforeBoot", "boot.sh", "boot.sh ended", "afterBoot"]);
  assert.deepEqual(f.events, [[true, "a2", undefined]]);
  assert.equal(f.lifecycle.booting(), false);
  assert.equal(f.lifecycle.work(), 0);
});

test("a failed boot reports it, keeps the attempt, and the next boot runs again", async t => {
  const f = setup(t);
  const first = f.lifecycle.boot({ attempt: "a1" });
  (await f.next("boot.sh")).fail();
  await assert.rejects(first, /exit 1/);
  await settle();
  assert.ok(!f.steps.includes("afterBoot"));
  const second = f.lifecycle.boot();
  (await f.next("boot.sh")).end();
  assert.equal((await second).booted, true);
  assert.deepEqual(f.events, [[false, "a1", undefined], [true, "a1", undefined]]);
});

test("boot.sh gets the repair flag and the operation id only when the request is valid", async t => {
  const f = setup(t);
  const id = "0123456789abcdef".repeat(2);
  for (const [body, repair, diagnostics, operation] of [
    [{ repairHome: true, diagnosticOperation: id }, "1", "1", id],
    [{ repairHome: "true", diagnosticOperation: `${id}0` }, "0", "0", "disabled"],
    [{}, "0", "0", "disabled"],
  ] as const) {
    const boot = f.lifecycle.boot(bootOptions(body));
    const script = await f.next("boot.sh");
    assert.deepEqual([script.env?.EMULY_REPAIR_HOME, script.env?.EMULY_DIAGNOSTICS, script.env?.PH_OPERATION_ID], [repair, diagnostics, operation]);
    assert.equal(script.env?.PATH, process.env.PATH, "the script keeps the runner's environment");
    script.end();
    await boot;
    await settle();
  }
  assert.equal(bootOptions({ attempt: "x".repeat(40) }).attempt, "x".repeat(40));
  for (const attempt of ["x".repeat(41), 5, undefined]) assert.equal(bootOptions({ attempt }).attempt, undefined);
});

test("the boot note is one of the known words and belongs to the last boot only", async t => {
  const f = setup(t);
  for (const [text, note] of [["restarted\n", "restarted"], ["still_missing", "still_missing"], ["not_repaired", "not_repaired"], ["$(id)", undefined]] as const) {
    writeFileSync(join(f.root, ".boot-note"), text);
    const boot = f.lifecycle.boot({ attempt: "a" });
    const script = await f.next("boot.sh");
    assert.equal(f.lifecycle.bootNote(), undefined, "a new boot forgets the old note");
    script.end();
    assert.equal((await boot).note, note);
    assert.equal(f.lifecycle.bootNote(), note);
    assert.deepEqual(f.events.at(-1), [true, "a", note]);
    await settle();
  }
});

test("two stops at once run stop.sh once, and a stop within 60 s joins that result", async t => {
  const f = setup(t);
  const stops = [f.lifecycle.stop(), f.lifecycle.stop()];
  const script = await f.next("stop.sh");
  assert.equal(f.lifecycle.work(), 2);
  t.mock.timers.tick(3_000);
  script.end();
  const stopped = { stopped: true, seconds: 3 };
  assert.deepEqual(await Promise.all(stops), [stopped, stopped]);
  t.mock.timers.tick(59_999);
  assert.deepEqual(await f.lifecycle.stop(), stopped);
  assert.equal(f.lifecycle.work(), 1, "the join window counts as work");
  assert.deepEqual(f.steps, ["prepareStop", "beforeStop", "stop.sh", "stop.sh ended"]);
  t.mock.timers.tick(1);
  assert.equal(f.lifecycle.work(), 0);
  const later = f.lifecycle.stop();
  (await f.next("stop.sh")).end();
  assert.equal((await later).stopped, true);
  assert.equal(f.scripts().length, 2);
});

test("a stop answers after 80 s while stop.sh still runs, and a later stop gets its result", async t => {
  const f = setup(t);
  let answer: object | undefined;
  const first = f.lifecycle.stop().then(result => { answer = result; });
  const script = await f.next("stop.sh");
  t.mock.timers.tick(79_999);
  await settle();
  assert.equal(answer, undefined);
  t.mock.timers.tick(1);
  await first;
  assert.deepEqual(answer, { stopped: false, pending: true });
  const second = f.lifecycle.stop();
  t.mock.timers.tick(20_000);
  script.end();
  assert.deepEqual(await second, { stopped: true, seconds: 100 });
  assert.deepEqual(f.scripts(), ["stop.sh"]);
});

test("a boot during a stop runs after it, and the next stop stops Android again", async t => {
  const f = setup(t);
  const stop = f.lifecycle.stop();
  const stopping = await f.next("stop.sh");
  const boot = f.lifecycle.boot();
  const joined = f.lifecycle.stop();
  await settle();
  assert.deepEqual(f.scripts(), ["stop.sh"], "boot.sh waits for stop.sh");
  stopping.end();
  assert.equal((await stop).stopped, true);
  assert.equal((await joined).stopped, true);
  const booting = await f.next("boot.sh");
  const again = f.lifecycle.stop();
  await settle();
  assert.deepEqual(f.scripts(), ["stop.sh", "boot.sh"], "stop.sh waits for boot.sh");
  booting.end();
  await boot;
  (await f.next("stop.sh")).end();
  assert.equal((await again).stopped, true);
  assert.deepEqual(f.scripts(), ["stop.sh", "boot.sh", "stop.sh"]);
});

test("a boot after a finished stop ends the 60 s join", async t => {
  const f = setup(t);
  const stop = f.lifecycle.stop();
  (await f.next("stop.sh")).end();
  await stop;
  const boot = f.lifecycle.boot();
  (await f.next("boot.sh")).end();
  await boot;
  const again = f.lifecycle.stop();
  // The timer of the first stop fires now. It must not clear this newer stop.
  t.mock.timers.tick(60_000);
  const joined = f.lifecycle.stop();
  (await f.next("stop.sh")).end();
  assert.deepEqual(await again, await joined);
  assert.deepEqual(f.scripts(), ["stop.sh", "boot.sh", "stop.sh"]);
});

test("a restart shares the stop and the boot of a user", async t => {
  const f = setup(t);
  const restart = f.lifecycle.restart({ attempt: "w1" });
  const stop = f.lifecycle.stop();
  const stopping = await f.next("stop.sh");
  t.mock.timers.tick(80_000);
  assert.deepEqual(await stop, { stopped: false, pending: true });
  await settle();
  assert.deepEqual(f.scripts(), ["stop.sh"], "a pending answer is not the end of the stop");
  // A boot that only waits for the lock would still run when this stop fails.
  assert.equal(f.lifecycle.booting(), false);
  stopping.end();
  const booting = await f.next("boot.sh");
  const boot = f.lifecycle.boot({ attempt: "u1" });
  booting.end();
  await Promise.all([restart, boot]);
  assert.deepEqual(f.scripts(), ["stop.sh", "boot.sh"]);
  assert.deepEqual(f.events, [[true, "u1", undefined]]);
});

test("a restart does not boot when the stop fails", async t => {
  const f = setup(t);
  const restart = f.lifecycle.restart();
  (await f.next("stop.sh")).fail();
  await assert.rejects(restart, /exit 1/);
  await settle();
  assert.deepEqual(f.scripts(), ["stop.sh"]);
});

test("other exclusive work, such as an app install, never overlaps a boot, and a failure frees the lock", async t => {
  const f = setup(t);
  const install = Promise.withResolvers<void>();
  const held = f.lifecycle.exclusive(() => install.promise);
  const boot = f.lifecycle.boot();
  await settle();
  assert.deepEqual(f.scripts(), []);
  assert.equal(f.lifecycle.work(), 3);
  install.reject(new Error("install failed"));
  await assert.rejects(held, /install failed/);
  (await f.next("boot.sh")).end();
  assert.equal((await boot).booted, true);
});
