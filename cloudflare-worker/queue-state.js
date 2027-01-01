// Retain periodic reconciliation and fail open on schema errors.
export async function idleTick(db, minute) {
  if (!db || minute % 5 === 0) return false;
  try {
    const row = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM TrafficJob WHERE status IN ('pending','running'))
      OR EXISTS(SELECT 1 FROM ExportJob WHERE status IN ('pending','running'))
      OR EXISTS(SELECT 1 FROM Session WHERE status='recording' AND deletedAt IS NULL)
      OR EXISTS(SELECT 1 FROM Trip WHERE status='recording' AND deletedAt IS NULL)
      AS busy`).first();
    return row?.busy === 0;
  } catch { return false; }
}
