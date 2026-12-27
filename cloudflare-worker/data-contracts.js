/** Shared contracts for Node and the edge ingest port. No platform imports. */
export const TRIP_SPLIT_SECONDS = 900;

/** @param {string | null | undefined} userId @param {string} deviceId */
export function ingestLedgerDevice(userId, deviceId) {
  // Keep the legacy owner's ledger readable; registered tenants get a
  // collision-free namespace even when they use identical phone/message IDs.
  return userId == null ? deviceId : JSON.stringify([userId, deviceId]);
}

/** @param {string | null | undefined} userId @param {string} clientId */
export function ingestClientId(userId, clientId) {
  return userId == null ? clientId : JSON.stringify([userId, clientId]);
}

/** Unix seconds/milliseconds/microseconds/nanoseconds or ISO -> integer ms.
 * @param {string} raw @returns {number | null} */
export function parseGpsTimestamp(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isNaN(value)) {
    if (!Number.isFinite(value) || value < 1e9) return null;
    const ms = value >= 1e16 ? value / 1e6 : value >= 1e13 ? value / 1e3 : value >= 1e10 ? value : value * 1000;
    const integer = Math.floor(ms);
    return Number.isSafeInteger(integer) && integer <= 8.64e15 ? integer : null;
  }
  // Reject ambiguous locale dates and timezone-less date-times. The same
  // payload must resolve identically on the phone, CI and every server.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
