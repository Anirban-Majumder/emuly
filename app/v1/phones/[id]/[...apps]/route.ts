import { getUser } from "../../../../../lib/auth/auth";
import { findPhone } from "../../../../../lib/phone/phones";
import { runnerApps, runnerRequest, closeRunner } from "../../../../../lib/phone/phone-runner";
import { createPhoneSetup } from "../../../../../lib/phone/phone-setup";
import { createRunnerUpgrade } from "../../../../../lib/phone/runner-upgrade";
import { getAccessToken } from "../../../../../lib/github/github-token";
import { createPhoneAppsApi } from "../../../../../lib/phone/phone-apps-api";
import { asyncDb } from "../../../../../lib/data/async-db";
import { sharedAppAdmission } from "../../../../../lib/phone/app-admission";
import { withLease } from "../../../../../lib/data/coordination";
import { recordPhoneAgentAction, recordPhoneInstall } from "../../../../../lib/phone/phone-activity";
import { addRelayBytes, recordInstallRoute, recordLateTicket, relayAllowance, relayDailyLimit, relayUploads } from "@/lib/phone/relay-quota";
import { appsRunnerGate } from "@/lib/phone/apps-runner-gate";
import { withApiUsage } from "@/lib/diagnostics/api-usage-route";
import { createRunnerCapabilities } from "@/lib/phone/runner-capabilities";
import { directChunks } from "@/lib/phone/direct-stream";

const capabilities = createRunnerCapabilities((userId, id) => runnerRequest(userId, id, "/health"));
const upgrade = createRunnerUpgrade({ phone: findPhone, setup: createPhoneSetup({ token: getAccessToken }),
  lease: (id, work) => withLease(asyncDb(), `setup:${id}`, work),
  ready: (userId, id, codespaceName) => closeRunner(userId, id, codespaceName, "scripts_updated"),
  changed: (userId, id) => capabilities.forget(userId, id) });
const handle = createPhoneAppsApi({ user: getUser, phone: findPhone, action: recordPhoneAgentAction, log: recordPhoneInstall, logRoute: entry => recordInstallRoute(asyncDb(), entry), logLateTicket: entry => recordLateTicket(asyncDb(), entry),
  // Fail open: a missing relay_upload_bytes table (migration not run yet) or a database fault must not stop installs.
  relay: { allowance: userId => relayAllowance(asyncDb(), userId).catch(error => {
    console.error("[relay-quota] read failed, allowing the upload", error);
    return { used: 0, limit: relayDailyLimit(), left: relayDailyLimit(), resetsAt: new Date(Date.now() + 86_400_000).toISOString() };
  }), add: (userId, bytes) => addRelayBytes(asyncDb(), userId, bytes),
  uploads: userId => relayUploads(asyncDb(), userId).catch(error => {
    console.error("[relay-quota] upload count failed, allowing the upload", error);
    return undefined;
  }) },
  // Old runners have no CORS on the direct port, so only a runner with `directChunk` gets a ticket.
  direct: async input => (await capabilities.get(input.userId, input.phoneId)).includes("directChunk") ? directChunks(input) : { missing: "old_runner" },
  sharedAdmission: {
  current: (...args) => sharedAppAdmission(asyncDb()).current(...args),
  claim: (...args) => sharedAppAdmission(asyncDb()).claim(...args),
  release: (...args) => sharedAppAdmission(asyncDb()).release(...args),
}, runner: appsRunnerGate(capabilities, runnerApps), upgrade });
type Context = { params: Promise<{ id: string; apps: string[] }> };
async function route(request: Request, { params }: Context) {
  const { id, apps } = await params;
  return handle(request, id, apps);
}
// Each call is counted anonymously (docs/diagnostics-overhaul-plan.md, Part 3).
const counted = withApiUsage(route);
export { counted as GET, counted as POST, counted as PUT };
