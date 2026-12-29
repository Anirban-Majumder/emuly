/** When a start is slow, and what to say then. Pure, so the API and the page's live timer use the same words. */

/** After this time a start is slow. A cold start (new codespace, no snapshot) often takes this long. */
export const SLOW_BOOT_S = 5 * 60;
/** After this time a start is very slow. The agent can check the events or restart. */
export const STUCK_BOOT_S = 15 * 60;

/** A sentence about a slow start, or undefined while the time is normal. */
export function slowStartNote(seconds: number): string | undefined {
  if (!(seconds >= SLOW_BOOT_S)) return undefined; // Also for an unknown time (NaN).
  return `Still starting after ${Math.floor(seconds / 60)} min. ${seconds < STUCK_BOOT_S ? "This is normal for a cold start." : "This is longer than normal."}`;
}
