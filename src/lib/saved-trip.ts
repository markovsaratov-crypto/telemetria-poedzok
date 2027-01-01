import type { TripListItem } from "./api-client";

export function savedTrip(t: TripListItem) {
  if (t.status !== "completed" || !t.statsComputedAt || t.distanceM == null ||
      t.activeDurationSec == null || t.pointCountActual == null) return [];
  return [{distance:t.distanceM,activeDurationSec:t.activeDurationSec,
    pointCount:t.pointCountActual,ecoScore:t.ecoScore}];
}
