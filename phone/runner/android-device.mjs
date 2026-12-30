// @ts-check
// The basic operations of a phone. The routes and the streams call these, so a test can give them a fake phone
// (lib/phone/fake-device.ts). Only Android has more: raw adb, app installs, file fetches and links are not here.
// No side effects at import.
import { inputTextArg } from "./adb-protocol.mjs";

const SCREENSHOT_REUSE_MS = 1_000;
const KEYCODES = { home: "3", back: "4" };

/**
 * A viewer's socket. The device sends it video and reads its input. It holds no request, header or key.
 * @typedef {{ send: (data: string | Uint8Array) => void, close: () => void, on: (event: string, listener: (...args: any[]) => void) => unknown,
 *   readonly readyState: number, readonly bufferedAmount: number }} ViewerClient
 */

/**
 * No operation takes a cancel signal: a caller that goes away does not end the work.
 * One boot or stop runs at a time. Sharing a run is part of the device, not of a caller: each caller needs it.
 *
 * @typedef {object} PhoneDevice
 *
 * @property {() => Promise<{ booted: boolean, device: import("./device-state.mjs").Device }>} readiness
 *   Result: does the phone answer now, and what the runner knows about it (device-state.mjs).
 *   Failure: none. A phone that does not answer is `booted: false`.
 *
 * @property {(options?: import("./android-lifecycle.mjs").BootOptions) => Promise<{ booted: boolean, seconds: number, note?: string }>} boot
 *   Closes every viewer, starts the phone and waits for it.
 *   Result: shared by all callers until the boot ends. `booted: false`: the start ended, but the phone does not answer.
 *   A boot during a stop runs after it.
 *   Failure: rejects for each caller. The next boot tries again.
 *
 * @property {() => Promise<{ stopped: boolean, seconds?: number, pending?: boolean }>} stop
 *   Closes every viewer and stops the phone. Safe to repeat, also on a stopped phone.
 *   Result: shared by all callers, and for 60 s after the end unless a boot came.
 *   `{ stopped: false, pending: true }` after 80 s is not a failure: the stop still runs. Call again to wait for the same stop.
 *   Failure: rejects, for a caller that joins in those 60 s too.
 *
 * @property {() => Promise<Buffer>} screenshot
 *   Result: a full-size PNG. Callers share one capture, and it is valid for 1 s or until the next input.
 *   Failure: rejects, and is not kept. The next call captures again.
 *
 * @property {(x: number, y: number) => Promise<void>} tap
 * @property {(x1: number, y1: number, x2: number, y2: number, ms: number) => Promise<void>} swipe
 * @property {(key: keyof typeof KEYCODES) => Promise<void>} key
 * @property {(text: string) => Promise<void>} text
 *   Input. Result: the phone took it. Inputs start in the order of the calls, and do not wait for each other.
 *   Failure: rejects. The phone may have taken it. `text` that cannot be typed rejects with AdbError before the phone sees it.
 *
 * @property {(client: ViewerClient, quality: string, options?: { audio?: boolean, control?: boolean }) => void} attach
 *   Adds a viewer. Its input goes to the phone in order. When it leaves, the touches and keys that it holds are released.
 *   Failure: its socket closes, also when the stream of the phone dies. A dead stream cannot release a held touch.
 *
 * @property {() => number} viewers Viewers now. A running recording counts as one.
 * @property {() => void} closeViewers Releases what the viewers hold, then closes them and their streams. Safe to repeat.
 *
 * @property {() => void} screenChanged
 *   For input that does not come through this device, such as raw adb: the last screenshot is old now.
 */

/**
 * @param {{ adb: (args: string[], options?: import("./android-adb.mjs").RunOptions) => Promise<any>,
 *   lifecycle: Pick<ReturnType<typeof import("./android-lifecycle.mjs").createAndroidLifecycle>, "boot" | "stop" | "readDevice">,
 *   hub: Pick<ReturnType<typeof import("./scrcpy-hub.mjs").createHub>, "attach" | "viewers" | "closeAll"> }} deps
 * The lifecycle closes the viewers before a boot or stop, and the hub calls screenChanged for the input of a viewer.
 * @returns {PhoneDevice}
 */
export function createAndroidDevice({ adb, lifecycle, hub }) {
  /** @type {{ epoch: number, pending?: Promise<Buffer>, at: number, png?: Buffer } | undefined} */
  let shot;
  // Raised after each input. A capture from an older epoch may show the screen from before that input, so it is
  // never shared after it.
  let screenEpoch = 0;
  const screenChanged = () => { screenEpoch++; };

  /** @param {string[]} args */
  async function input(...args) {
    try { await adb(["shell", "input", ...args]); } finally { screenChanged(); }
  }

  return {
    readiness: lifecycle.readDevice,
    boot: lifecycle.boot,
    stop: lifecycle.stop,
    // A full-screen PNG costs ~2 s of phone CPU (more during boot). Callers that ask at the same time
    // (previews in several tabs, fallback polls, agents) share one capture, so Android does the work once.
    screenshot() {
      if (shot?.epoch !== screenEpoch) shot = undefined;
      if (shot?.pending) return shot.pending;
      if (shot?.png && Date.now() - shot.at < SCREENSHOT_REUSE_MS) return Promise.resolve(shot.png);
      /** @type {Promise<Buffer>} */
      const pending = adb(["exec-out", "screencap", "-p"], { binary: true, timeout: 15_000 });
      const epoch = screenEpoch;
      shot = { epoch, pending, at: 0 };
      pending.then(png => { if (shot?.pending === pending) shot = { epoch, at: Date.now(), png }; },
        () => { if (shot?.pending === pending) shot = undefined; });
      return pending;
    },
    tap: (x, y) => input("tap", String(x), String(y)),
    swipe: (...numbers) => input("swipe", ...numbers.map(String)),
    key: key => input("keyevent", KEYCODES[key]),
    async text(text) { await input("text", inputTextArg(text)); },
    attach: hub.attach,
    viewers: hub.viewers,
    closeViewers: hub.closeAll,
    screenChanged,
  };
}
