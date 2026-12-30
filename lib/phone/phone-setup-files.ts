import { PHONE_IMAGES } from "../shared/phone-images.ts";

/** What a phone installs from. A phone gets one of these when it is made and keeps it (phones.play_store). */
export type PhoneConfiguration = keyof typeof PHONE_IMAGES;

/**
 * What a file is for:
 * - setup: starts setup in the codespace and reports its progress.
 * - runner: parts of the runner that are not about Android, such as keys, events, the direct port and the network.
 * - android: installs, boots and stops the emulator, and starts the runner with its Android SDK.
 * - androidRunner: the runner itself and its Android tools, such as adb, scrcpy, apps, links and recordings.
 * Files of the first two groups never need a file of the last two (phone-setup-files.test.ts).
 */
type SetupFileGroup = "setup" | "runner" | "android" | "androidRunner";

/**
 * Every file that setup can copy into a codespace, relative to `phone/` in this repository.
 * The upload and the script hash use this order, so a new order gives every phone a new setup.
 * scripts/progress.sh stays first: setupScript() writes it and sources it before the other files.
 */
export const SETUP_FILES: readonly (readonly [SetupFileGroup, string])[] = [
  ["setup", "scripts/progress.sh"],
  ["setup", "scripts/node-path.sh"],
  ["setup", "scripts/read-progress.py"],
  ["setup", "scripts/bounded-log.py"],
  ["android", "scripts/preload.py"],
  ["android", "scripts/setup.sh"],
  ["android", "scripts/boot.sh"],
  ["android", "scripts/stop.sh"],
  ["android", "scripts/start-runner.sh"],
  ["setup", "scripts/autostart.sh"],
  ["androidRunner", "runner/runner.mjs"],
  ["androidRunner", "runner/agent-device-proxy.mjs"],
  ["androidRunner", "runner/apps.mjs"],
  ["androidRunner", "runner/apps-protocol.mjs"],
  ["androidRunner", "runner/adb-protocol.mjs"],
  ["androidRunner", "runner/adb-replay.mjs"],
  ["androidRunner", "runner/routes.mjs"],
  ["androidRunner", "runner/apk-download.mjs"],
  ["runner", "runner/safe-download.mjs"],
  ["androidRunner", "runner/file-fetch.mjs"],
  ["androidRunner", "runner/scrcpy.mjs"],
  ["androidRunner", "runner/scrcpy-hub.mjs"],
  ["androidRunner", "runner/scrcpy-protocol.mjs"],
  ["androidRunner", "runner/paste-text.mjs"],
  ["androidRunner", "runner/recording.mjs"],
  ["androidRunner", "runner/timeline.mjs"],
  ["androidRunner", "runner/timeline-text.mjs"],
  ["androidRunner", "runner/recording-frame.mjs"],
  ["androidRunner", "runner/grid.mjs"],
  ["androidRunner", "runner/ui-tree.mjs"],
  ["androidRunner", "runner/ui-session.mjs"],
  ["androidRunner", "runner/ui-live.mjs"],
  ["androidRunner", "runner/ui-reader-jar.mjs"],
  ["androidRunner", "runner/talkback.mjs"],
  ["androidRunner", "runner/talkback-route.mjs"],
  ["androidRunner", "runner/mp4-mux.mjs"],
  ["androidRunner", "runner/links.mjs"],
  ["runner", "runner/links-protocol.mjs"],
  ["runner", "runner/direct-ticket.mjs"],
  ["runner", "runner/direct-server.mjs"],
  ["runner", "runner/events.mjs"],
  ["runner", "runner/latest-queue.mjs"],
  ["androidRunner", "runner/install-notifier.mjs"],
  ["runner", "runner/links-notifier.mjs"],
  ["runner", "runner/runner-key.mjs"],
  ["runner", "runner/egress.mjs"],
  ["runner", "runner/egress-dns.mjs"],
  ["runner", "runner/ip-policy.mjs"],
  ["androidRunner", "runner/system-write.mjs"],
  ["runner", "runner/host-info.mjs"],
  ["runner", "runner/contracts.mjs"],
  ["android", "scripts/ports.sh"],
  ["android", "scripts/env.sh"],
  ["setup", "scripts/launch-setup.sh"],
];

/** The runner imports its Android tools, so both Android configurations need all four groups today. */
const GROUPS: Record<PhoneConfiguration, readonly SetupFileGroup[]> = {
  standard: ["setup", "runner", "android", "androidRunner"],
  playStore: ["setup", "runner", "android", "androidRunner"],
};

/** The files of one configuration, in upload order. Throws for a configuration that has no list: a phone never gets a partial one. */
export function setupFiles(configuration: PhoneConfiguration): string[] {
  if (!Object.hasOwn(GROUPS, configuration)) throw new Error("This phone configuration has no setup files.");
  const groups = GROUPS[configuration];
  return SETUP_FILES.filter(([group]) => groups.includes(group)).map(([, file]) => file);
}
