import { randomUUID } from "node:crypto";
import type { Fix } from "../agent-help.ts";
import { formatAppsActionError, PANEL_CONTROLS, type AppsActionUnavailableReason, type FormattedPhoneError, type UnavailableControls } from "./phone-response.ts";
import { isOld, type RunnerReport } from "./runner-capabilities.ts";

/**
 * The runner capabilities that each phone action needs, and its name in a refusal. The one place for this rule: the
 * API, the dashboard and the CLI all get their answer from it. An option such as `restart` is an action of its own,
 * because an older runner ignores an option that it does not know and reports success.
 */
export const PHONE_ACTIONS = {
  list: { needs: ["appsInventory"], name: "Listing apps" },
  open: { needs: ["appLaunch"], name: "Opening an app" },
  restart: { needs: ["appReset"], name: "Restarting an app" },
  clear_data: { needs: ["appReset"], name: "Clearing an app's data" },
  url_install: { needs: ["urlInstall"], name: "Installing from a link" },
  apk_upload: { needs: ["apkUpload"], name: "Uploading an APK" },
  install_flags: { needs: ["apkInstallFlags"], name: "APK not installed. Installing with -g or --abi" },
  // Reading or cancelling an install needs no feature. An install must never be out of reach because of an upload check.
  installs: { needs: [], name: "Reading installs" },
  file_fetch: { needs: ["fileFetch"], name: "Downloading a file to the phone" },
  live_feed: { needs: ["agentStream"], name: "The live feed" },
} as const satisfies Record<string, { needs: readonly string[]; name: string }>;
export type PhoneAction = keyof typeof PHONE_ACTIONS;

type AppsJson = { packageId?: unknown; source?: unknown; restart?: unknown; clear_data?: unknown; grantPermissions?: unknown; abi?: unknown; allowDowngrade?: unknown };

/** What one Apps call does. A path with no entry throws: a new route must name its action before it can run. */
export function appsActions(path: string, json?: AppsJson): PhoneAction[] {
  if (path === "/apps") return ["list"];
  if (path === "/apps/open") return ["open", ...(json?.clear_data ? ["clear_data" as const] : []), ...(json?.restart ? ["restart" as const] : [])];
  // Only a create has a body.
  if (path === "/app-installs" && json) return [json.source === "upload" ? "apk_upload" : "url_install",
    ...(json.grantPermissions || json.abi ? ["install_flags" as const] : [])];
  if (/^\/app-installs\/[^/]+\/(?:content|complete)$/.test(path)) return ["apk_upload"];
  if (/^\/app-installs(?:\/[^/]+(?:\/cancel)?)?$/.test(path)) return ["installs"];
  if (/^\/file-fetches(?:\/|$)/.test(path)) return ["file_fetch"];
  throw new Error("No phone action for this path");
}

export const needsOf = (actions: readonly PhoneAction[]): string[] => actions.flatMap(action => [...PHONE_ACTIONS[action].needs]);

type Refusal = { action: PhoneAction; reason: AppsActionUnavailableReason };

/**
 * The first action that this runner cannot do, and why. Undefined: go on. `report` is null when /health gave no answer.
 * - outdated: the runner answers, and is older than this server or gives no version. An update can add the feature.
 *   The first runners sent no list, and the very first no version either.
 * - unsupported: a current runner does not have it, so an update adds nothing.
 * - unknown: no usable report, whatever version it names. That is no permission, and it is no proof that the feature is missing.
 */
export function refusalOf(report: RunnerReport | null, actions: readonly PhoneAction[]): Refusal | undefined {
  if (!report || report.status === "failed") return { action: actions[0]!, reason: "unknown" };
  const old = isOld(report);
  if (report.status === "incomplete") return { action: actions[0]!, reason: old ? "outdated" : "unknown" };
  const action = actions.find(name => PHONE_ACTIONS[name].needs.some(need => !report.capabilities.includes(need)));
  return action && { action, reason: old ? "outdated" : "unsupported" };
}

/** `agent`: the caller has an agent key, so it can call the API itself. The dashboard has only its own controls. */
type RefusedCall = { id: string; report: RunnerReport | null; actions: readonly PhoneAction[]; json?: AppsJson; agent: boolean };

type Alternative = { text: string; fix: Fix };
/** A refused call, its phone's API path, and a test of what the runner has. */
type Refused = RefusedCall & { phone: string; can: (...names: string[]) => boolean };

/** The other source of the same install. It must take the same options, or the install would lose them and report success. */
function otherInstall(source: "url" | "upload") {
  return ({ actions, json, phone, can }: Refused): Alternative | undefined => {
    const { allowDowngrade, grantPermissions, abi } = json ?? {};
    const options = { ...(allowDowngrade ? { allowDowngrade } : {}), ...(grantPermissions ? { grantPermissions } : {}), ...(abi ? { abi } : {}) };
    if (actions.includes("install_flags") && !can(...PHONE_ACTIONS.install_flags.needs)) return undefined;
    if (source === "url") return can(...PHONE_ACTIONS.url_install.needs) ? { text: "Install the app from a public HTTPS link instead.",
      fix: { method: "POST", path: `${phone}/app-installs`, body: { source, key: randomUUID(), url: "<public HTTPS link to the APK>", ...options } } } : undefined;
    // Without direct chunks, the daily relay limit could refuse the upload.
    return can(...PHONE_ACTIONS.apk_upload.needs, "directChunk") ? { text: "Upload the APK file instead.",
      fix: { method: "POST", path: `${phone}/app-installs?direct=1`, body: { source, key: randomUUID(), filename: "<name>.apk", totalBytes: "<APK size in bytes>", ...options } } } : undefined;
  };
}

/** The same effect with adb, then a plain open. Only an agent can call adb. */
function withAdb(does: string, ...command: string[]) {
  return ({ agent, json, phone, can }: Refused): Alternative | undefined => {
    const packageId = json?.packageId;
    return agent && can("adbPassthrough") ? { text: `The app was not opened. ${does}, then open it.`,
      fix: { method: "POST", path: `${phone}/adb`, body: { args: ["shell", ...command, packageId] },
        then: { method: "POST", path: `${phone}/apps/open`, body: { packageId } } } } : undefined;
  };
}

/**
 * Another way to the same result, only if this caller can use it now: the runner has it, and the caller has the
 * right to it. An upload and a link are the same route with the same rights. `fix` is the call for an agent.
 */
const ALTERNATIVES: { [Action in PhoneAction]?: (call: Refused) => Alternative | undefined } = {
  apk_upload: otherInstall("url"),
  url_install: otherInstall("upload"),
  restart: withAdb("Stop it with adb (am force-stop)", "am", "force-stop"),
  clear_data: withAdb("Clear its data with adb (pm clear)", "pm", "clear"),
};

function alternativeTo({ action }: Refusal, call: RefusedCall): Alternative | undefined {
  const can = (...names: string[]) => names.every(name => call.report?.capabilities.includes(name));
  return ALTERNATIVES[action]?.({ ...call, can, phone: `/v1/phones/${encodeURIComponent(call.id)}` });
}

export function refusalError(refusal: Refusal, call: RefusedCall): FormattedPhoneError {
  const alternative = refusal.reason === "unsupported" ? alternativeTo(refusal, call) : undefined;
  const error = formatAppsActionError({ phoneId: call.id, action: PHONE_ACTIONS[refusal.action].name, reason: refusal.reason, alternative: alternative?.text });
  return alternative && call.agent ? { ...error, body: { ...error.body, fix: alternative.fix } } : error;
}

/** The panel controls that this runner cannot serve, with the same error that a click would get. Undefined: none. */
export function unavailableControls(id: string, report: RunnerReport | null): UnavailableControls | undefined {
  const entries = PANEL_CONTROLS.flatMap((action: PhoneAction) => {
    const refusal = refusalOf(report, [action]);
    // Unknown locks no control: the server decides again on the click, and a short fault must not need a refresh.
    return refusal && refusal.reason !== "unknown" ? [[action, refusalError(refusal, { id, report, actions: [action], agent: false }).body] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
