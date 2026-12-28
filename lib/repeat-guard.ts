import { createHash } from "node:crypto";
import { json } from "./http.ts";

/**
 * Slows down a script that asks for the phone list (or one phone) again and again and gets the same answer.
 * It counts repeated answers, not speed: a busy agent makes over 100 calls a minute, and that is normal work.
 *
 * - TIP_AT equal answers in WINDOW_MS: the reply gets a tip (HINTS.use_slower_poll).
 * - COOLDOWN_AT equal answers: this one call gets a small 429 for COOLDOWN_MS. Then the caller gets one fresh answer.
 *   While the answer stays the same, the next cooldown starts at once. It is always the same length.
 *
 * It never counts while a phone runs, starts or stops: somebody may wait for that phone. Any other successful
 * call that is not a GET (start, create, delete) clears the caller's counts. Only agent keys count.
 *
 * The counts live in memory, like the hints (agent-hints.ts), so there is no database trip. Another Vercel
 * instance has its own counts, so a cooldown can start late or be missed. That is fine: it only saves bytes.
 */
export const TIP_AT = 10;
export const COOLDOWN_AT = 30;
export const COOLDOWN_MS = 60_000;
const WINDOW_MS = 10 * 60_000;
const MAX_CALLERS = 5_000;
const BODY_LIMIT = 256 * 1024;
/** One log row for each caller and call in this time, so a script that runs for days does not fill the log. */
const REPORT_MS = 24 * 60 * 60_000;
const IDLE_STATES = new Set(["stopped", "error", "deleted"]);

type Entry = { hash: string; times: number[]; until: number; cooled: boolean };
export type Repeat = { tip: boolean; report?: { path: string; count: number } };

/** The caller and the call, or undefined when this call never counts. The key is hashed and stays in memory. */
function callerOf(request: Request): string | undefined {
  const auth = request.headers.get("authorization") ?? "";
  return /^Bearer\s+\S/i.test(auth) ? createHash("sha256").update(auth.replace(/^Bearer\s+/i, "")).digest("base64url").slice(0, 16) : undefined;
}
function pathOf(request: Request): string | undefined {
  if (request.method !== "GET") return undefined;
  const url = new URL(request.url);
  // wait_for holds the request until the phone is ready. It is the better call, so it never counts.
  if (url.searchParams.has("wait_for")) return undefined;
  return /^\/v1\/phones(?:\/[^/]+)?\/?$/.test(url.pathname) ? url.pathname.replace(/\/$/, "") : undefined;
}

/** True when the reply has phones and none of them runs, starts or stops. An empty list is smaller than the 429, so it never counts. */
function allIdle(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const phones = Array.isArray((body as { phones?: unknown }).phones) ? (body as { phones: unknown[] }).phones : [body];
  return phones.length > 0 && phones.every(phone => IDLE_STATES.has(String((phone as { state?: unknown } | null)?.state)));
}

export function createRepeatGuard(now: () => number = Date.now) {
  const callers = new Map<string, Map<string, Entry>>();

  // Writes reset the polling count, but must not reset the daily event budget.
  const reported = new Map<string, number>();
  const admitted = new WeakMap<Request, number>();

  return {
    /** Before the route: the 429 of a running cooldown, or undefined. */
    blocked(request: Request): Response | undefined {
      const caller = callerOf(request), path = pathOf(request);
      const entry = caller && path ? callers.get(caller)?.get(path) : undefined;
      const left = entry ? entry.until - now() : 0;
      if (left <= 0) {
        if (caller && path) admitted.set(request, entry?.until ?? 0);
        return undefined;
      }
      const seconds = Math.ceil(left / 1000);
      return json({ error: "rate_limited", message: `This answer has not changed in many calls. Ask again in ${seconds} s.`,
        retry_after: seconds, hint: "Respect Retry-After even if someone starts the phone in a browser. Once startup begins, GET /v1/phones/{id}?wait_for=ready can check readiness." },
      429, { "Retry-After": String(seconds) });
    },

    /** After the route: counts an equal answer. `tip` asks for the hint, `report` for one log row. */
    async seen(request: Request, response: Response): Promise<Repeat> {
      const none: Repeat = { tip: false };
      const caller = callerOf(request);
      if (!caller) return none;
      if (request.method !== "GET" && request.method !== "HEAD") {
        if (response.ok) callers.delete(caller);
        return none;
      }
      const path = pathOf(request);
      if (!path || !response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return none;
      const text = await response.clone().text();
      let calls = callers.get(caller);
      if (text.length > BODY_LIMIT || !allIdle(JSON.parse(text))) { calls?.delete(path); return none; }
      if (!calls) {
        callers.set(caller, calls = new Map());
        if (callers.size > MAX_CALLERS) callers.delete(callers.keys().next().value!);
      }
      const at = now(), hash = createHash("sha256").update(text).digest("base64url");
      const old = calls.get(path);
      // A concurrent response may have started a cooldown since this read was admitted.
      if (old && (old.until > at || old.until > (admitted.get(request) ?? at))) return none;
      const same = old?.hash === hash && at - old.times.at(-1)! < WINDOW_MS ? old : undefined;
      const entry: Entry = same ?? { hash, times: [], until: 0, cooled: false };
      entry.times = [...entry.times.filter(time => at - time < WINDOW_MS), at];
      calls.set(path, entry);
      const count = entry.times.length;
      if (!entry.cooled && count < COOLDOWN_AT) return { tip: count >= TIP_AT };
      entry.cooled = true;
      entry.until = at + COOLDOWN_MS;
      const command = path === "/v1/phones" ? "GET /v1/phones" : "GET /v1/phones/{id}";
      const key = caller + command;
      if (at - (reported.get(key) ?? -Infinity) < REPORT_MS) return { tip: true };
      reported.delete(key);
      reported.set(key, at);
      if (reported.size > MAX_CALLERS * 2) reported.delete(reported.keys().next().value!);
      return { tip: true, report: { path: command, count } };
    },
  };
}
