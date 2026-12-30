import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { AdbError } from "../../phone/runner/adb-protocol.mjs";
import { createAndroidAdb } from "../../phone/runner/android-adb.mjs";
import { createAndroidDevice, type PhoneDevice } from "../../phone/runner/android-device.mjs";
import { createAndroidLifecycle } from "../../phone/runner/android-lifecycle.mjs";
import { createDeviceRoutes } from "../../phone/runner/routes.mjs";
import { createFakeDevice, fakeStream, settle, type PhoneControl } from "./fake-device.ts";

type Done = (error: Error | null, stdout: string | Buffer, stderr: string) => void;

/** The Android code with a stub in place of execFile, wired as in runner.mjs. */
function androidDevice(): { device: PhoneDevice; phone: PhoneControl } {
  let up = false;
  let captured = 0;
  let gate: Promise<void> | undefined;
  let script: { kind: string; done: Done } | undefined;
  const exec = async (cmd: string, args: string[], _options: object, done: Done) => {
    if (cmd === "bash") {
      const kind = args[0].endsWith("boot.sh") ? "boot" : "stop";
      phone.runs.push(kind);
      script = { kind, done };
      return;
    }
    const [command, ...rest] = args.slice(2);
    if (command === "exec-out") {
      const png = Buffer.from(`screen ${++captured}`);
      const wait = gate;
      gate = undefined;
      await wait;
      return up ? done(null, png, "") : done(new Error("device offline"), "", "");
    }
    if (rest[0] === "getprop") return done(null, up ? "1\n" : "\n", "");
    if (!up) return done(new Error("device offline"), "", "");
    phone.inputs.push(rest.slice(1).join(" ").replace("keyevent 3", "key home").replace("keyevent 4", "key back"));
    done(null, "", "");
  };
  async function end(kind: string, ok: boolean) {
    await settle();
    if (script?.kind !== kind) throw new Error(`no ${kind} runs now`);
    const { done } = script;
    script = undefined;
    done(ok ? null : new Error("exit 1"), "", "");
    await settle();
  }
  const phone: PhoneControl = {
    runs: [], inputs: [], touchesDown: new Set(),
    endBoot: how => { if (how !== "fails") up = how === "ready"; return end("boot", how !== "fails"); },
    endStop: how => { if (how === "stopped") up = false; return end("stop", how === "stopped"); },
    crash: () => { up = false; },
    captures: () => captured,
    slowCapture: () => { const { promise, resolve } = Promise.withResolvers<void>(); gate = promise; return resolve; },
    streamDies: () => streamDies(),
  };
  const { adb, script: runScript, booted } = createAndroidAdb({ sdk: "/sdk", root: "/no-such-folder", exec });
  const { hub, streamDies } = fakeStream(phone, () => device.screenChanged());
  const lifecycle = createAndroidLifecycle({ root: "/no-such-folder", script: runScript, booted,
    beforeBoot: () => device.closeViewers(), afterBoot: async () => {}, prepareStop: async () => {}, beforeStop: () => device.closeViewers(), onBoot: () => {} });
  const device = createAndroidDevice({ adb, lifecycle, hub });
  return { device, phone };
}

class Viewer extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  send() {}
  close() { if (this.readyState === 3) return; this.readyState = 3; this.emit("close"); }
  touch(action: string, pointer = 0) { this.emit("message", Buffer.from(JSON.stringify({ type: "touch", action, pointer, x: 1, y: 1, width: 10, height: 10 })), false); }
}

/** Runs one expectation on the fake phone and on the Android code. */
function onBoth(name: string, expect: (phone: ReturnType<typeof createFakeDevice> & { t: TestContext; boot: () => Promise<void>; watch: () => Promise<Viewer> }) => Promise<void>) {
  for (const [kind, create] of [["fake", createFakeDevice], ["Android", androidDevice]] as const) test(`${name} (${kind})`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const made = create();
    t.after(() => made.device.closeViewers());
    await expect({ ...made, t,
      boot: async () => { const boot = made.device.boot(); await made.phone.endBoot("ready"); assert.equal((await boot).booted, true); },
      watch: async () => { const viewer = new Viewer(); made.device.attach(viewer, "auto"); await settle(); return viewer; } });
  });
}

onBoth("readiness follows the phone, also when Android goes away by itself", async ({ device, phone }) => {
  assert.deepEqual(await device.readiness(), { booted: false, device: {} }, "nothing ran yet, so nothing is known");
  const boot = device.boot();
  await settle();
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "booting" } });
  await phone.endBoot("ready");
  await boot;
  assert.deepEqual(await device.readiness(), { booted: true, device: { state: "ready" } });
  phone.crash();
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "failed", reason: "android_not_answering" } });
  const stop = device.stop();
  await settle();
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "stopping" } });
  await phone.endStop("stopped");
  await stop;
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "stopped" } });
});

onBoth("two boots at once start the phone once and get the same result", async ({ device, phone, t }) => {
  const boots = [device.boot(), device.boot()];
  await settle();
  t.mock.timers.tick(9_000);
  await phone.endBoot("ready");
  assert.deepEqual(await Promise.all(boots), [{ booted: true, seconds: 9 }, { booted: true, seconds: 9 }]);
  assert.deepEqual(phone.runs, ["boot"]);
});

onBoth("a boot that fails rejects for each caller, and the next one tries again", async ({ device, phone }) => {
  const boots = Promise.allSettled([device.boot(), device.boot()]);
  await phone.endBoot("fails");
  assert.deepEqual((await boots).map(({ status }) => status), ["rejected", "rejected"]);
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "failed", reason: "boot_failed" } });
  const silent = device.boot();
  await phone.endBoot("silent");
  assert.equal((await silent).booted, false, "the start ended, but Android does not answer");
  assert.deepEqual(await device.readiness(), { booted: false, device: { state: "failed", reason: "android_not_ready" } });
  assert.deepEqual(phone.runs, ["boot", "boot"]);
});

onBoth("a repeated stop joins the first one, and works again after 60 s on a stopped phone", async ({ device, phone, boot, t }) => {
  await boot();
  const stops = [device.stop(), device.stop()];
  await phone.endStop("stopped");
  const stopped = { stopped: true, seconds: 0 };
  assert.deepEqual(await Promise.all(stops), [stopped, stopped]);
  t.mock.timers.tick(59_999);
  assert.deepEqual(await device.stop(), stopped);
  assert.deepEqual(phone.runs, ["boot", "stop"]);
  t.mock.timers.tick(1);
  const later = device.stop();
  await phone.endStop("stopped");
  assert.deepEqual(await later, stopped);
  assert.deepEqual(phone.runs, ["boot", "stop", "stop"]);
});

onBoth("a slow stop answers pending after 80 s and still runs, and the next call gets its result", async ({ device, phone, t }) => {
  const first = device.stop();
  await settle();
  t.mock.timers.tick(80_000);
  assert.deepEqual(await first, { stopped: false, pending: true });
  const second = device.stop();
  await phone.endStop("stopped");
  assert.deepEqual(await second, { stopped: true, seconds: 80 });
  assert.deepEqual(phone.runs, ["stop"]);
});

onBoth("a failed stop rejects, also for a caller that joins later", async ({ device, phone }) => {
  const first = assert.rejects(device.stop());
  await phone.endStop("fails");
  await first;
  await assert.rejects(device.stop());
  assert.deepEqual(phone.runs, ["stop"]);
  assert.deepEqual((await device.readiness()).device, { state: "failed", reason: "stop_failed" });
});

onBoth("a boot during a stop waits for it, and a later stop stops the phone again", async ({ device, phone }) => {
  const stop = device.stop();
  await settle();
  const boot = device.boot();
  await settle();
  assert.deepEqual(phone.runs, ["stop"]);
  await phone.endStop("stopped");
  await stop;
  const again = device.stop();
  await phone.endBoot("ready");
  await boot;
  await phone.endStop("stopped");
  assert.equal((await again).stopped, true);
  assert.deepEqual(phone.runs, ["stop", "boot", "stop"]);
});

onBoth("screenshots share one capture for 1 s", async ({ device, phone, boot, t }) => {
  await boot();
  const [a, b] = await Promise.all([device.screenshot(), device.screenshot()]);
  t.mock.timers.tick(999);
  const c = await device.screenshot();
  assert.deepEqual([b, c], [a, a]);
  assert.equal(phone.captures(), 1);
  t.mock.timers.tick(1);
  assert.notDeepEqual(await device.screenshot(), a);
  assert.equal(phone.captures(), 2);
});

onBoth("a screenshot after an input is new, also when the old capture still runs", async ({ device, phone, boot, watch }) => {
  await boot();
  const viewer = await watch();
  let last = await device.screenshot();
  for (const input of [() => device.tap(1, 2), () => device.swipe(1, 2, 3, 4, 50), () => device.key("back"), () => device.text("a"),
    async () => viewer.touch("down"), async () => device.screenChanged()]) {
    await input();
    const next = await device.screenshot();
    assert.notDeepEqual(next, last);
    last = next;
  }
  device.screenChanged();
  const release = phone.slowCapture();
  const old = device.screenshot();
  await device.tap(1, 2);
  const fresh = await device.screenshot();
  release();
  assert.notDeepEqual(await old, fresh);
  assert.deepEqual(await device.screenshot(), fresh, "the older capture does not replace the newer one");
});

onBoth("a phone that is off refuses input and screenshots, and a failed capture is not kept", async ({ device, phone, boot }) => {
  for (const work of [() => device.tap(1, 2), () => device.swipe(1, 2, 3, 4, 50), () => device.key("home"), () => device.text("a"), () => device.screenshot()])
    await assert.rejects(work(), /offline/);
  await boot();
  assert.ok(await device.screenshot());
  assert.deepEqual(phone.inputs, []);
});

onBoth("inputs reach Android in the order of the calls, and text that cannot be typed does not", async ({ device, phone, boot }) => {
  await boot();
  await assert.rejects(device.text("hi\nreboot"), AdbError);
  await Promise.all([device.tap(1, 2), device.text("a b;c"), device.key("home"), device.swipe(1, 2, 3, 4, 300), device.key("back"), device.tap(5, 6)]);
  assert.deepEqual(phone.inputs, ["tap 1 2", "text a%sb\\;c", "key home", "swipe 1 2 3 4 300", "key back", "tap 5 6"]);
});

onBoth("a viewer that leaves releases only the touch that it holds", async ({ device, phone, boot, watch }) => {
  await boot();
  assert.equal(device.viewers(), 0);
  const first = await watch(), second = await watch();
  assert.equal(device.viewers(), 2);
  first.touch("down"); second.touch("down");
  assert.equal(phone.touchesDown.size, 2);
  first.close();
  assert.equal(phone.touchesDown.size, 1);
  assert.equal(device.viewers(), 1);
});

onBoth("cleanup releases touches and is safe to repeat; a boot and a stop do it too", async ({ device, phone, boot, watch }) => {
  device.closeViewers();
  await boot();
  for (const close of [
    async () => { device.closeViewers(); device.closeViewers(); },
    boot,
    async () => { const stop = device.stop(); await phone.endStop("stopped"); await stop; },
  ]) {
    const viewer = await watch();
    viewer.touch("down");
    assert.equal(phone.touchesDown.size, 1);
    await close();
    assert.equal(phone.touchesDown.size, 0);
    assert.equal(viewer.readyState, 3);
    assert.equal(device.viewers(), 0);
  }
});

// #128 Q4. The release has no way to the phone any more. This is how it works today, not a wish.
onBoth("when the stream dies first, its viewers close and the held touch gets no release", async ({ device, phone, boot, watch }) => {
  await boot();
  const viewer = await watch();
  viewer.touch("down");
  phone.streamDies();
  assert.equal(viewer.readyState, 3);
  assert.equal(device.viewers(), 0);
  assert.equal(phone.touchesDown.size, 1);
});

test("a screenshot asks Android for a PNG as raw bytes, with a limit of 15 s", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
  const calls: { args: string[]; timeout: number; encoding: string }[] = [];
  const { adb } = createAndroidAdb({ sdk: "/sdk", root: "/no-such-folder",
    exec: (_cmd: string, args: string[], { timeout, encoding }: { timeout: number; encoding: string }, done: Done) => {
      calls.push({ args, timeout, encoding });
      done(null, encoding === "buffer" ? png : png.toString("utf8"), "");
    } });
  const device = createAndroidDevice({ adb, lifecycle: {} as never, hub: {} as never });
  assert.deepEqual(await device.screenshot(), png, "text decoding would damage the picture");
  assert.deepEqual(calls, [{ args: ["-s", "emulator-5554", "exec-out", "screencap", "-p"], timeout: 15_000, encoding: "buffer" }]);
});

test("the boot route passes the valid fields of its body on, and the stop route stops the phone", async () => {
  const calls: unknown[] = [];
  const routes = createDeviceRoutes({ boot: async (options: unknown) => { calls.push(options); return { booted: true, seconds: 3 }; },
    stop: async () => { calls.push("stop"); return { stopped: true, seconds: 1 }; } } as unknown as PhoneDevice);
  const operation = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(await routes["POST /boot"]({ attempt: "try-1", diagnosticOperation: operation, repairHome: true }), { booted: true, seconds: 3 });
  assert.deepEqual(await routes["POST /stop"](), { stopped: true, seconds: 1 });
  assert.deepEqual(calls, [{ attempt: "try-1", operation, repairHome: true }, "stop"]);
});

test("the routes give the device checked numbers and names, and a refused request never reaches it", async () => {
  const { device, phone } = createFakeDevice();
  const routes = createDeviceRoutes(device);
  const boot = device.boot();
  await phone.endBoot("ready");
  await boot;
  for (const work of [
    () => routes["POST /tap"]({ x: -1, y: 2 }), () => routes["POST /tap"]({ x: "1;id", y: 2 }), () => routes["POST /tap"]({ x: 1, y: 10_001 }),
    () => routes["POST /swipe"]({ x1: 1, y1: 1, x2: 1, y2: undefined }), () => routes["POST /swipe"]({ x1: 1, y1: 1, x2: 1, y2: 1, ms: 0.5 }),
    () => routes["POST /key"]({ key: "power" }), () => routes["POST /key"]({ key: "constructor" }), () => routes["POST /key"]({ key: undefined }),
    () => routes["POST /text"]({ text: "hi\nreboot" }), () => routes["POST /text"]({ text: 5 }),
  ]) await assert.rejects(work(), { status: 400 });
  assert.deepEqual(phone.inputs, []);
  assert.deepEqual(await routes["POST /tap"]({ x: "7", y: 8 }), { ok: true });
  assert.deepEqual(await routes["POST /swipe"]({ x1: 1, y1: 2, x2: 3, y2: 4 }), { ok: true });
  assert.deepEqual(await routes["POST /key"]({ key: "home" }), { ok: true });
  assert.deepEqual(await routes["POST /text"]({ text: "a b" }), { ok: true });
  assert.deepEqual(phone.inputs, ["tap 7 8", "swipe 1 2 3 4 300", "key home", "text a%sb"]);
  assert.deepEqual(await routes["GET /screenshot"](), { png: await device.screenshot() });
  phone.crash();
  await assert.rejects(routes["POST /text"]({ text: "a" }), (error: { status?: number }) => error.status === undefined, "a phone fault is not a bad request");
});
