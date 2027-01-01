// src/lib/api-client.ts — fetch wrapper с cookie auth + обработка ошибок.
// Все запросы идут с credentials:"include" для проброса __Host-telem_session cookie.
// 401 → выставляем auth-флаг через callback (page.tsx слушает), 429 → toast, 500 → toast с requestId.

import { toast } from "sonner";
// v2.39.0 (§A3): доклады об исходах запросов в poll-controller — смарт-опрос
// (backoff ×2 при 429/5xx, сброс при успехе). Только слой опроса — рабочая
// логика запросов/стора не меняется.
import { reportPollFailure, reportPollSuccess } from "./poll-controller";

export class ApiError extends Error {
  status: number;
  requestId?: string;
  body?: unknown;
  constructor(message: string, status: number, requestId?: string, body?: unknown) {
    super(message);
    this.status = status;
    this.requestId = requestId;
    this.body = body;
  }
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(cb: () => void) {
  onUnauthorized = cb;
}

interface FetchOpts extends RequestInit {
  // query параметры
  query?: Record<string, string | number | undefined | null>;
  // если true — не бросать ошибку, вернуть response целиком (для не-JSON ответов)
  raw?: boolean;
  // ожидаемый тип ответа
  expect?: "json" | "text" | "blob" | "none";
}

function buildUrl(path: string, query?: FetchOpts["query"]): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

async function parseBody(res: Response, expect: FetchOpts["expect"]): Promise<unknown> {
  if (expect === "none" || res.status === 204) return null;
  const ct = res.headers.get("content-type") || "";
  if (expect === "blob" || ct.includes("application/octet-stream")) {
    return await res.blob();
  }
  if (expect === "text" || !ct.includes("application/json")) {
    return await res.text();
  }
  const txt = await res.text();
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return txt;
  }
}

// v2.11.0 (U-16): человекочитаемый retryAfter для 429 — «через 1 ч» вместо «через 3600 сек.»
export function humanizeRetryAfter(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "несколько секунд";
  if (sec < 60) return `${Math.round(sec)} сек`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
}

// v2.14.2: семафор параллелизма GET-запросов (FIFO, 6 одновременных).
// Вкладка «Аналитика» (период-агрегат: stats+events+track по ≤30 сессиям = до 90 GET)
// и «Поездки» (статы каждой записи группы) выпускают десятки параллельных GET:
// на 512 МБ инстансе это пик памяти (каждый роут грузит все точки сессии) и
// выбивание rate-limit. Семафор не меняет семантику — только темп: очередь ждёт
// своей очереди, слот освобождается в finally (ошибки/таймауты не «утекают»).
const GET_CONCURRENCY = 6;
let getActive = 0;
const getWaiters: Array<() => void> = [];

function acquireGetSlot(): Promise<void> {
  if (getActive < GET_CONCURRENCY) {
    getActive++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    getWaiters.push(() => {
      getActive++;
      resolve();
    });
  });
}

function releaseGetSlot(): void {
  getActive = Math.max(0, getActive - 1);
  const next = getWaiters.shift();
  if (next) next();
}

// v2.38.2 · F87 (кодревью): дедуп/троттлинг тостов fetch-слоя. При outage
// (или 5xx-шторме) каждый из параллельных запросов + 30с-поллинги
// (useSessions/useTrips, retry:1) порождал свой тост — стек одинаковых
// «Сеть недоступа» на каждый цикл опроса. Одинаковое сообщение (ключ Map)
// показывается не чаще раза в TOAST_DEDUPE_MS; ошибка вызывающему коду
// пробрасывается как раньше — меняется только частота тостов.
const TOAST_DEDUPE_MS = 30_000;
const lastToastAt = new Map<string, number>();

function toastErrorThrottled(message: string, opts?: { description?: string }) {
  const now = Date.now();
  const last = lastToastAt.get(message) ?? 0;
  if (now - last < TOAST_DEDUPE_MS) return;
  lastToastAt.set(message, now);
  toast.error(message, opts);
}

async function apiFetch<T = unknown>(
  path: string,
  opts: FetchOpts = {}
): Promise<T> {
  const { query, raw, expect = "json", headers, method, ...rest } = opts;
  const url = buildUrl(path, query);

  // v2.14.2: GET (в т.ч. raw-загрузки) — через семафор; мутации — без ограничений.
  const isGet = (method || "GET").toUpperCase() === "GET";
  if (isGet) await acquireGetSlot();

  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      method,
      headers: {
        Accept: "application/json",
        ...(headers || {}),
      },
      credentials: "include",
    });
  } catch (err) {
    // v2.39.0 (§A3): сетевая недоступность — тоже backoff-событие (status 0)
    reportPollFailure(0);
    toastErrorThrottled("Сеть недоступна", {
      description: err instanceof Error ? err.message : "Не удалось связаться с сервером",
    });
    throw new ApiError("Network error", 0);
  } finally {
    if (isGet) releaseGetSlot();
  }

  const requestId = res.headers.get("x-request-id") || undefined;

  // 401: auth lost — but don't trigger handler for /api/auth/me (expected before login)
  if (res.status === 401) {
    if (!url.includes("/api/auth/me") && onUnauthorized) {
      onUnauthorized();
    }
    const body = (await parseBody(res, expect)) as { error?: string } | null;
    throw new ApiError(body?.error || "Требуется авторизация", 401, requestId, body);
  }

  // 429: rate limit
  if (res.status === 429) {
    const body = (await parseBody(res, expect)) as { error?: string; retryAfter?: number } | null;
    const retryAfter = body?.retryAfter || Number(res.headers.get("retry-after")) || 60;
    // v2.39.0 (§A3): опрос узнаёт о throttling — backoff уважает Retry-After
    reportPollFailure(429, retryAfter * 1000);
    toastErrorThrottled("Слишком много запросов", {
      description: `Повторите через ${humanizeRetryAfter(retryAfter)}.`,
    });
    throw new ApiError(body?.error || "Rate limit exceeded", 429, requestId, body);
  }

  // 5xx
  if (res.status >= 500) {
    // v2.39.0 (§A3): сервер в outage — backoff опроса ×2
    reportPollFailure(res.status);
    const body = (await parseBody(res, expect)) as { error?: string } | null;
    toastErrorThrottled("Ошибка сервера", {
      description: requestId ? `Request ID: ${requestId}` : body?.error || "Внутренняя ошибка",
    });
    throw new ApiError(body?.error || "Internal Server Error", res.status, requestId, body);
  }

  if (raw) return res as unknown as T;

  // 4xx (не 401/429)
  if (res.status >= 400 && res.status < 500) {
    const body = await parseBody(res, expect);
    throw new ApiError(
      (body as { error?: string })?.error || `HTTP ${res.status}`,
      res.status,
      requestId,
      body
    );
  }

  const data = await parseBody(res, expect);
  // v2.39.0 (§A3): успех сбрасывает backoff опроса к базовым 60 с
  reportPollSuccess();
  return data as T;
}

// v2.38.1 (ревью F17): guard против регресса — FormData в JSON-обёртках (post/
// patch/put) сериализуется в "{}" (у FormData нет enumerable-свойств), а сервер
// ждёт multipart → фича молча ломается на 100%. multipart-тело обязано идти через
// api.upload (Content-Type с boundary выставляет браузер). Ошибка — на этапе
// вызова, а не тихим "{}" на сервере.
function assertNotFormData(body: unknown, method: string): void {
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    throw new Error(
      `api.${method}: FormData нельзя отправлять через JSON-обёртку — тело превратится в "{}". Используйте api.upload(path, formData).`
    );
  }
}

// Удобные обёртки
export const api = {
  get: <T = unknown>(path: string, query?: FetchOpts["query"], opts?: FetchOpts) =>
    apiFetch<T>(path, { method: "GET", query, ...opts }),

  post: <T = unknown>(path: string, body?: unknown, opts?: FetchOpts) => {
    assertNotFormData(body, "post");
    return apiFetch<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(opts?.headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...opts,
    });
  },

  patch: <T = unknown>(path: string, body?: unknown, opts?: FetchOpts) => {
    assertNotFormData(body, "patch");
    return apiFetch<T>(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(opts?.headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...opts,
    });
  },

  put: <T = unknown>(path: string, body?: unknown, opts?: FetchOpts) => {
    assertNotFormData(body, "put");
    return apiFetch<T>(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(opts?.headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...opts,
    });
  },

  delete: <T = unknown>(path: string, opts?: FetchOpts) =>
    apiFetch<T>(path, { method: "DELETE", ...opts }),

  upload: <T = unknown>(path: string, formData: FormData, opts?: FetchOpts) =>
    // НЕ ставим Content-Type — браузер выставит multipart с boundary сам
    apiFetch<T>(path, {
      method: "POST",
      body: formData,
      ...opts,
    }),
};

// ===== Типы ответов API =====
export interface SessionListItem {
  id: string;
  deviceId: string;
  deviceName?: string | null;
  startTime: string;
  endTime?: string | null;
  pointCount: number;
  // v2.12.0 (D-1): фактическое число строк GpsPoint (денормализованный pointCount
  // расходится с реальностью после чисток — например 4015 vs 3897).
  pointCountActual?: number | null;
  // v2.12.0 (Q3): координаты последней точки записи — адресная идентификация
  // поездки по названию конечной точки (reverse geocode).
  endLat?: number | null;
  endLon?: number | null;
  payloadBytes: number;
  status: string;
  routeId?: string | null;
  route?: { id: string; name: string } | null;
}

export interface GpsPoint {
  lat: number;
  lon: number;
  speed?: number | null;
  altitude?: number | null;
  accuracy?: number | null;
  bearing?: number | null;
  timestamp: number;
}

export interface SessionDetail extends SessionListItem {
  points: GpsPoint[];
  traffic: { status?: string; trafficFetched?: boolean; [k: string]: unknown };
  route?: { id: string; name: string; description?: string | null } | null;
  notes?: string | null;
  tags?: string | null;
}

// ——— v2.26.0 (ТЗ «Поездка не рвётся», §10): ПОЕЗДКИ ———
// Поездка = каноническая сущность сервера (граница = интервал/стоянка < 900 c);
// записи (Session) — транспортные фрагменты состава. Карточки «Поездок»
// рендерятся из /api/trips + /api/trips/batch (зеркально записям).

export interface TripListItem {
  statsComputedAt?: string | null;
  id: string;
  deviceId: string;
  status: "recording" | "completed" | string;
  startTime: string; // ISO — мс первого движения
  endTime: string | null;
  spanStart: string; // ISO — первый фикс среза поездки
  spanEnd: string | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  sessionCount: number;
  sessionIds: string[];
  interFragmentGapSec: number | null;
  // кэш-агрегаты карточки (null = ещё не посчитано — доберёт /api/trips/batch)
  distanceM: number | null;
  activeDurationSec: number | null;
  durationSec: number | null;
  pointCountActual: number | null;
  maxSpeedMs: number | null;
  ecoScore: number | null;
  planComparable: boolean | null;
  planDeviationSec: number | null;
}

export interface TripFragment {
  id: string;
  deviceName: string | null;
  startTime: string;
  endTime: string | null;
  pointCount: number;
  status: string;
}

export interface TripStats {
  drivingAssessment?: import("./driving-assessment").DrivingAssessment;
  tripId: string;
  pointCount: number;
  distance: number;
  rawDistanceM: number;
  duration: number;
  activeDurationSec: number;
  interFragmentGapSec: number;
  movingTime: number;
  idleTime: number;
  gapTime: number;
  internalStopTimeSec: number;
  avgSpeed: number | null;
  maxSpeed: number;
  ecoScore: number | null;
  speedProfile?: Array<{ t: number; v: number | null; st: 0 | 1 | 2; alt?: number | null; lat?: number; lng?: number }>;
  startTime: string;
  endTime: string | null;
  spanStart: string;
  spanEnd: string | null;
  methodology?: Record<string, unknown> & {
    ecoScore?: { value?: number | null; rating?: string } | null;
    activeTrip?: {
      hasActiveTrip?: boolean;
      activeDuration?: number;
      legCount?: number;
      longestInternalStopSec?: number;
      internalStopTime?: number;
    } | null;
    harshBrakingCount?: number;
    harshAccelCount?: number;
  };
  route?: {
    provider?: string | null;
    planDistanceM?: number | null;
    planDurationSec?: number | null;
    trafficDurationSec?: number | null;
    timeLostToTrafficSec?: number | null;
    durationDeviationPct?: number | null;
    distanceDeviationPct?: number | null;
    planComparable?: boolean | null;
    planCoverage?: number | null;
  };
  routingLegCount?: number | null;
  fragments?: TripFragment[];
  sessionIds?: string[];
  tripStatus?: string;
}

export interface RouteItem {
  id: string;
  name: string;
  description?: string | null;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  createdAt: string;
  updatedAt: string;
  _count?: { sessions: number };
}

export interface AuditLogItem {
  id: string;
  action: string;
  targetId: string;
  targetType: string;
  actorType: string;
  actorId?: string | null;
  metadata?: string | null;
  sessionId?: string | null;
  createdAt: string;
}

export interface BackupItem {
  id: string;
  status: string;
  type: string;
  filePath?: string | null;
  fileSize?: number | null;
  checksum?: string | null;
  createdAt: string;
  completedAt?: string | null;
  error?: string | null;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  db: "ok" | "degraded";
  dbError?: string;
  worker: "ok" | "degraded";
  circuits?: Record<string, { state: string; failures: number }>;
  rateLimiter?: { buckets: number; backend?: string };
  version: string;
  uptime: number;
  targetLoadRpm?: number;
  rateLimitMaxIngest?: number;
  // v2.41.0 (P1, m-21): авторитетный дневной бюджет D1 из метра шлюза
  d1Quota?: {
    readExhaustedAt?: string | null;
    writeExhaustedAt?: string | null;
    rowsReadToday?: number;
    rowsWrittenToday?: number;
    readLimit?: number;
    readPct?: number;
    meter?: "gateway-kv" | null;
    meterDay?: string;
    meterExhaustedAt?: string | null;
  };
}

export interface ExportSyncResponse {
  url: string;
  filename: string;
  format: string;
  size: number;
}

export interface ExportAsyncResponse {
  jobId: string;
  status: string;
  async?: boolean;
}

export interface ExportPollResponse {
  status: string;
  jobId?: string;
  url?: string;
  fileSize?: number | null;
  expiresAt?: string | null;
  format?: string;
}

export interface PlanResponse {
  route?: {
    provider?: string;
    distanceM?: number;
    durationSec?: number;
    polyline?: Array<[number, number]>;
    segments?: Array<{ lat: number; lon: number }>;
    cached?: boolean;
    trafficFetched?: boolean;
    trafficUtc?: string;
    // Aliases for backwards-compat (старые версии API могли использовать distance/duration/geometry)
    distance?: number;
    duration?: number;
    geometry?: Array<[number, number]>;
    [k: string]: unknown;
  } | null;
  trafficJobId?: string | null;
  cached?: boolean;
}

// ===== v2.10.0: Типы ответов для v4 analytics (R1 Live API) =====

export interface TrackPoint {
  i: number;
  t: number; // сек от старта
  lat: number;
  lng: number;
  v: number | null; // м/с
  // v2.41.0 (P0-C): рендер-режим батча отдаёт компактные точки без этих полей
  // (клиент их не читает — высотный профиль из speedProfile статов)
  alt?: number | null;
  brg?: number | null;
  acc?: number | null;
  st: 0 | 1; // 0=idle, 1=moving
}

export interface TrackSegment {
  color: string;
  bucket: string;
  points: Array<{ lat: number; lng: number }>;
  startIndex: number;
  endIndex: number;
}

export interface TrackGap {
  fromIdx: number;
  toIdx: number;
  durationSec: number;
}

export interface TrackHarshPoint {
  lat: number;
  lng: number;
  type: "braking" | "acceleration";
  dv: number;
  idx: number;
  t: number;
}

export interface TrackMarkers {
  start: { lat: number; lng: number; t: number };
  finish: { lat: number; lng: number; t: number };
}

export interface TrackResponse {
  sessionId: string;
  deviceId: string;
  startTime: string | number;
  endTime: string | number | null;
  pointCount: number;
  bounds: [[number, number], [number, number]] | null;
  points: TrackPoint[];
  segments: TrackSegment[];
  gaps: TrackGap[];
  harshPoints: TrackHarshPoint[];
  markers: TrackMarkers | null;
  defaultLayer: string;
  availableLayers: string[];
  legend: Array<{ color: string; label: string }>;
}

export interface Maneuver {
  lat: number;
  lng: number;
  t: number;
  longA: number; // м/с²
  latA: number; // м/с²
  speed: number; // км/ч
  bearing: number;
}

export interface EventsHarshEvent {
  lat: number;
  lng: number;
  type: "braking" | "acceleration";
  longA: number;
  t: number;
  speed: number;
}

export interface HscEvent {
  lat: number;
  lng: number;
  t: number;
  turnDeg: number;
  speed: number;
}

export interface GgPoint {
  x: number; // longA / g
  y: number; // latA / g
}

export interface EventsSummary {
  accelerationRMS: number; // м/с²
  jerkRMS: number; // м/с³
  harshBraking: number;
  harshAcceleration: number;
  maneuvers: number;
  hscCount: number;
}

export interface EventsResponse {
  sessionId: string;
  deviceId: string;
  maneuvers: Maneuver[];
  gg: {
    points: GgPoint[];
    rings: number[]; // [0.2, 0.4, 0.6]
  };
  harshEvents: EventsHarshEvent[];
  hscEvents: HscEvent[];
  summary: EventsSummary;
}

// Скоростной профиль точки из /api/sessions/[id]/stats (v2.9.3+)
export interface SpeedProfilePoint {
  t: number; // сек от старта
  v: number | null; // км/ч (null = нет GPS-скорости)
  st: 0 | 1 | 2; // 0=idle, 1=moving, 2=gap
  alt?: number | null;
  lat?: number;
  lng?: number;
}
