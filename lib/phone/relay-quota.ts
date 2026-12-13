import type { Client } from "@libsql/client";

/** Rows of relay_upload_bytes older than this many days are deleted on write. */
export const RELAY_KEEP_DAYS = 7;

/**
 * APK bytes one user may send through the Vercel relay each UTC day. Shared by the browser and every agent key.
 * Only relay APK chunks count: adb, screenshots, the UI tree, direct chunks and URL installs never do.
 * There is no size limit per file: a file larger than what is left goes straight to the phone instead.
 * EMULY_RELAY_DAILY_MB changes it (a positive whole number of MB).
 */
export const RELAY_DAILY_BYTES = 500 * 1024 * 1024;

/** The daily relay limit in bytes, from EMULY_RELAY_DAILY_MB when it is valid. */
export function relayDailyLimit(value = process.env.EMULY_RELAY_DAILY_MB): number {
  const mb = Number(value);
  return value && Number.isSafeInteger(mb) && mb > 0 ? mb * 1024 * 1024 : RELAY_DAILY_BYTES;
}

/** Relay bytes this user has left today. Never below 0. */
export async function relayAllowance(database: Client, userId: number, now = Date.now(), limit = relayDailyLimit()) {
  const used = await relayBytesToday(database, userId, now);
  return { used, limit, left: Math.max(0, limit - used), resetsAt: `${relayDay(now + 86_400_000)}T00:00:00.000Z` };
}

/** The UTC day of `now`, as YYYY-MM-DD. */
export function relayDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** APK bytes this user sent through the Vercel relay on the UTC day of `now`. */
export async function relayBytesToday(database: Client, userId: number, now = Date.now()): Promise<number> {
  const row = (await database.execute({ sql: "SELECT bytes FROM relay_upload_bytes WHERE user_id = ? AND day = ?",
    args: [userId, relayDay(now)] })).rows[0];
  return row ? Number(row.bytes) : 0;
}

/**
 * Adds `bytes` to this user's relay total for today, and deletes rows older than RELAY_KEEP_DAYS.
 * Returns the new total for today.
 */
export async function addRelayBytes(database: Client, userId: number, bytes: number, now = Date.now()): Promise<number> {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return relayBytesToday(database, userId, now);
  const day = relayDay(now);
  const oldest = relayDay(now - RELAY_KEEP_DAYS * 86_400_000);
  const [, total] = await database.batch([
    { sql: "DELETE FROM relay_upload_bytes WHERE day < ?", args: [oldest] },
    { sql: `INSERT INTO relay_upload_bytes (user_id, day, bytes) VALUES (?, ?, ?)
      ON CONFLICT(user_id, day) DO UPDATE SET bytes = bytes + excluded.bytes RETURNING bytes`, args: [userId, day, bytes] },
  ], "write");
  return Number(total!.rows[0]!.bytes);
}

export type RelayAllowance = Awaited<ReturnType<typeof relayAllowance>>;

/** An agent upload above this size gets a direct ticket even without ?direct=1 (GitHub's port proxy takes 16 MiB at most). */
export const DIRECT_DEFAULT_BYTES = 16 * 1024 * 1024;

/**
 * Pure: the 429 body when an upload would pass the daily relay limit. It names the ways that cost the relay
 * nothing, so the agent or the user keeps working: direct chunks, emuly install, emuly dev with local adb, a URL.
 * Only the relay path for APKs stops. adb, screenshots and every other route keep working.
 */
export function relayQuotaBody(phoneId: string, allowance: RelayAllowance, directPossible: boolean) {
  const mb = (bytes: number) => Math.floor(bytes / (1024 * 1024));
  const path = `/v1/phones/${phoneId}/app-installs`;
  return {
    error: "relay_quota_exceeded",
    message: `You sent ${mb(allowance.used)} MB of APKs through the Emuly relay today. The limit is ${mb(allowance.limit)} MB a day, `
      + `and it resets at ${allowance.resetsAt}. Other phone actions still work. `
      + (directPossible
        ? `Send the APK straight to the phone: POST ${path}?direct=1, then PUT the chunks to the direct url in the answer, or run emuly install. `
        : `This phone cannot take direct uploads yet: POST /v1/phones/${phoneId}/apps/update first, then use ${path}?direct=1. `)
      + `Other ways with no limit: emuly dev with local adb install, or POST ${path} with {"source":"url"} for an APK at an HTTPS URL.`,
    used_bytes: allowance.used, limit_bytes: allowance.limit, left_bytes: allowance.left, resets_at: allowance.resetsAt,
    fix: directPossible ? { method: "POST", path: `${path}?direct=1` } : { method: "POST", path: `/v1/phones/${phoneId}/apps/update` },
  };
}
