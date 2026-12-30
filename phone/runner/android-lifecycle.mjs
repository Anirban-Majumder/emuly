// Boot and stop of Android: one at a time, and callers that ask for the same thing share one run.
// It has no side effects at import. runner.mjs gives it the scripts and the steps of the other parts.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { bootFailure, createDeviceState } from "./device-state.mjs";

const STOP_ANSWER_MS = 80_000;
/** A late stop within this time still joins the last one. */
const STOP_JOIN_MS = 60_000;
const BOOT_NOTES = ["restarted", "still_missing", "not_repaired"];

/**
 * @typedef {{ attempt?: string, operation?: string, repairHome?: boolean }} BootOptions
 * @param {{
 *   root: string,
 *   script: (name: string, options?: { env?: Record<string, string | undefined> }) => Promise<unknown>,
 *   booted: () => Promise<boolean>,
 *   beforeBoot: () => void, afterBoot: () => Promise<void>,
 *   prepareStop: () => Promise<void>, beforeStop: () => void,
 *   onBoot: (ok: boolean, attempt?: string, note?: string) => void,
 * }} deps
 * beforeBoot, afterBoot and beforeStop run inside the lock. prepareStop runs before the stop waits for the lock:
 * it ends an app install, which holds the same lock.
 */
export function createAndroidLifecycle({ root, script, booted, beforeBoot, afterBoot, prepareStop, beforeStop, onBoot }) {
  let queue = Promise.resolve();
  // Work that waits for the lock or holds it. The server updates a running runner only when nothing uses it.
  let queued = 0;
  let boot;
  let stopping;
  /** True once the cached stop has finished. A boot then clears it, so the next stop runs again. */
  let stopSettled = false;
  /** True when a boot came while the cached stop still ran. The stop then drops its cache as it ends. */
  let bootDuringStop = false;
  /** Emuly's id of the last boot it asked for. */
  let bootAttempt;
  // What boot.sh's empty home screen check did on the last boot: "restarted" or "still_missing", else
  // undefined. boot.sh explains the race. Emuly writes it into the phone's events for users and agents.
  let bootNote;
  // Changed only inside the lock: a boot that waits behind a stop must not hide that the stop still runs.
  const device = createDeviceState();

  /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  function exclusive(work) {
    queued++;
    const result = queue.then(work).finally(() => { queued--; });
    queue = result.then(() => {}, () => {});
    return result;
  }

  async function readBootNote() {
    const text = (await readFile(join(root, ".boot-note"), "utf8").catch(() => "")).trim();
    return BOOT_NOTES.includes(text) ? text : undefined;
  }

  /** @param {BootOptions} [options] @returns {Promise<{ booted: boolean, seconds: number, note?: string }>} */
  function startBoot({ attempt, operation, repairHome } = {}) {
    if (stopSettled) { stopping = undefined; stopSettled = false; } else if (stopping) bootDuringStop = true;
    // Emuly sends its boot attempt id; a retry that joins this boot sends the newer one.
    if (attempt !== undefined) bootAttempt = attempt;
    return boot ??= exclusive(async () => {
      const start = Date.now();
      device.set("booting");
      bootNote = undefined;
      /** @type {import("./device-state.mjs").DeviceFailure} */
      let failure = "boot_failed";
      try {
        beforeBoot();
        await script("boot.sh", { env: { ...process.env, EMULY_DIAGNOSTICS: operation ? "1" : "0",
          // Emuly sends true only when a person started the phone from the dashboard (boot.sh, empty home screen check).
          EMULY_REPAIR_HOME: repairHome ? "1" : "0", PH_OPERATION_ID: operation ?? "disabled" } })
          .catch(error => { failure = bootFailure(error); throw error; });
        bootNote = await readBootNote();
        await afterBoot();
        const up = await booted();
        if (up) device.set("ready"); else device.fail("android_not_ready");
        return { booted: up, seconds: Math.round((Date.now() - start) / 1000), ...(bootNote ? { note: bootNote } : {}) };
      } catch (error) { device.fail(failure); throw error; }
    }).then(result => { onBoot(result.booted, bootAttempt, bootNote); return result; }, error => { onBoot(false, bootAttempt, bootNote); throw error; })
      .finally(() => { boot = undefined; });
  }

  // GitHub's port forward ends a request after about 100 s, but stop.sh may wait 120 s for qemu.
  // So answer within 80 s. A later stop joins the same stop and reports its result.
  /** @returns {Promise<{ stopped: boolean, seconds?: number, pending?: boolean }>} */
  async function stop() {
    if (!stopping) { stopSettled = false; bootDuringStop = false; }
    stopping ??= (async () => { await prepareStop(); return exclusive(async () => {
      const start = Date.now();
      device.set("stopping");
      try {
        beforeStop();
        await script("stop.sh");
      } catch (error) { device.fail("stop_failed"); throw error; }
      device.set("stopped");
      return { stopped: true, seconds: Math.round((Date.now() - start) / 1000) };
    }); })().finally(() => {
      // A boot queued behind this stop: the next stop must stop Android again, not join this result.
      if (bootDuringStop) { bootDuringStop = false; stopping = undefined; stopSettled = false; return; }
      stopSettled = true;
      // A late stop still joins this result. Clear only this stop, not a newer one.
      const settled = stopping;
      setTimeout(() => { if (stopping === settled) { stopping = undefined; stopSettled = false; } }, STOP_JOIN_MS);
    });
    let timer;
    const pending = new Promise(resolve => { timer = setTimeout(() => resolve({ stopped: false, pending: true }), STOP_ANSWER_MS); });
    try { return await Promise.race([stopping, pending]); } finally { clearTimeout(timer); }
  }

  return {
    exclusive,
    boot: startBoot,
    stop,
    /** Stop, wait for the end, then boot. It joins a stop or boot that a user started. @param {BootOptions} [options] */
    async restart(options) {
      const stopped = await stop();
      if (stopped.pending) await stopping;
      await startBoot(options);
    },
    booting: () => Boolean(boot),
    bootNote: () => bootNote,
    /** The device state and one answer of Android, for GET /health. */
    readDevice: () => device.read(booted),
    /** Work for the busy count of GET /health. */
    work: () => queued + (boot || stopping ? 1 : 0),
  };
}
