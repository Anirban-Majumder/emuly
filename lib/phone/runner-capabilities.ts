import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";

/** How long a removed feature can still pass, counted from the moment /health was asked. */
export const CAPABILITIES_TTL_MS = 5 * 60 * 1000;
export const CAPABILITIES_LIMIT = 1000;

/**
 * What /health said. "failed": no usable answer. "incomplete": the runner is up but sent no list, as the first
 * runners did (the very first one sent no version either). Both give no capability and are not kept.
 */
export type RunnerReport = { status: "ok" | "incomplete" | "failed"; version: number | null; capabilities: readonly string[] };
/** An update can add features to this runner: it is older than this server, or sends no version. */
export const isOld = ({ version }: RunnerReport) => version === null || version < RUNNER_VERSION;
const hasAll = (report: RunnerReport, names: readonly string[]) => names.every(name => report.capabilities.includes(name));
const FAILED: RunnerReport = { status: "failed", version: null, capabilities: [] };
type Health = (userId: number, id: string) => Promise<Response>;

/** `forgets` counts the calls to forget, so an answer that was on its way during one is not kept. */
export type CapabilityStore = { entries: Map<string, { report: RunnerReport; until: number }>; forgets: number };
const createStore = (): CapabilityStore => ({ entries: new Map(), forgets: 0 });

const g = globalThis as unknown as { __runnerCapabilities?: CapabilityStore };
/**
 * One store per process, so the forget in apps/update clears it for each caller. On globalThis, because Next loads
 * a second copy of this module for pages. Only data is shared, so a hot reload runs new code.
 */
export const sharedCapabilityStore = () => g.__runnerCapabilities ??= createStore();

/**
 * Remembers what the runner of each phone can do, so each Apps call (and each 4 MiB upload chunk) does not
 * ask the runner for /health first. A valid limited list is kept too. Another process can update the runner
 * (runner-update.ts), so the caller names what the call `needs`: when a kept report lacks one of them, the
 * runner is asked again before the refusal. Only a call that names a missing capability pays for that request.
 * `wants` are names that the call can do without. Only an update adds them, so only an old runner is asked again for one.
 */
export function createRunnerCapabilities(health: Health, now: () => number = Date.now, store = createStore()) {
  const { entries } = store;
  /** Kept from the moment /health was asked. At the limit the oldest entry leaves. */
  function keep(key: string, report: RunnerReport, asked: number) {
    entries.delete(key);
    if (entries.size >= CAPABILITIES_LIMIT) entries.delete(entries.keys().next().value!);
    entries.set(key, { report, until: asked + CAPABILITIES_TTL_MS });
  }
  /** The kept report of this phone, if it is still valid and has each needed name. */
  function usable(key: string, needs: readonly string[]) {
    const hit = entries.get(key);
    return hit && hit.until > now() && hasAll(hit.report, needs) ? hit.report : undefined;
  }
  async function report(userId: number, id: string, needs: readonly string[] = [], wants: readonly string[] = []): Promise<RunnerReport> {
    const key = `${userId}:${id}`;
    const kept = usable(key, needs);
    if (kept && (!isOld(kept) || hasAll(kept, wants))) return kept;
    const asked = now(), forgets = store.forgets;
    const fresh = await health(userId, id).then(readReport).catch(error => { if (kept) return FAILED; throw error; });
    // Only a wanted name was missing, so a kept report still serves this call. An update can drop or replace it meanwhile: use what is kept now.
    if (kept && fresh.status !== "ok") return usable(key, needs) ?? fresh;
    // A forget for any phone counts. That costs one more /health at most, and needs no list of open requests.
    if (fresh.status === "ok" && store.forgets === forgets) keep(key, fresh, asked);
    return fresh;
  }
  return {
    report,
    forget(userId: number, id: string) { store.forgets += 1; entries.delete(`${userId}:${id}`); },
  };
}

/** /health is external data. An empty list is valid: the runner says that it has no feature. A missing list is not. */
async function readReport(response: Response): Promise<RunnerReport> {
  if (!response.ok) return FAILED;
  const body = await response.json().catch(() => null) as { ok?: unknown; version?: unknown; capabilities?: unknown } | null;
  const version = Number.isSafeInteger(body?.version) ? body!.version as number : null;
  const list = body?.capabilities;
  if (body?.ok === true && list === undefined) return { status: "incomplete", version, capabilities: [] };
  if (body?.ok !== true || !Array.isArray(list) || !list.every(item => typeof item === "string")) return { status: "failed", version, capabilities: [] };
  return { status: "ok", version, capabilities: list };
}
