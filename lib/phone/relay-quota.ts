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
