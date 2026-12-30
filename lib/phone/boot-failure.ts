import { SETUP_FAILURE_DETAIL, SETUP_GAVE_UP_DETAIL, SETUP_NEWER_FILES_DETAIL, SETUP_STUCK_DETAIL, SETUP_UNKNOWN_CHOICES_DETAIL } from "./phone-lifecycle.ts";
import { BOOT_FAILED_DETAIL, phoneStage, STOP_UNCONFIRMED, type PhoneFacts } from "./phone-stage.ts";

export type BootFailure = {
  /** One of Emuly's own fixed texts, never stored free text: state_detail can hold a GitHub message. */
  reason: string;
  /** "automatic": Emuly tries again by itself. "user_action": the next try needs a request from the user or the agent. */
  retry: "automatic" | "user_action";
};

/** The only stored texts that may leave as a reason. */
const SAFE_REASONS: ReadonlySet<string> =
  new Set([SETUP_FAILURE_DETAIL, SETUP_GAVE_UP_DETAIL, SETUP_STUCK_DETAIL, SETUP_NEWER_FILES_DETAIL, SETUP_UNKNOWN_CHOICES_DETAIL, BOOT_FAILED_DETAIL, STOP_UNCONFIRMED]);
const safeReason = (stored: string | null | undefined, generic: string) => stored && SAFE_REASONS.has(stored) ? stored : generic;

export type FailedPhone = PhoneFacts & { codespace_name?: string | null };

/** GitHub did not confirm the create. It can have worked with only its reply lost: the next sync then finds the codespace. */
export const createUnconfirmed = (phone: FailedPhone) => phone.state === "error" && Boolean(phone.codespace_name?.startsWith("pending:"));

/** Why the phone failed and the next request for an agent, or null when it did not fail. */
export function bootFailure(phone: FailedPhone): { failure: BootFailure; hint: string } | null {
  const stage = phoneStage(phone);
  if (stage === "stop_failed") return userAction(STOP_UNCONFIRMED, "POST stop again, then wait_for=stopped.");
  if (stage !== "failed") return null;
  switch (phone.state) {
    case "booting": return { failure: { reason: safeReason(phone.state_detail, "Phone setup failed."), retry: "automatic" },
      hint: "Keep waiting with wait_for=ready. Emuly tries the setup again by itself. Do not start the phone again." };
    // A start does nothing for a codespace that already runs, so the phone must stop first.
    case "running": return userAction(safeReason(phone.android_error, "Android did not start."),
      "POST stop, wait_for=stopped, then POST start. Tell the user if it fails again.");
    default: return createUnconfirmed(phone)
      ? userAction("GitHub did not confirm a codespace for this phone.",
        "Do not start this phone. Read it again in a few minutes, because Emuly checks GitHub for it. If it still fails, the user can see why at browser_url. Ask the user before you create a new phone.")
      : userAction(safeReason(phone.state_detail, "The phone could not start."),
        "POST start, then wait_for=ready. If it fails again, tell the user. The user can see more at browser_url.");
  }
}

const userAction = (reason: string, hint: string) => ({ failure: { reason, retry: "user_action" as const }, hint });
