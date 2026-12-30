import type { DirectMissing } from "./direct-stream.ts";
import { appsActions, needsOf, refusalError, refusalOf, unavailableControls, type PhoneAction } from "./phone-actions.ts";
import { PANEL_CONTROLS } from "./phone-response.ts";
import type { RunnerReport } from "./runner-capabilities.ts";

export type Capabilities = { report(userId: number, id: string, needs: readonly string[]): Promise<RunnerReport> };
/** `agent`: it has an agent key. `panel`: the Apps panel reads the app list and wants to know about its controls. */
export type AppsCaller = { agent: boolean; panel: boolean };
type Json = { json?: Record<string, unknown> } | undefined;

/** The kept report, or a new one when a needed capability is missing. Null: the phone gave no answer. */
const reportFor = (capabilities: Capabilities, userId: number, id: string, needs: readonly string[]) =>
  capabilities.report(userId, id, needs).catch(() => null);

/** The refusal for these actions, or undefined when the runner can do them all. It runs nothing on the phone. */
export async function checkActions(capabilities: Capabilities, userId: number, id: string, actions: readonly PhoneAction[]) {
  const report = await reportFor(capabilities, userId, id, needsOf(actions));
  const refusal = refusalOf(report, actions);
  return refusal && refusalError(refusal, { id, report, actions, agent: false });
}

/**
 * The feature check of the Apps API, before it claims an install slot or reads a chunk. It reads the kept runner
 * report, not /health per request or upload chunk. For the panel, one report also answers for its controls.
 */
export const appsCheck = (capabilities: Capabilities) => async (userId: number, id: string, path: string, options: Json, { agent, panel }: AppsCaller) => {
  const actions = appsActions(path, options?.json);
  const report = await reportFor(capabilities, userId, id, needsOf(panel ? [...actions, ...PANEL_CONTROLS] : actions));
  const refusal = refusalOf(report, actions);
  return { refused: refusal && refusalError(refusal, { id, report, actions, json: options?.json, agent }), unavailable: panel ? unavailableControls(id, report) : undefined };
};

/** The Apps route's runner call. It checks again, so a caller that forgets `check` still reaches no phone. */
export function appsRunnerGate<Path extends string, Options>(capabilities: Capabilities,
  apps: (userId: number, id: string, path: Path, options: Options) => Promise<Response>) {
  return async (userId: number, id: string, path: Path, options: Options): Promise<Response> => {
    const refused = await checkActions(capabilities, userId, id, appsActions(path, (options as Json)?.json));
    return refused ? Response.json(refused.body, { status: refused.status }) : apps(userId, id, path, options);
  };
}

/**
 * A chunk ticket goes around the server, so it needs the upload action too: reading an install does not.
 * Old runners have no CORS on the direct port, so only a runner with `directChunk` gets one.
 */
export function directChunkGate<Input extends { userId: number; phoneId: string }, Ticket>(capabilities: Capabilities, direct: (input: Input) => Promise<Ticket>) {
  const upload = needsOf(["apk_upload"]);
  return async (input: Input): Promise<Ticket | DirectMissing> => {
    const report = await reportFor(capabilities, input.userId, input.phoneId, upload);
    // Without directChunk the relay works, so that is no refusal and not worth a new /health for each ticket.
    return report && [...upload, "directChunk"].every(name => report.capabilities.includes(name)) ? direct(input) : { missing: "old_runner" };
  };
}
