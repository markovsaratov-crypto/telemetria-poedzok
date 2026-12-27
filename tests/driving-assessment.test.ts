import { describe, expect, it } from "vitest";
import { assessDriving } from "../src/lib/driving-assessment";
const reference = { reliability: 0.9, smoothness: 84, actualSec: 1800, expectedSec: 1800, trafficFetched: true, comparable: true, actualDistanceM: 10000, planDistanceM: 10000 };
describe("smoothness and traffic-relative efficiency", () => {
  it("does not penalize the driver merely because traffic is slow", () => {
    expect(assessDriving(reference).trafficEfficiency?.actualToExpected).toBe(1);
    expect(assessDriving({ ...reference, actualSec: 3600, expectedSec: 3600 }).smoothnessScore).toBe(84);
    expect(assessDriving({ ...reference, actualSec: 3600, expectedSec: 3600 }).trafficEfficiency?.actualToExpected).toBe(1);
  });
  it.each([null, NaN, 0.1, 0.59])("does not issue scores for low/unknown reliability %s", (reliability) => {
    expect(assessDriving({ ...reference, reliability })).toMatchObject({ quality: "low_reliability", smoothnessScore: null, trafficEfficiency: null });
  });
  it("does not treat a free-flow fallback as a traffic reference", () => {
    expect(assessDriving({ ...reference, trafficFetched: false }).trafficReason).toBe("no_traffic_reference");
  });
  it.each([2000, 20000])("rejects route mismatch in either direction (%s m)", (planDistanceM) => {
    expect(assessDriving({ ...reference, planDistanceM }).trafficReason).toBe("route_mismatch");
  });
  it("returns interpretable excess time instead of inventing a safety/fuel score", () => {
    expect(assessDriving({ ...reference, actualSec: 2250 }).trafficEfficiency).toEqual({ actualToExpected: 1.25, deltaSec: 450 });
  });
  it("rejects zero/nonfinite durations", () => {
    expect(assessDriving({ ...reference, expectedSec: Infinity }).trafficEfficiency).toBeNull();
    expect(assessDriving({ ...reference, actualSec: 0 }).trafficEfficiency).toBeNull();
  });
});

import { computeSessionStats } from "../src/lib/session-stats";
it("retains low-accuracy observations while withholding an unsupported score", () => {
  const start=Date.parse("2026-09-18T10:00:00Z");
  const points=Array.from({length:81},(_,i)=>({lat:51.5+i*30/111320,lon:46,speed:15,altitude:null,accuracy:500,bearing:0,timestamp:start+i*2000}));
  const result=computeSessionStats({id:"uncertain",startTime:new Date(start).toISOString(),endTime:new Date(start+160000).toISOString(),routeHash:null,topologyHash:null},points);
  expect(result.kind).toBe("full");
  expect(result.payload.pointCount).toBe(81);
  if(result.kind==="full") expect(result.payload.methodology.ecoScore.value).toBeNull();
});
