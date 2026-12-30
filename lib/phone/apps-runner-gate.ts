import { runnerUpdateMessage } from "./phone-response.ts";

type Capabilities = { get(userId: number, id: string, needs: readonly string[]): Promise<readonly string[]> };

/**
 * The Apps route's runner call. It reads the cached runner capabilities (not a /health call per
 * request or upload chunk) and refuses with runner_update_required when the runner is too old.
 */
export function appsRunnerGate<Path extends string, Options>(capabilities: Capabilities,
  apps: (userId: number, id: string, path: Path, options: Options) => Promise<Response>) {
  return async (userId: number, id: string, path: Path, options: Options): Promise<Response> => {
    // Each needed capability, with the name of the feature in the refusal.
    const needs: [capability: string, feature: string][] = [["apkUpload", "Apps"]];
    if (path.startsWith("/file-fetches")) needs.push(["fileFetch", "File fetch"]);
    // Older runners silently ignore unsupported install and launch options.
    const json = (options as { json?: { restart?: boolean; clear_data?: boolean; grantPermissions?: boolean; abi?: string } } | undefined)?.json;
    if (path === "/app-installs" && (json?.grantPermissions || json?.abi)) needs.push(["apkInstallFlags", "APK not installed. Using -g or --abi"]);
    if (path === "/apps/open" && (json?.restart || json?.clear_data)) needs.push(["appReset", "restart and clear_data"]);
    const can = await capabilities.get(userId, id, needs.map(([capability]) => capability));
    const missing = needs.find(([capability]) => !can.includes(capability));
    if (missing) return Response.json({ error: runnerUpdateMessage(id, missing[1]), errorCode: "runner_update_required" }, { status: 503 });
    return apps(userId, id, path, options);
  };
}
