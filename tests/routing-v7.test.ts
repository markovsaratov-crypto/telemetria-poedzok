import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { routingV7Body, routingV7Url, routingV7Result, routingV7HasTraffic } from "../src/lib/routing/2gis-v7";

vi.mock("../src/lib/settings", () => ({
  getSettingSync: (key: string) => key === "TWO_GIS_API_KEY" ? "test-key" : "",
}));
vi.mock("../src/lib/env", () => ({ env: () => ({ OSRM_BASE_URL: "https://osrm.test" }) }));
vi.mock("../src/lib/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../src/lib/routing/circuit-breaker", () => ({
  checkCircuit: () => true, recordSuccess: vi.fn(), recordFailure: vi.fn(),
}));
vi.mock("../src/lib/route-cache", () => ({
  routeCacheGet: () => undefined, routeCacheKey: () => "test", routeCachePut: vi.fn(),
}));
import { routeRequest } from "../src/lib/routing/chain";

const departure = Date.UTC(2026, 11, 26, 11, 12, 0);
const route = (algorithm: unknown = "с учётом пробок") => ({
  status: "OK", type: "result",
  result: [{
    algorithm, total_distance: 2400, total_duration: 360,
    maneuvers: [{ outcoming_path: { distance: 2400, duration: 360,
      geometry: [{ selection: "LINESTRING(45.96 51.59, 45.98 51.6)" }] } }],
  }],
});
const request = () => routeRequest(51.59, 45.96, 51.6, 45.98, departure);
const mockedFetch = vi.fn();
beforeEach(() => { mockedFetch.mockReset(); vi.stubGlobal("fetch", mockedFetch); });
afterEach(() => vi.unstubAllGlobals());

describe("2GIS Routing v7", () => {
  it("uses v7 with encoded API key and preserves proxy parameters", () => {
    expect(routingV7Url("a&b")).toBe("https://routing.api.2gis.com/routing/7.0.0/global?key=a%26b");
    const proxy = new URL(routingV7Url("a&b", "https://proxy.test/base/?secret=x"));
    expect(proxy.pathname).toBe("/base/routing/7.0.0/global");
    expect(proxy.searchParams.get("secret")).toBe("x");
    expect(proxy.searchParams.get("key")).toBe("a&b");
  });
  it("requests driving, detailed geometry and statistics at departure", () => {
    expect(routingV7Body(51.59, 45.96, 51.6, 45.98, departure)).toEqual({
      points: [{ lat: 51.59, lon: 45.96, type: "stop" }, { lat: 51.6, lon: 45.98, type: "stop" }],
      transport: "driving", output: "detailed", locale: "ru",
      route_mode: "fastest", traffic_mode: "statistics", utc: departure / 1000,
    });
    expect(routingV7Body(51, 45, 52, 46)).toMatchObject({ traffic_mode: "jam" });
    expect(routingV7Body(51, 45, 52, 46)).not.toHaveProperty("utc");
  });
  it.each(["с учётом пробок", "С учетом пробок", "with traffic", "with traffic jams"])("recognizes %s", (algorithm) => {
    expect(routingV7HasTraffic(algorithm)).toBe(true);
  });
  it.each(["без учёта пробок", "without traffic", "traffic unavailable", "", null])("does not falsely report %s", (algorithm) => {
    expect(routingV7HasTraffic(algorithm)).toBe(false);
  });
  it("keeps a successful route with geometry and confirmed traffic", async () => {
    mockedFetch.mockResolvedValueOnce(Response.json(route()));
    const result = await request();
    expect(mockedFetch.mock.calls[0][0]).toBe("https://routing.api.2gis.com/routing/7.0.0/global?key=test-key");
    expect(JSON.parse(mockedFetch.mock.calls[0][1].body).traffic_mode).toBe("statistics");
    expect(result).toMatchObject({ provider: "2gis", distanceM: 2400, durationSec: 360,
      trafficFetched: true, trafficDistanceM: 2400, trafficDurationSec: 360,
      polyline: [[51.59,45.96],[51.6,45.98]] });
    expect(result.segments[0].trafficSource).toBe("2gis");
  });
  it("keeps a valid road route but no traffic metrics when statistics unavailable", async () => {
    mockedFetch.mockResolvedValueOnce(Response.json(route("без учёта пробок")));
    const result = await request();
    expect(result).toMatchObject({ provider: "2gis", trafficFetched: false,
      trafficDistanceM: null, trafficDurationSec: null, planDistanceM: 2400 });
    expect(result.segments[0].trafficSource).toBeUndefined();
    expect(result.trafficUtc).toBeUndefined();
  });
  it.each([
    { status: "FAIL", type: "error", result: [] },
    { ...route(), status: "ROUTE_NOT_FOUND" },
    { ...route(), result: [{ total_distance: 0, total_duration: 25 }] },
    { ...route(), result: [{ total_distance: 100, total_duration: "300" }] },
  ])("rejects unsuccessful or malformed HTTP 200 response", async (data) => {
    expect(routingV7Result(data)).toBeNull();
    mockedFetch.mockResolvedValueOnce(Response.json(data));
    mockedFetch.mockResolvedValueOnce(Response.json({routes:[{distance: 2300, duration: 320, geometry:{coordinates:[[45.96,51.59],[45.98,51.6]]}}]}));
    expect(await request()).toMatchObject({ provider: "osrm", trafficFetched:false });
  });
  it("falls back honestly when both providers fail", async () => {
    mockedFetch.mockResolvedValueOnce(new Response("", { status:403 }));
    mockedFetch.mockResolvedValueOnce(new Response("", { status:503 }));
    expect(await request()).toMatchObject({ provider:"haversine", trafficFetched:false, trafficDurationSec:null });
  });
});
