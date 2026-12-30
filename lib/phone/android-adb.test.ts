import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createAdbSlot, createAndroidAdb } from "../../phone/runner/android-adb.mjs";
import { adbArguments } from "../../phone/runner/adb-protocol.mjs";
import { createTextRoute } from "../../phone/runner/routes.mjs";

type Options = { timeout: number; maxBuffer: number; encoding: string; env?: unknown; signal?: AbortSignal };
type Reply = { stdout?: string | Buffer; stderr?: string | Buffer; error?: object; takesMs?: number };
type Done = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => void;

const ADB = join("/sdk", "platform-tools", "adb");
const KB = 1024;
const MB = KB * KB;

/** A stub of execFile that obeys `timeout` and `maxBuffer`, so a wrong limit changes the result. */
function setup(reply: Reply = {}) {
  const calls: { cmd: string; args: string[]; options: Options }[] = [];
  const exec = (cmd: string, args: string[], options: Options, done: Done) => {
    calls.push({ cmd, args, options });
    const { stdout = "", stderr = "", takesMs = 0 } = reply;
    const error = takesMs > options.timeout ? { killed: true, code: null, signal: "SIGTERM" }
      : stdout.length > options.maxBuffer ? { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" } : reply.error;
    queueMicrotask(() => done(error ? Object.assign(new Error("Command failed"), error) : null, stdout, stderr));
  };
  return { calls, android: createAndroidAdb({ sdk: "/sdk", root: "/emuly", exec }) };
}

test("each kind of call keeps its own time and output limit", async () => {
  const { calls, android } = setup();
  const { signal } = new AbortController();
  await android.run("openssl", ["x509"]);
  await android.adb(["shell", "id"]);
  await android.adb(["exec-out", "screencap", "-p"], { binary: true, timeout: 15_000, signal });
  await android.adbCapture(["shell", "id"], { timeout: 32_000 });
  await android.adbCapture(["shell", "cat x"], { timeout: 32_000, binary: true });
  await android.script("stop.sh");
  await android.script("boot.sh", { env: { EMULY_REPAIR_HOME: "1" } });
  await android.booted();
  const onPhone = (...args: string[]) => ["-s", "emulator-5554", ...args];
  const run = { signal: undefined, env: process.env, maxBuffer: 64 * MB, encoding: "utf8" };
  const capture = { timeout: 32_000, maxBuffer: 5 * MB, encoding: "utf8" };
  assert.deepEqual(calls, [
    { cmd: "openssl", args: ["x509"], options: { ...run, timeout: 60_000 } },
    { cmd: ADB, args: onPhone("shell", "id"), options: { ...run, timeout: 60_000 } },
    { cmd: ADB, args: onPhone("exec-out", "screencap", "-p"), options: { ...run, timeout: 15_000, encoding: "buffer", signal } },
    { cmd: ADB, args: onPhone("shell", "id"), options: capture },
    { cmd: ADB, args: onPhone("shell", "cat x"), options: { ...capture, encoding: "buffer" } },
    { cmd: "bash", args: [join("/emuly", "scripts", "stop.sh")], options: { ...run, timeout: 600_000 } },
    { cmd: "bash", args: [join("/emuly", "scripts", "boot.sh")], options: { ...run, timeout: 600_000, env: { EMULY_REPAIR_HOME: "1" } } },
    { cmd: ADB, args: onPhone("shell", "getprop", "sys.boot_completed"), options: { ...run, timeout: 5_000 } },
  ]);
});

test("a caller's command: success and a non-zero exit are both data", async () => {
  const capture = (reply: Reply) => setup(reply).android.adbCapture(["shell", "x"], { timeout: 1_000 });
  assert.deepEqual(await capture({ stdout: "ok", stderr: "warn" }), { exitCode: 0, stdout: "ok", stderr: "warn" });
  assert.deepEqual(await capture({ error: { code: 7 }, stderr: Buffer.from("no") }), { exitCode: 7, stdout: "", stderr: "no" });
  assert.deepEqual(await capture({ error: { code: null, signal: "SIGSEGV" } }), { exitCode: 1, stdout: "", stderr: "" });
  assert.equal((await capture({ stdout: "x".repeat(5 * MB) })).stdout.length, 5 * MB, "exactly 5 MB still fits");
});

test("a caller's command: a timeout, too much output and a missing adb each say if it ran", async () => {
  for (const [reply, expected] of [
    [{ takesMs: 7_001 }, { status: 504, ran: "unknown", message: "adb timed out after 7 s. The command may have run." }],
    [{ stdout: "x".repeat(5 * MB + 1) }, { status: 413, ran: true, message: "adb output was larger than 5 MB. Narrow the command." }],
    [{ error: { code: "ENOENT" } }, { status: 503, ran: false, message: "adb is not available in this codespace." }],
  ] as const) await assert.rejects(setup(reply).android.adbCapture(["shell", "x"], { timeout: 7_000 }), expected);
});

test("a runner command that fails, runs too long or prints too much rejects with its output", async () => {
  await assert.rejects(setup({ error: { code: 1 }, stdout: "part", stderr: "offline" }).android.adb(["shell", "x"]), { code: 1, stdout: "part", stderr: "offline" });
  await assert.rejects(setup({ takesMs: 60_001 }).android.adb(["shell", "x"]), { killed: true });
  await assert.rejects(setup({ stdout: "x".repeat(64 * MB + 1) }).android.adb(["shell", "x"]), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
  await assert.rejects(setup({ takesMs: 600_001 }).android.script("stop.sh"), { killed: true });
});

test("Android is ready only when the phone answers 1 within 5 s", async () => {
  assert.equal(await setup({ stdout: "1\r\n" }).android.booted(), true);
  for (const reply of [{ stdout: "\n" }, { stdout: "0\n" }, { stdout: "1\n", takesMs: 5_001 }, { error: { code: "ENOENT" } }])
    assert.equal(await setup(reply).android.booted(), false);
});

test("a rejected request never reaches the executor", async () => {
  const { calls, android } = setup();
  const text = createTextRoute(android);
  for (const bad of [undefined, 5, ""]) await assert.rejects(text({ text: bad as string }), { status: 400 });
  for (const bad of [undefined, [], ["root"], ["-s", "other", "shell", "id"], ["shell", 5], ["forward", "tcp:1", "tcp:2"]])
    assert.throws(() => adbArguments(bad));
  const slot = createAdbSlot();
  const request = async () => {
    const release = slot.take();
    try { return await android.adbCapture(["shell", "id"], { timeout: 1_000 }); } finally { release(); }
  };
  const first = request();
  await assert.rejects(request(), { status: 409, ran: false });
  await first;
  assert.equal(calls.length, 1, "only the first command ran");
});

test("one slot: a caller refuses at once, a file fetch waits, and both show as busy", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const slot = createAdbSlot();
  const release = slot.take();
  assert.equal(slot.busy(), true);
  let ran = false;
  const fetch = slot.wait(async () => { ran = true; assert.equal(slot.busy(), true); assert.throws(() => slot.take(), { status: 409 }); throw new Error("push failed"); });
  release();
  assert.equal(ran, false, "the fetch looks again after 500 ms");
  t.mock.timers.tick(500);
  await assert.rejects(fetch, /push failed/);
  assert.equal(slot.busy(), false, "a failed fetch gives the slot back");
});

test("a file fetch gives up when the slot is busy for more than 60 s", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const slot = createAdbSlot();
  const release = slot.take();
  const errors: { code?: string }[] = [];
  const fetch = slot.wait(async () => assert.fail("the slot was never free")).catch(error => { errors.push(error); });
  for (let i = 0; i < 120; i++) { t.mock.timers.tick(500); await Promise.resolve(); }
  assert.equal(errors.length, 0, "60 s is still allowed");
  t.mock.timers.tick(500);
  await fetch;
  assert.equal(errors[0]?.code, "adb_busy");
  assert.equal(slot.busy(), true, "the command that holds the slot keeps it");
  release();
});

test("a UI dump is refused until the last adb uiautomator call ends", () => {
  const slot = createAdbSlot();
  const ends = [slot.startDump(), slot.startDump()];
  ends[0]();
  assert.equal(slot.dumping(), true);
  ends[1]();
  assert.equal(slot.dumping(), false);
});
