// Runs adb and the emulator scripts for runner.mjs. It has no side effects at import, and a test gives its own `exec`.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { ADB_OUTPUT_MAX_BYTES } from "./adb-protocol.mjs";
import { AppError } from "./apk-download.mjs";
import { EMULATOR_SERIAL } from "./contracts.mjs";
import { HttpError } from "./routes.mjs";

// The limits of a call that names none.
const RUN_TIMEOUT_MS = 60_000;
const RUN_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
const SCRIPT_TIMEOUT_MS = 600_000;
const BOOTED_TIMEOUT_MS = 5_000;
const SLOT_WAIT_MS = 60_000;
const SLOT_POLL_MS = 500;

/**
 * @typedef {{ timeout?: number, binary?: boolean, env?: Record<string, string | undefined>, signal?: AbortSignal }} RunOptions
 * @param {{ sdk: string, root: string, exec?: Function }} deps root holds scripts/. exec has the signature of execFile.
 */
export function createAndroidAdb({ sdk, root, exec = execFile }) {
  const ADB = join(sdk, "platform-tools", "adb");
  const SERIAL = EMULATOR_SERIAL;

  /** @param {string} cmd @param {string[]} args @param {RunOptions} [options] @returns {Promise<any>} */
  function run(cmd, args, { timeout = RUN_TIMEOUT_MS, binary = false, env = process.env, signal } = {}) {
    return new Promise((resolve, reject) => {
      exec(cmd, args, { timeout, env, signal, maxBuffer: RUN_OUTPUT_MAX_BYTES, encoding: binary ? "buffer" : "utf8" },
        (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout));
    });
  }
  /** @param {string[]} args @param {RunOptions} [options] */
  const adb = (args, options) => run(ADB, ["-s", SERIAL, ...args], options);
  /** @param {string} name @param {{ env?: Record<string, string | undefined> }} [options] */
  const script = (name, { env } = {}) => run("bash", [join(root, "scripts", name)], { timeout: SCRIPT_TIMEOUT_MS, env });

  /**
   * Run one caller-supplied adb call. A non-zero exit is data, not a transport failure.
   * @param {string[]} args @param {{ timeout: number, binary?: boolean }} options
   * @returns {Promise<{ exitCode: number, stdout: any, stderr: string }>}
   */
  function adbCapture(args, { timeout, binary }) {
    return new Promise((resolve, reject) => {
      exec(ADB, ["-s", SERIAL, ...args], { timeout, maxBuffer: ADB_OUTPUT_MAX_BYTES, encoding: binary ? "buffer" : "utf8" },
        (error, stdout, stderr) => {
          if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            return reject(new HttpError(413, "adb output was larger than 5 MB. Narrow the command.", true));
          }
          if (error?.killed) return reject(new HttpError(504, `adb timed out after ${Math.round(timeout / 1000)} s. The command may have run.`, "unknown"));
          if (error?.code === "ENOENT") return reject(new HttpError(503, "adb is not available in this codespace.", false));
          resolve({ exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0,
            stdout, stderr: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : stderr });
        });
    });
  }

  async function booted() {
    try { return (await adb(["shell", "getprop", "sys.boot_completed"], { timeout: BOOTED_TIMEOUT_MS })).trim() === "1"; }
    catch { return false; }
  }

  return { ADB, SERIAL, run, adb, adbCapture, script, booted };
}

/**
 * The one place that knows if a caller's adb command runs now. /adb, a file fetch and /health share one slot,
 * so a second slot would let two commands overlap and hide work from a runner update.
 */
export function createAdbSlot() {
  let busy = false;
  let dumps = 0;
  /** Holds the slot until the returned function runs. */
  function hold() {
    busy = true;
    return () => { busy = false; };
  }
  return {
    busy: () => busy,
    /** Takes the slot now, or refuses. */
    take() {
      if (busy) throw new HttpError(409, "Another adb command is running. Retry when it finishes.", false);
      return hold();
    },
    /**
     * Waits up to 60 s for the slot, then holds it, so a fetch push and an agent adb call never overlap.
     * @template T @param {() => Promise<T>} work @returns {Promise<T>}
     */
    async wait(work) {
      for (const until = Date.now() + SLOT_WAIT_MS; busy;) {
        if (Date.now() > until) throw new AppError(409, "adb_busy", "Another adb command ran for too long. Retry the fetch.");
        await new Promise(resolve => setTimeout(resolve, SLOT_POLL_MS));
      }
      const release = hold();
      try { return await work(); } finally { release(); }
    },
    /** True while an /adb call runs uiautomator. A /ui dump at the same time fails: reason adb_dump. */
    dumping: () => dumps > 0,
    /** Counts one uiautomator call until the returned function runs. */
    startDump() {
      dumps++;
      return () => { dumps--; };
    },
  };
}
