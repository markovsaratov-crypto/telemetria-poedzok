// src/lib/routing/chain.ts — 3-уровневая цепочка маршрутизации (§3.2):
// 1) 2ГИС Routing API 7.0.0 (primary, traffic-aware)
// 2) OSRM demo server (fallback, без пробок)
// 3) Гаверсинус 40 км/ч (last resort)
import { env } from "../env";
import { routingV7Url, routingV7Body, routingV7Result, routingV7HasTraffic } from "./2gis-v7";
import { getSettingSync } from "../settings";
import { logger } from "../logger";
import { checkCircuit, recordFailure, recordSuccess } from "./circuit-breaker";
// v2.38.2 (ревью F64): кэш результатов маршрутизации §13.4/§14: snap-to-grid +
// ToD-бакет, in-memory LRU, TTL 24 ч (src/lib/route-cache.ts). Кэшируем ДО цепочки
// провайдеров (ежедневные одинаковые маршруты не бьют квоту 2ГИС заново).
import { routeCacheGet, routeCacheKey, routeCachePut } from "../route-cache";
// P2-14: канонический гаверсинус — src/lib/geo.ts (была локальная копия)
import { haversineM as haversine } from "@/lib/geo";
export { haversine };

export interface RouteSegment {
  lat: number;
  lon: number;
  distanceM?: number; // P1-7: длина сегмента (м) — от провайдера
  durationSec?: number; // P1-7: время сегмента (с) — от провайдера
  planSpeedKmh?: number; // P1-7: плановая скорость сегмента (км/ч)
  trafficSpeedKmh?: number;
  trafficDurationSec?: number;
  trafficSource?: string;
  trafficUtc?: string;
}

export interface RouteResult {
  // v2.25.0 (П.5): string — мульти-leg план может комбинировать провайдеров
  // («2gis+osrm», каждая поездка записи маршрутизируется своим каналом)
  provider: string;
  distanceM: number;
  durationSec: number;
  polyline: [number, number][];
  segments: RouteSegment[];
  cached?: boolean;
  diagnostics?: string[];
  trafficMode?: string;
  trafficFetched?: boolean;
  trafficUtc?: string;
  // P1-7: план-фактные поля результата (§6.1/§6.4 методологии)
  planDistanceM?: number | null; // план без трафика (OSRM/haversine); для 2ГИС null
  planDurationSec?: number | null;
  trafficDistanceM?: number | null; // с учётом пробок (2ГИС)
  trafficDurationSec?: number | null;
  // v2.25.0 (П.5): мульти-leg план — ворчер маршрутизирует каждую поездку
  // записи отдельно; дистанции/времена — суммы по legs, legDirectM — Σ прямых
  // участков для базовой линии §3.2 (без сквозного спана).
  legCount?: number;
  legDirectM?: number;
}

async function route2Gis(
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number,
  departAtMs: number | undefined,
  diagnostics: string[]
): Promise<RouteResult | null> {
  const key = getSettingSync("TWO_GIS_API_KEY");
  if (!key) { diagnostics.push("2gis:unconfigured"); return null; }
  if (!checkCircuit("2gis")) {
    diagnostics.push("2gis:circuit");
    logger.warn("2ГИС circuit open, skip", { provider: "2gis" });
    return null;
  }
  try {
    const proxyUrl = getSettingSync("TWO_GIS_PROXY_URL") || process.env.TWO_GIS_PROXY_URL || "";
    const apiUrl = routingV7Url(key, proxyUrl);
    // Время старта → статистика пробок, НЕ фактические исторические пробки.
    const body = routingV7Body(startLat, startLon, endLat, endLon, departAtMs);
    const res = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      recordFailure("2gis");
      diagnostics.push(`2gis:http-${res.status}`);
      logger.warn("2ГИС non-ok", { status: res.status });
      return null;
    }
    const route = routingV7Result(await res.json());
    if (!route) {
      recordFailure("2gis");
      diagnostics.push("2gis:invalid");
      logger.warn("2ГИС invalid routing response", { provider: "2gis" });
      return null;
    }
    const distanceM = route.total_distance;
    const durationSec = route.total_duration;
    const hasTraffic = routingV7HasTraffic(route.algorithm);

    // Extract polyline from maneuvers
    // P1-7: per-segment дистанция/время — манёвр содержит outcoming_path {distance, duration, geometry[]};
    // значения пути распределяем по его координатам пропорционально.
    const segments: RouteSegment[] = [];
    const polyline: [number, number][] = [];
    const maneuvers = route.maneuvers || [];
    for (const m of maneuvers) {
      // R5.1: 2ГИС может вернуть outcoming_path как объект (один путь) ИЛИ
      // как массив путей — нормализуем в массив, иначе `for of` упадёт с
      // "X is not iterable" на реально полученном ответе.
      // v2.19.0: типизировано (было `any[]`)
      const rawPaths = m.outcoming_path;
      type DgisPath = { distance?: unknown; duration?: unknown; geometry?: Array<{ selection?: string }> };
      const paths: DgisPath[] = Array.isArray(rawPaths)
        ? rawPaths
        : rawPaths
          ? [rawPaths]
          : [];
      for (const path of paths) {
        const pathDistance = Number(path.distance) || 0;
        const pathDuration = Number(path.duration) || 0;
        const geometry = path.geometry || [];
        const pathCoords: [number, number][] = [];
        for (const g of geometry) {
          if (g.selection) {
            // Parse LINESTRING(lon1 lat1, lon2 lat2, ...)
            const coords = g.selection.replace("LINESTRING(", "").replace(")", "").split(",");
            for (const c of coords) {
              const [lon, lat] = c.trim().split(/\s+/).map(Number);
              if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
                pathCoords.push([lat, lon]);
              }
            }
          }
        }
        const n = pathCoords.length;
        if (n === 0) continue;
        const perDist = n > 0 ? pathDistance / n : 0;
        const perDur = n > 0 ? pathDuration / n : 0;
        for (const [lat, lon] of pathCoords) {
          polyline.push([lat, lon]);
          segments.push({
            lat,
            lon,
            distanceM: Math.round(perDist * 100) / 100,
            durationSec: Math.round(perDur * 100) / 100,
            planSpeedKmh: perDur > 0 ? Math.round((perDist / perDur) * 3.6 * 10) / 10 : undefined,
            trafficSpeedKmh: hasTraffic && perDur > 0 ? Math.round((perDist / perDur) * 3.6 * 10) / 10 : undefined,
            trafficSource: hasTraffic ? "2gis" : undefined,
            trafficUtc: undefined,
          });
        }
      }
    }
    recordSuccess("2gis");
    return {
      provider: "2gis",
      distanceM,
      durationSec,
      polyline,
      segments,
      trafficFetched: hasTraffic,
      trafficMode: hasTraffic ? body.traffic_mode : undefined,
      trafficUtc: hasTraffic ? new Date(body.utc != null ? body.utc * 1000 : Date.now()).toISOString() : undefined,
      // v2.33.0: план = оценка 2ГИС (маршрут по дорогам, время с пробками на
      // момент старта — utc в запросе). Свободный поток 2ГИС отдельно не отдаёт,
      // его справочная оценка (гаверсинус/40) считается в planFactFromJobResult
      // только для timeLostToTrafficSec. Раньше здесь был null — hotspots §10.6
      // (route-comparison) всегда падали на базовую 40 км/ч.
      planDistanceM: distanceM,
      planDurationSec: durationSec,
      trafficDistanceM: hasTraffic ? distanceM : null,
      trafficDurationSec: hasTraffic ? durationSec : null,
    };
  } catch (err) {
    recordFailure("2gis");
    diagnostics.push("2gis:fetch-error");
    logger.warn("2ГИС error", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

async function routeOsrm(
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number,
  diagnostics: string[]
): Promise<RouteResult | null> {
  if (!checkCircuit("osrm")) { diagnostics.push("osrm:circuit"); return null; }
  try {
    const base = getSettingSync("OSRM_BASE_URL") || env().OSRM_BASE_URL;
    const url = `${base}/route/v1/driving/${startLon},${startLat};${endLon},${endLat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      diagnostics.push(`osrm:http-${res.status}`);
      recordFailure("osrm");
      return null;
    }
    const data = await res.json();
    if (!data.routes || !data.routes.length) {
      recordFailure("osrm");
      return null;
    }
    const r = data.routes[0];
    const coords: [number, number][] = (r.geometry?.coordinates || []).map(
      (c: [number, number]) => [c[1], c[0]]
    );
    // P1-7: OSRM — свободный поток (без пробок) → сегменты без трафика, план = результат
    const segments: RouteSegment[] = coords.map(([lat, lon]) => ({ lat, lon }));
    recordSuccess("osrm");
    return {
      provider: "osrm",
      distanceM: r.distance || 0,
      durationSec: r.duration || 0,
      polyline: coords,
      segments,
      trafficFetched: false,
      planDistanceM: r.distance || 0,
      planDurationSec: r.duration || 0,
      trafficDistanceM: null,
      trafficDurationSec: null,
    };
  } catch (err) {
    recordFailure("osrm");
    diagnostics.push("osrm:fetch-error");
    logger.warn("OSRM error", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

function routeHaversine(
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number
): RouteResult {
  const distanceM = haversine(startLat, startLon, endLat, endLon);
  const durationSec = Math.round((distanceM / 1000) / 40 * 3600);
  const polyline: [number, number][] = [
    [startLat, startLon],
    [endLat, endLon],
  ];
  return {
    provider: "haversine",
    distanceM,
    durationSec,
    polyline,
    segments: [{ lat: startLat, lon: startLon }, { lat: endLat, lon: endLon }],
    trafficFetched: false,
    planDistanceM: distanceM,
    planDurationSec: durationSec,
    trafficDistanceM: null,
    trafficDurationSec: null,
  };
}

export async function routeRequest(
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number,
  departAtMs?: number
): Promise<RouteResult> {
  // v2.33.0: departAtMs (мс epoch) — только 2ГИС-канал использует его как utc
  // («план на момент старта»); OSRM/гаверсинус свободного потока времени не знают.
  // v2.38.2 (ревью F64): кэш §13.4/§14 — grid-snapped (start, end) + ToD-бакет
  // по моменту старта. Ежедневные одинаковые поездки (дом→работа) попадают в
  // тот же ключ внутри суток → живой запрос к 2ГИС/OSRM выполняется один раз,
  // далее 24 ч обслуживается из памяти (RouteResult.cached = true). Гаверсинус-
  // фоллбек не кэшируется (детерминирован и бесплатен — иначе «прилипал» бы на
  // 24 ч при восстановлении провайдера).
  const cacheKey = routeCacheKey(startLat, startLon, endLat, endLon, departAtMs);
  const cached = routeCacheGet(cacheKey);
  if (cached) return cached;
  const diagnostics: string[] = [];
  const r1 = await route2Gis(startLat, startLon, endLat, endLon, departAtMs, diagnostics);
  if (r1) {
    routeCachePut(cacheKey, r1);
    return r1;
  }
  const r2 = await routeOsrm(startLat, startLon, endLat, endLon, diagnostics);
  if (r2) {
    r2.diagnostics = diagnostics;
    routeCachePut(cacheKey, r2);
    return r2;
  }
  return { ...routeHaversine(startLat, startLon, endLat, endLon), diagnostics };
}
