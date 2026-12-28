import "server-only";
import { PORTS, runnerHost } from "../../phone/runner/contracts.mjs";
import { UPLOAD_PORT_WAIT_MS, waitForDirectPort } from "./direct-stream.ts";
import { issueUploadTicket, type UploadFile } from "./direct-ticket.ts";
import { findPhone } from "./phones.ts";

/**
 * A ticket for `PUT https://<codespace>-8791.app.github.dev/adb`. Large files go straight to the phone,
 * because Vercel refuses function bodies over 4.5 MB. Undefined when EMULY_DIRECT_SECRET is not set
 * or the port could not be made public.
 */
export async function directUploadTicket(userId: number, phoneId: string, input: { args: string[]; timeout_s: number; files: UploadFile[] },
  { find = findPhone, secret = process.env.EMULY_DIRECT_SECRET } = {}) {
  if (!secret) return undefined;
  const phone = await find(userId, phoneId);
  if (!phone?.codespace_name) return undefined;
  if (!await waitForDirectPort(userId, phone.codespace_name, phone.android_started_at, UPLOAD_PORT_WAIT_MS)) return undefined;
  const issued = issueUploadTicket({ codespaceName: phone.codespace_name, phoneId, userId, ...input }, { secret });
  return issued ? { url: `https://${runnerHost(phone.codespace_name, PORTS.DIRECT)}/adb`, ...issued } : undefined;
}
