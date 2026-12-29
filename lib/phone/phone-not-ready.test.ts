import { test } from "node:test";
import assert from "node:assert/strict";
import { bootProgress } from "./boot-progress.ts";
import { phoneNotReady } from "./phone-not-ready.ts";
import { V1_ROUTES } from "../v1-routes.ts";

type Fix = { method: string; path: string; then?: Fix };

/** Every fix path must be a real /v1 route, so an agent never follows a fix into a 404. */
function assertRoute(fix: Fix | undefined) {
  if (!fix) return;
  const path = fix.path.split("?")[0]!;
  const known = V1_ROUTES.some(route => {
    const [method, template] = route.split(" ") as [string, string];
    const pattern = new RegExp(`^${template.split("/").map(part => part.startsWith("{")
      ? (part.includes("|") ? `(?:${part.slice(1, -1)})` : "[^/]+") : part).join("/")}/?$`);
    return method === fix.method && pattern.test(path);
  });
  assert.ok(known, `${fix.method} ${path} is not a /v1 route`);
  assertRoute(fix.then);
}

const WAIT_READY = "GET /v1/phones/p-1?wait_for=ready&timeout_s=60";
const WAIT_STOPPED = "GET /v1/phones/p-1?wait_for=stopped&timeout_s=60";
const START = "POST /v1/phones/p-1/start";

// facts, first fix step, message, hint (optional), Retry-After header (optional).
const CASES: [Parameters<typeof phoneNotReady>[1], string, string | RegExp, RegExp?, string?][] = [
  [{ state: "running", android_state: "booting" }, WAIT_READY, "The phone is starting. Wait until it is ready.", /Do not start it again/, "10"],
  [{ state: "starting", android_state: "stopped" }, START, "Start the phone to use this."],
  // Setup failed while booting: Emuly retries setup, so the agent waits and does not start.
  [{ state: "booting", android_state: "idle", setup_failed: 1 }, WAIT_READY, /starting/],
  [{ state: "stopped", android_state: "stopped" }, START, "Start the phone to use this.", /Start it, wait until ready/],
  [{ state: "error", android_state: "stopped" }, START, "Start the phone to use this."],
  [{ state: "deleted", android_state: "stopped" }, "POST /v1/phones", /deleted/],
  // Seen live: a stop saves Android while the codespace state is still running.
  [{ state: "running", android_state: "stopping" }, WAIT_STOPPED, /stopping/],
  [{ state: "stopping", android_state: "idle" }, WAIT_STOPPED, /stopping/],
  [{ state: "stopping", android_state: "ready" }, WAIT_STOPPED, /stopping/],
  [{ state: "booting", android_state: "idle", keeping: 1 }, WAIT_STOPPED, /renewing/],
  [{ state: "running", android_state: "idle", keeping: 1 }, WAIT_STOPPED, /renewing/],
  [{ state: "running", android_state: "failed", android_error: "Stop could not be confirmed. Try Stop again." }, "POST /v1/phones/p-1/stop", /stop/i],
];

test("phone_not_ready gives the next step for each phone state", () => {
  for (const [facts, first, message, hint, retryAfter] of CASES) {
    const label = JSON.stringify(facts);
    const { body, headers } = phoneNotReady("p-1", facts);
    const fix = body.fix as Fix;
    assert.equal(body.error, "phone_not_ready", label);
    assert.equal(`${fix.method} ${fix.path}`, first, label);
    if (typeof message === "string") assert.equal(body.message, message, label);
    else assert.match(String(body.message), message, label);
    if (hint) assert.match(String(body.hint), hint, label);
    if (retryAfter) assert.equal(headers?.["Retry-After"], retryAfter, label);
    // A start is wasted while a stop or a keep runs, so those replies never say starting.
    if (first === WAIT_STOPPED || fix.path.endsWith("/stop")) assert.doesNotMatch(String(body.message), /starting/, label);
    assertRoute(fix);
  }
});

test("after a failed Android boot, the fix is stop, wait, start, wait, and the hint is boot.hint", () => {
  const stored = { state: "running", android_state: "failed", android_error: "Android boot failed. Retry boot." };
  const { body, headers } = phoneNotReady("p-1", stored);
  const steps: string[] = [];
  for (let fix = body.fix as Fix | undefined; fix; fix = fix.then) steps.push(`${fix.method} ${fix.path}`);
  assert.deepEqual(steps, ["POST /v1/phones/p-1/stop", WAIT_STOPPED, START, WAIT_READY]);
  assertRoute(body.fix as Fix);
  assert.equal(body.hint, bootProgress({ id: "p-1", ...stored }, 0).hint);
  assert.equal(headers, undefined, "a wait alone does not help");
});

test("a create that GitHub did not confirm gets a new read, not a start that Emuly refuses", () => {
  const stored = { state: "error", android_state: "idle", codespace_name: "pending:p-1", state_detail: "GitHub said gho_FAKE" };
  const { body } = phoneNotReady("p-1", stored);
  assert.deepEqual(body.fix, { method: "GET", path: "/v1/phones/p-1" });
  assertRoute(body.fix as Fix);
  assert.equal(body.hint, bootProgress({ id: "p-1", ...stored }, 0).hint);
  assert.doesNotMatch(JSON.stringify(body), /gho_FAKE|\/start/);
});
