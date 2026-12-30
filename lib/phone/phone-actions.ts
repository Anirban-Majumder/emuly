import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";
import { formatAppsActionError, type AppsActionUnavailableReason, type UnavailableControls } from "./phone-response.ts";
import type { RunnerReport } from "./runner-capabilities.ts";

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

type AppsJson = { source?: unknown; restart?: unknown; clear_data?: unknown; grantPermissions?: unknown; abi?: unknown };

/** What one Apps call does. A path with no entry throws: a new route must name its action before it can run. */
export function appsActions(path: string, json?: AppsJson): PhoneAction[] {
  if (path === "/apps") return ["list"];
  if (path === "/apps/open") return ["open", ...(json?.restart ? ["restart" as const] : []), ...(json?.clear_data ? ["clear_data" as const] : [])];
  // Only a create has a body.
  if (path === "/app-installs" && json) return [json.source === "upload" ? "apk_upload" : "url_install",
    ...(json.grantPermissions || json.abi ? ["install_flags" as const] : [])];
  if (/^\/app-installs\/[^/]+\/(?:content|complete)$/.test(path)) return ["apk_upload"];
  if (/^\/app-installs(?:\/[^/]+(?:\/cancel)?)?$/.test(path)) return ["installs"];
  if (/^\/file-fetches(?:\/|$)/.test(path)) return ["file_fetch"];
  throw new Error("No phone action for this path");
}

export const needsOf = (actions: readonly PhoneAction[]): string[] => actions.flatMap(action => [...PHONE_ACTIONS[action].needs]);

export type Refusal = { action: PhoneAction; reason: AppsActionUnavailableReason };

/**
 * The first action that this runner cannot do, and why. Undefined: go on. `report` is null when /health gave no answer.
 * - outdated: the runner is older than this server, or gives no version with its list. An update can add the feature.
 * - unsupported: a current runner does not have it, so an update adds nothing.
 * - unknown: no usable report. That is no permission, and it is no proof that the feature is missing.
 */
export function refusalOf(report: RunnerReport | null, actions: readonly PhoneAction[], serverVersion: number = RUNNER_VERSION): Refusal | undefined {
  const old = report !== null && report.version !== null && report.version < serverVersion;
  if (report?.status !== "ok") return { action: actions[0]!, reason: old ? "outdated" : "unknown" };
  const action = actions.find(name => PHONE_ACTIONS[name].needs.some(need => !report.capabilities.includes(need)));
  return action && { action, reason: old || report.version === null ? "outdated" : "unsupported" };
}

export function refusalError(id: string, { action, reason }: Refusal) {
  return formatAppsActionError({ phoneId: id, action: PHONE_ACTIONS[action].name, reason });
}

/** The actions with a control in the Apps panel. */
export const PANEL_ACTIONS = ["open", "url_install", "apk_upload"] as const satisfies readonly PhoneAction[];

/** The panel controls that this runner cannot serve, with the same error that a click would get. Undefined: none. */
export function unavailableControls(id: string, report: RunnerReport | null): UnavailableControls | undefined {
  const entries = PANEL_ACTIONS.flatMap(action => {
    const refusal = refusalOf(report, [action]);
    // Unknown locks no control: the server decides again on the click, and a short fault must not need a refresh.
    return refusal && refusal.reason !== "unknown" ? [[action, refusalError(id, refusal).body] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
