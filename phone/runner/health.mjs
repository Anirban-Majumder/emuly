// @ts-check
// The reply of GET /health, in one place. It needs no key (runner-key.mjs), so each value is a number, a boolean or
// a known word: never log text, a path, command output or user content.
// Servers of other versions and the setup script read it, so the flat fields keep their names, types and places. The
// setup script finds "version" and "scripts" with grep: no nested object may have a key with one of these names.

/** What this runner can do. A runner gains names and never loses them. */
export const CAPABILITIES = Object.freeze(["appsInventory", "apkUpload", "apkInstallFlags", "urlInstall", "appLaunch", "clipboard", "adbPassthrough", "adbFiles", "unicodeText", "links", "netCheck", "sharedStream", "directStream", "agentStream", "directUpload", "directChunk", "directCall", "pushEvents", "frameGrid", "recordingTimeline", "screenshotScale", "screenshotWebp", "fileFetch", "uiTree", "egress", "appReset", "systemWrite", "talkback"]);

/** @typedef {{ apiLevel?: number, playStore?: boolean }} InstalledImage */
/**
 * The installed Android image, from the AVD config.ini. What the file does not say stays undefined, never a guess.
 * @param {string} config @returns {InstalledImage}
 */
export function installedImage(config) {
  const path = /^image\.sysdir\.1\s*=(.*)$/m.exec(config)?.[1];
  if (path === undefined) return {};
  const level = /\bandroid-(\d{1,3})(?:[.-][\w.]+)?\//.exec(path)?.[1];
  return { ...(level ? { apiLevel: Number(level) } : {}), playStore: path.includes("google_apis_playstore") };
}

/**
 * `booted` stays for older servers. `device` says more: a failed boot is not a boot in progress.
 * @param {{ version: number, key: string | null, scripts: string, image: InstalledImage, booted: boolean,
 *   device: import("./device-state.mjs").Device, host: { image_version: number | null, disk_free_mb: number | null, disk_total_mb: number | null },
 *   bootNote?: string, busy: { viewers: number, links: number, work: number, idle_ms: number } }} values
 */
export function healthReply({ version, key, scripts, image, booted, device, host, bootNote, busy }) {
  const configuration = { ...(image.playStore === undefined ? {} : { play_store: image.playStore }),
    ...(image.apiLevel === undefined ? {} : { api_level: image.apiLevel }) };
  return { ok: true, version, key, scripts, capabilities: CAPABILITIES, ...configuration, avd: "t", booted, ...host,
    ...(bootNote ? { boot_note: bootNote } : {}), busy, device, configuration };
}
