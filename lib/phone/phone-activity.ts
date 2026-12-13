import "server-only";
import { asyncDb } from "../data/async-db.ts";
import { adbCommandLabel, adbEventMeta, setsDisplaySize } from "./agent-action.ts";
import { redact } from "./phone-mutations.ts";

/** Activity rows show what the agent asked adb to do without storing tapped text or file contents. */
export async function recordPhoneAdb({ userId, phoneId, args, agentKeyId, exitCode, note, at = Date.now() }: {
  userId: number; phoneId: string; args: string[]; agentKeyId?: number; exitCode: number; note?: string | null; at?: number;
}) {
  const suffix = agentKeyId === undefined ? "" : ` [agent key ${agentKeyId}]`;
  const message = `adb ${adbCommandLabel(args)}${exitCode === 0 ? "" : ` (exit ${exitCode})`}${suffix}`;
  const insert = { sql: "INSERT INTO events (user_id, phone_id, ts, kind, message, meta) VALUES (?, ?, ?, 'adb', ?, ?)",
    args: [userId, phoneId, new Date(at).toISOString(), redact(message), adbEventMeta(args, exitCode, agentKeyId, note)] };
  if (!setsDisplaySize(args)) { await asyncDb().execute(insert); return; }
  // Clear first in the same write, so the stream that wakes on the insert never sees the old size.
  await asyncDb().batch([
    { sql: "UPDATE phones SET display_size = NULL WHERE id = ? AND user_id = ?", args: [phoneId, userId] },
    insert,
  ], "write");
}

/** One row per agent-device call. Only the command name is stored, never refs, selectors or typed text. */
export async function recordPhoneAgentDevice({ userId, phoneId, command, status, at = Date.now() }: {
  userId: number; phoneId: string; command: string | null; status: number; at?: number;
}) {
  const message = `agent-device ${command ?? "request"}${status < 400 ? "" : ` (HTTP ${status})`}`;
  await asyncDb().execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (?, ?, ?, 'agent_device', ?)",
    args: [userId, phoneId, new Date(at).toISOString(), redact(message)] });
}

/** One row per agent call that is not adb (screenshot, recording). The label says what it did; meta keeps the call. */
export async function recordPhoneAgentAction({ userId, phoneId, agentKeyId, label, command, note, at = Date.now() }: {
  userId: number; phoneId: string; agentKeyId: number; label: string; command: string; note: string | null; at?: number;
}) {
  const meta = JSON.stringify({ agent_key_id: agentKeyId, command, ...(note ? { note } : {}) });
  await asyncDb().execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message, meta) VALUES (?, ?, ?, 'agent', ?, ?)",
    args: [userId, phoneId, new Date(at).toISOString(), redact(`${label} [agent key ${agentKeyId}]`), meta] });
}

/** An APK install start or a relay limit hit, for any caller (browser or agent). Kind "action", like start and stop. */
export async function recordPhoneInstall({ userId, phoneId, message, meta, at = Date.now() }: {
  userId: number; phoneId: string; message: string; meta: Record<string, unknown>; at?: number;
}) {
  // A retried create returns the same operation: write its start once, so direct and relay counts stay true.
  const operationId = typeof meta.operation_id === "string" ? meta.operation_id : null;
  await asyncDb().execute({ sql: `INSERT INTO events (user_id, phone_id, ts, kind, message, meta) SELECT ?, ?, ?, 'action', ?, ?
      WHERE ? IS NULL OR NOT EXISTS (SELECT 1 FROM events WHERE phone_id = ? AND kind = 'action' AND json_extract(meta, '$.operation_id') = ?)`,
    args: [userId, phoneId, new Date(at).toISOString(), redact(message), JSON.stringify(meta), operationId, phoneId, operationId] });
}
