import { inputTextArg } from "../../phone/runner/adb-protocol.mjs";
import type { PhoneDevice } from "../../phone/runner/android-device.mjs";
import type { Device } from "../../phone/runner/device-state.mjs";
import { createHub } from "../../phone/runner/scrcpy-hub.mjs";

/** How a boot ends. "silent": boot.sh ends well, but Android does not answer. */
export type BootEnd = "ready" | "silent" | "fails";

/** What a test does to the phone behind a PhoneDevice, and what it can see there. */
export type PhoneControl = {
  /** Boots and stops that ran, in order. */
  runs: string[];
  /** Ends the boot or stop that runs now. */
  endBoot: (how: BootEnd) => Promise<void>;
  endStop: (how: "stopped" | "fails") => Promise<void>;
  /** Android goes away with no stop. */
  crash: () => void;
  /** Input that Android took, in order. */
  inputs: string[];
  /** Screen captures that started. */
  captures: () => number;
  /** Makes only the next capture wait until the returned function runs. */
  slowCapture: () => () => void;
  /** Pointer IDs of the touches that Android has down now. */
  touchesDown: Set<number>;
  /** The scrcpy server dies. */
  streamDies: () => void;
};

/** Lets every queued promise step finish. Mock timers do not touch setImmediate. */
export const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

/**
 * The stream of a phone in memory, for the real scrcpy hub. As in scrcpy.mjs, a closed session drops what is written to it.
 * The hub is not Android code, so the fake phone uses it as it is.
 */
export function fakeStream(phone: Pick<PhoneControl, "touchesDown">, screenChanged: () => void) {
  const live = new Set<() => void>();
  const hub = createHub({ onInput: screenChanged, open: async () => {
    let open = true;
    const closed: (() => void)[] = [];
    const close = () => { if (!open) return; open = false; live.delete(close); for (const listener of closed) listener(); };
    live.add(close);
    return {
      writableLength: 0, close,
      on: (event: string, listener: () => void) => { if (event === "close") closed.push(listener); },
      write: (bytes: Buffer) => {
        if (!open || bytes[0] !== 2) return;
        const pointer = Number(bytes.readBigUInt64BE(2));
        if (bytes[1] === 0) phone.touchesDown.add(pointer); else if (bytes[1] !== 2) phone.touchesDown.delete(pointer);
      },
    };
  } });
  return { hub, streamDies: () => { for (const close of [...live]) close(); } };
}

/**
 * A phone in memory with its own boot, stop and screenshot rules. phone-device.test.ts holds it to the same
 * expectations as the Android code: a fake that is kinder than a phone hides bugs.
 */
export function createFakeDevice(): { device: PhoneDevice; phone: PhoneControl } {
  let up = false;
  let known: Device = {};
  let lock: Promise<unknown> = Promise.resolve();
  let work: PromiseWithResolvers<string> | undefined;
  let boot: Promise<{ booted: boolean; seconds: number }> | undefined;
  let stop: { result: Promise<{ stopped: boolean; seconds: number }>; ended: boolean; bootCame: boolean } | undefined;
  let screen = 0;
  let captured = 0;
  let shot: { screen: number; png: Promise<Buffer>; at: number } | undefined;
  let captureGate: Promise<void> | undefined;

  const phone: PhoneControl = {
    runs: [], inputs: [], touchesDown: new Set(),
    endBoot: how => end("boot", how),
    endStop: how => end("stop", how),
    crash: () => { up = false; },
    captures: () => captured,
    slowCapture: () => { const gate = Promise.withResolvers<void>(); captureGate = gate.promise; return gate.resolve; },
    streamDies: () => streamDies(),
  };
  const screenChanged = () => { screen++; };
  const { hub, streamDies } = fakeStream(phone, screenChanged);

  async function end(kind: string, how: string) {
    await settle();
    if (!work || phone.runs.at(-1) !== kind) throw new Error(`no ${kind} runs now`);
    work.resolve(how);
    await settle();
  }
  /** One boot or stop on the phone, after the one before it. */
  function run(kind: "boot" | "stop") {
    const result = lock.then(async () => {
      const start = Date.now();
      known = { state: kind === "boot" ? "booting" : "stopping" };
      hub.closeAll();
      phone.runs.push(kind);
      work = Promise.withResolvers();
      const how = await work.promise;
      work = undefined;
      if (how === "fails") { known = { state: "failed", reason: kind === "boot" ? "boot_failed" : "stop_failed" }; throw new Error(`${kind} failed`); }
      up = how === "ready";
      known = up ? { state: "ready" } : kind === "boot" ? { state: "failed", reason: "android_not_ready" } : { state: "stopped" };
      return Math.round((Date.now() - start) / 1000);
    });
    lock = result.catch(() => {});
    return result;
  }
  async function input(text: string) {
    try {
      if (!up) throw new Error("device offline");
      phone.inputs.push(text);
    } finally { screenChanged(); }
  }

  return { phone, device: {
    readiness: async () => {
      if (known.state === "stopping") return { booted: up, device: known };
      if (up) return { booted: true, device: { state: "ready" } };
      return { booted: false, device: known.state === "ready" ? { state: "failed", reason: "android_not_answering" } : known };
    },
    boot: () => {
      if (stop?.ended) stop = undefined; else if (stop) stop.bootCame = true;
      return boot ??= run("boot").then(seconds => ({ booted: up, seconds })).finally(() => { boot = undefined; });
    },
    stop: () => {
      if (!stop) {
        const mine = { ended: false, bootCame: false, result: run("stop").then(seconds => ({ stopped: true, seconds })).finally(() => {
          mine.ended = true;
          const forget = () => { if (stop === mine) stop = undefined; };
          if (mine.bootCame) forget(); else setTimeout(forget, 60_000);
        }) };
        stop = mine;
      }
      const { result } = stop;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ stopped: false, pending: true }), 80_000);
        result.then(resolve, reject).finally(() => clearTimeout(timer));
      });
    },
    screenshot: () => {
      if (shot && shot.screen === screen && Date.now() - shot.at < 1_000) return shot.png;
      captured++;
      const mine = { screen, at: Infinity, png: (async () => {
        const taken = Buffer.from(`screen ${captured}`);
        const gate = captureGate;
        captureGate = undefined;
        await gate;
        if (!up) throw new Error("device offline");
        return taken;
      })() };
      shot = mine;
      mine.png.then(() => { mine.at = Date.now(); }, () => { if (shot === mine) shot = undefined; });
      return mine.png;
    },
    tap: (x, y) => input(`tap ${x} ${y}`),
    swipe: (...numbers) => input(`swipe ${numbers.join(" ")}`),
    key: key => input(`key ${key}`),
    text: async text => input(`text ${inputTextArg(text)}`),
    attach: hub.attach, viewers: hub.viewers, closeViewers: hub.closeAll, screenChanged,
  } };
}
