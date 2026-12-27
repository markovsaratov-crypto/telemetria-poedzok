/** Two independent indicators. Neither estimates fuel use or safety. */
export interface DrivingAssessment {
  version: 1;
  quality: "sufficient" | "low_reliability";
  smoothnessScore: number | null;
  trafficEfficiency: { actualToExpected: number; deltaSec: number } | null;
  trafficReason: "available" | "low_reliability" | "no_traffic_reference" | "route_mismatch" | "invalid_duration";
}

export function assessDriving(input: {
  reliability: number | null;
  smoothness: number | null;
  actualSec: number;
  expectedSec: number | null;
  trafficFetched: boolean;
  comparable: boolean | null;
  actualDistanceM: number;
  planDistanceM: number | null;
}): DrivingAssessment {
  const reliable = input.reliability != null && Number.isFinite(input.reliability) && input.reliability >= 0.6 && input.reliability <= 1;
  const out: DrivingAssessment = {
    version: 1,
    quality: reliable ? "sufficient" : "low_reliability",
    smoothnessScore: reliable && input.smoothness != null && Number.isFinite(input.smoothness)
      ? Math.round(Math.max(0, Math.min(100, input.smoothness))) : null,
    trafficEfficiency: null,
    trafficReason: "low_reliability",
  };
  if (!reliable) return out;
  if (!input.trafficFetched) { out.trafficReason = "no_traffic_reference"; return out; }
  // Symmetric coverage: a plan twice as long is just as misleading as a
  // plan half as long. Speeding is not converted into a higher driver score.
  const ratio = input.planDistanceM != null && input.actualDistanceM > 0
    ? input.planDistanceM / input.actualDistanceM : NaN;
  if (input.comparable !== true || !Number.isFinite(ratio) || ratio < 0.8 || ratio > 1.25) {
    out.trafficReason = "route_mismatch"; return out;
  }
  if (!Number.isFinite(input.actualSec) || input.actualSec <= 0 || input.expectedSec == null || !Number.isFinite(input.expectedSec) || input.expectedSec <= 0) {
    out.trafficReason = "invalid_duration"; return out;
  }
  out.trafficReason = "available";
  out.trafficEfficiency = {
    actualToExpected: Math.round(input.actualSec / input.expectedSec * 1000) / 1000,
    deltaSec: Math.round(input.actualSec - input.expectedSec),
  };
  return out;
}
