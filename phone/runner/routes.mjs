// Route logic that runner.mjs wires to its real adb and replay cache. It has no side effects at import.
import { inputTextArg } from "./adb-protocol.mjs";

export class HttpError extends Error {
  /** ran (adb errors only): false = adb did not start, true = it ran, "unknown" = it may have run. */
  constructor(status, message, ran) { super(message); this.status = status; if (ran !== undefined) this.ran = ran; }
}

/** The Idempotency-Key header when it is valid, else undefined. The server (IDEMPOTENCY_KEY) checks the same rule. */
export function idempotencyKey(header) {
  return typeof header === "string" && /^[\w.:-]{1,100}$/.test(header) ? header : undefined;
}

/**
 * The valid fields of a POST /boot body. A bad field is ignored, so an older or newer server still boots the phone.
 * @param {{ diagnosticOperation?: unknown, attempt?: unknown, repairHome?: unknown }} body
 */
export function bootOptions({ diagnosticOperation, attempt, repairHome }) {
  return {
    attempt: typeof attempt === "string" && attempt.length <= 40 ? attempt : undefined,
    operation: typeof diagnosticOperation === "string" && /^[a-f0-9]{32}$/.test(diagnosticOperation) ? diagnosticOperation : undefined,
    repairHome: repairHome === true,
  };
}

/** POST /text: the text goes to `input text` only as one shell-escaped argument. @param {{ adb: (args: string[]) => Promise<unknown> }} deps */
export function createTextRoute({ adb }) {
  return async ({ text }) => {
    let arg;
    try { arg = inputTextArg(text); } catch (error) { throw new HttpError(400, error.message); }
    await adb(["shell", "input", "text", arg]);
    return { ok: true };
  };
}

/**
 * Runs one parsed /adb request, through the replay cache when it has a key.
 * The replay key covers the uploaded bytes too, so a second push of a new file to the same path runs again.
 * @param {{ replay: { run: (key: string, args: string[], work: () => Promise<any>) => Promise<any> }, digest: (path: string) => Promise<string> }} deps
 */
export function createKeyedAdb({ replay, digest }) {
  return async (key, request, work) => {
    if (!key) return work();
    const replayArgs = request.paths.length ? [...request.args, ...await Promise.all(request.paths.map(digest))] : request.args;
    return replay.run(key, replayArgs, work);
  };
}
