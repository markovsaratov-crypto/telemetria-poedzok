// Routing API v7 contract:
// https://docs.2gis.com/api/navigation/routing/reference/routing
export function routingV7Url(key: string, proxyUrl = ""): string {
  const url = new URL(proxyUrl || "https://routing.api.2gis.com");
  url.pathname = url.pathname.replace(/\/$/, "") + "/routing/7.0.0/global";
  url.searchParams.set("key", key);
  return url.toString();
}

export function routingV7Body(
  startLat: number, startLon: number, endLat: number, endLon: number,
  departAtMs?: number,
) {
  const hasDeparture = departAtMs != null && Number.isFinite(departAtMs) && departAtMs > 0;
  return {
    points: [
      { lat: startLat, lon: startLon, type: "stop" },
      { lat: endLat, lon: endLon, type: "stop" },
    ],
    transport: "driving",
    output: "detailed",
    locale: "ru",
    route_mode: "fastest",
    traffic_mode: hasDeparture ? "statistics" : "jam",
    ...(hasDeparture ? { utc: Math.floor(departAtMs / 1000) } : {}),
  };
}

// A traffic request can return a route WITHOUT traffic. Do not infer success
// from the request mode or a substring shared with a negative response.
export function routingV7HasTraffic(algorithm: unknown): boolean {
  if (typeof algorithm !== "string") return false;
  const normalized = algorithm.toLowerCase().replace(/ё/g, "е").trim().replace(/\s+/g, " ");
  return /^(с учетом пробок|with traffic(?: jams)?)$/.test(normalized);
}

type Path = { distance?: unknown; duration?: unknown; geometry?: Array<{ selection?: string }> };
type Route = {
  total_distance: number;
  total_duration: number;
  algorithm?: unknown;
  maneuvers?: Array<{ outcoming_path?: Path | Path[] }>;
};

export function routingV7Result(data: unknown): Route | null {
  if (!data || typeof data !== "object") return null;
  const response = data as { status?: unknown; type?: unknown; result?: unknown };
  if (response.status !== "OK" || response.type !== "result" || !Array.isArray(response.result)) return null;
  const route = response.result[0] as Route | undefined;
  if (!route || !Number.isFinite(route.total_distance) || route.total_distance <= 0 ||
      !Number.isFinite(route.total_duration) || route.total_duration <= 0) return null;
  return route;
}
