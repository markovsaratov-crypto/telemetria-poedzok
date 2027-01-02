// src/lib/worker-runtime.ts — In-process Worker (runs inside Next.js via instrumentation.ts).
import { routeOverlap } from "./route-overlap";
import pLimit from "p-limit";
import { libsql, toCamel, isD1QuotaError } from "./db"; // v2.16.0: toCamel — единая реализация (была локальная копия); v2.40.5: isD1QuotaError — квотный breaker M-6
import { env } from "./env";
import { logger } from "./logger";
import { inc, set } from "./metrics";
import { routeRequest, type RouteResult, type RouteSegment } from "./routing/chain";
import { haversineM } from "./geo"; // v2.25.0 (П.5): Σ прямых участков мульти-leg плана
import { finalizeSession } from "./session-finalize"; // v2.14.0 (Ф3): «жнец» зависших recording-сессий
import { computeMovingTime, computeActiveTrip, type MethodologyPoint } from "./active-trip"; // v2.16.0 (B-10): каноническое активное окно §4.11; v2.38.2 (F60): + тип точки для гигиены routing-legs
import { getCorpusEcoBaselines } from "./eco-corpus"; // v2.17.1: фоновый прогрев corpus-калибровки
import { closeStaleTrips, tripsEnabled } from "./trip-grouping"; // v2.26.0 (ТЗ §7-п.4): «жнец» поездок
// v2.38.1 (ревью F7): §10.0 routeHash/topologyHash — прод-порт из мини-сервиса
// (раньше считал ТОЛЬКО недеплояемый mini-services/worker — 8 из 62 метрик §10
// были мертвы для новых сессий). Считается в completeJob-пути и пишется в Session.
import { computeRouteHash, type RouteHashCoord, type RouteHashResult } from "./route-hash";
// v2.38.2 (ревью F60): гигиена точек БД перед routing-legs — порог точности
// и парсер времени из КАНОНИЧЕСКОГО конвейера (read-only import; файлы чужих
// зон kpi.ts/parse-timestamp.ts не редактировались).
import { getSetting } from "./settings";
import { MAX_TRUSTED_ACCURACY_M, normalizeSessionSpeeds } from "./kpi";
import { parseTimestamp } from "./parse-timestamp";

// P0-фикс v2.9.10 (Render build failure — финальная версия без костылей):
//
// КОРНЕВАЯ ПРИЧИНА цепочки ошибок билда на Render:
//  1) (v2.9.8, стабильно) env().EXPORT_STORAGE_DIR протекал в path.join →
//     Turbopack warning "Dynamic filesystem access causes tracing of the
//     whole project" → build failed.
//  2) (v2.9.9 PR #19, изначально мержённый но упал на билде)
//  3) (первая попытка v2.9.10, commit 58ac9ad) — добавил top-level
//     `import fs from "fs"` / `import path from "path"` в этот файл →
//     Edge Runtime (middleware.ts) бандлит instrumentation.ts + его
//     динамический import этого файла → Edge не поддерживает Node.js
//     fs/path → "A Node.js module is loaded which is not supported in
//     the Edge Runtime" → build failed (line 4).
//  4) (вторая попытка v2.9.10, commit e914d0c) — заменил top-level
//     импорты на динамические `await import("fs")` / `await import("path")`
//     ВНУТРИ pollExportJobs — но Turbopack-у всё равно видно ссылки на
//     `path`/`fs` и он пытается их бандлить для Edge → та же ошибка
//     на line 250 (const path = await import("path")).
//
// ПРАВИЛЬНЫЙ ФИКС без костылей:
// Убрать fs/path операции ИЗ ЭТОГО ФАЙЛА ВООБЩЕ. Запись файла экспорта
// в pollExportJobs была бесполезна — download-роут
// /api/exports/[jobId]/download (см. src/app/api/exports/[jobId]/download/
// route.ts:28-29) регенерирует контент на лету через generateExport() из
// сессии в БД, а НЕ читает файл с диска. Сохраняем только метаданные в БД
// (fileSize, expiresAt, фиктивный fileUrl для совместимости со схемой).
// export.ts не использует fs/path — чистая функция, edge-совместимая.
// const EXPORT_STORAGE_DIR больше не нужен.
//
// backup.ts остаётся с fs-операциями — он НЕ загружается через
// instrumentation.ts (только через /api/admin/backup* API-роуты, у которых
// runtime=nodejs по умолчанию в Next.js 16) → Edge-bundle его не видит.
// В backup.ts path/fs импортированы статически на top-level (как в
// оригинале) — это безопасно.

const GLOBAL_KEY = "__telemetriaWorkerRuntime";
const g = globalThis as unknown as { [GLOBAL_KEY]?: WorkerRuntime };

interface WorkerRuntime {
  startedAt: number;
  inFlight: Set<string>;
  shuttingDown: boolean;
  pollTimer: ReturnType<typeof setTimeout> | null;
  pollIntervalMs: number;
  workerId: string;
  stop: () => void;
}

interface JobWithPoints {
  id: string;
  sessionId: string | null;
  // v2.26.0 (ТЗ §6/§9): задание ПОЕЗДКИ — ровно один из sessionId/tripId.
  tripId: string | null;
  attempts: number;
  session: {
    id: string;
    deviceId: string;
    gpsPoints: Array<{ lat: number; lon: number }>;
    // v2.25.0 (П.5): координаты границ каждой поездки (leg) записи — для
    // мульти-leg маршрутизации (запись «утром доехал → 8,5 ч парковка →
    // вечером уехал» больше не получает единый маршрут «дом→ почти дом» 1,7 км).
    // v2.33.0: startMs (мс epoch) — время начала leg/поездки: 2ГИС-канал
    // использует его как utc («план на момент старта», см. routing/chain.ts).
    legEnds?: Array<{ startLat: number; startLon: number; endLat: number; endLon: number; startMs?: number }>;
    // v2.33.0: время старта сессии/поездки (спан-фоллбек, если leg-границ нет).
    departAtMs?: number;
    // v2.38.1 (ревью F7): границы АКТИВНОЙ части (§4.11) — вход для §10.0
    // routeHash/topologyHash (computeRouteHash из route-hash.ts). null = нет
    // активной поездки → хэши не считаются (parity с мини-сервисом).
    activeStart?: RouteHashCoord | null;
    activeEnd?: RouteHashCoord | null;
  };
}

// v2.38.2 (ревью F60): гигиена точки из БД перед routing-legs — КАНОНИЧЕСКИЙ
// конвейер инжеста/статов отбрасывает точки с accuracy > MAX_TRUSTED_ACCURACY_M
// (kpi.ts: тот же порог, что isUsableSpeedPoint и sensorlogger-инжест
// MAX_POINT_ACCURACY_M = 100 м), нормализует bearing в [0,360) и время через
// единый parse-timestamp. Воркер же гнал в computeMovingTime/computeActiveTrip
// accuracy:null/bearing:null: driftThreshold §4.6 = 0 (дрейф-защита парковки
// выключена), при speed=null парковочный дрейф проходил как dispSpeed →
// ложно «moving» — legs план-факта расходились с каноническим конвейером.
// null = точка отброшена (координата/время недостоверны).
function hygieneWorkerPoint(p: Record<string, unknown>): MethodologyPoint | null {
  const accNum = p.accuracy == null ? null : Number(p.accuracy);
  const accuracy = accNum != null && Number.isFinite(accNum) && accNum >= 0 ? accNum : null;
  // Тот же порог, что канонический инжест: координата/скорость недостоверны
  if (accuracy != null && accuracy > MAX_TRUSTED_ACCURACY_M) return null;
  const ts = parseTimestamp(String(p.timestamp)); // BigInt-мс → мс; legacy-сек → ×1000; мусор → null
  if (ts == null) return null;
  const speedNum = p.speed == null ? null : Number(p.speed);
  const bearingNum = p.bearing == null ? null : Number(p.bearing);
  return {
    lat: Number(p.lat),
    lon: Number(p.lon),
    speed: speedNum != null && Number.isFinite(speedNum) && speedNum >= 0 ? speedNum : null,
    altitude: null, // не в SELECT: legs/маршрутизация высоту не используют
    accuracy,
    // [0,360): нормализация (neg/≥360), как extractPoint инжеста
    bearing: bearingNum != null && Number.isFinite(bearingNum) ? ((bearingNum % 360) + 360) % 360 : null,
    timestamp: ts,
  };
}

// v2.38.2 (ревью F61): TTL реклейма привязан к конфигурации опроса —
// max(5 × WORKER_POLL_INTERVAL_MS, 120 с). Прежние 60 с МЕНЬШЕ worst-case
// цикла (batch 10 × p-limit(5) × 45 с мульти-leg ≈ 90 с): при ≥2 поллерах
// (мини-сервис на той же БД) реклейм крал LIVE-джоб медленного воркера →
// двойная маршрутизация. Живого владельца из чужого процесса не видно
// (heartbeat-поля в схеме нет) — прокси «владелец мёртв» = lockedAt стух
// СВЕРХ worst-case цикла (задокументированная семантика); СВОИ live-джобы
// исключаются явно через rt.inFlight (поле ожило: было заявлено, но не
// использовалось) — страховка на случай перекрывающихся циклов опроса.
const STUCK_RECLAIM_TTL_MS = 120_000;
// v2.38.2 (ревью F62): poison-pill для джобов, роняющих воркер и никогда не
// завершающихся: «attempts ≥ 9» мёртв (реклейм счётчик больше не растит),
// вместо него возраст строки: running + стухший lock + createdAt старше часа
// → dead. Щедро к TTL (≈30 циклов реклейма) и убивает исторических «вечных
// running»-зомби из R5-эры.
const STUCK_JOB_MAX_AGE_MS = 60 * 60_000;

async function pollJobs(rt: WorkerRuntime, batchSize: number): Promise<JobWithPoints[]> {
  const workerId = rt.workerId;
  const now = new Date().toISOString();
  // v2.38.2 (F61): max(5×poll, 120 c) — не ниже worst-case цикла (~90 с)
  const stuckTtlMs = Math.max(5 * env().WORKER_POLL_INTERVAL_MS, STUCK_RECLAIM_TTL_MS);
  const stuckCutoff = new Date(Date.now() - stuckTtlMs).toISOString();
  const stuckDeadCutoff = new Date(Date.now() - STUCK_JOB_MAX_AGE_MS).toISOString();

  // v2.16.0 (R5): Reclaim зависших running-джобов — раньше джоб, убивший
  // процесс (OOM между claim и complete), ретраился КАЖДЫЕ 60 СЕК навечно —
  // вечный цикл внешних вызовов.
  // v2.38.2 (ревью F62): attempts реклеймом БОЛЬШЕ не инкрементируется —
  // единственный писатель счётчика completeJob, бюджет «dead после 3»
  // считают РЕАЛЬНЫЕ фейлы (прежде reclaim +1 и complete +1: джоб после
  // 2 реклеймов умирал на ПЕРВОМ фейле). Семантика сошлась с протоколом
  // /api/worker/complete мини-сервиса (тоже инкремент при завершении).
  // Идемпотентность сохранена: реклеймнутый джоб → pending, повторный
  // реклейм невозможен (WHERE требует running + стухший lock).
  try {
    const inFlightIds = [...rt.inFlight];
    const notInFlightSql = inFlightIds.length > 0 ? ` AND id NOT IN (${inFlightIds.map(() => "?").join(", ")})` : "";
    const res = await libsql.execute({
      sql: `UPDATE TrafficJob
            SET status = CASE WHEN createdAt < ? THEN 'dead' ELSE 'pending' END,
                lockedBy = NULL, lockedAt = NULL, updatedAt = ?
            WHERE status = 'running' AND lockedAt < ?${notInFlightSql}`,
      args: [stuckDeadCutoff, now, stuckCutoff, ...inFlightIds],
    });
    const reclaimed = Number(res.rowsAffected ?? 0);
    if (reclaimed > 0) {
      inc("traffic_job_reclaimed_total", "Traffic jobs reclaimed from stuck running (owner stale beyond worst-case cycle)", reclaimed);
      logger.warn("reclaimed stuck traffic jobs", { workerId, count: reclaimed, ttlMs: stuckTtlMs });
    }
  } catch {}

  // Atomic claim
  // v2.26.0: RETURNING включает tripId — задание может быть поездковым (ТЗ §6:
  // ровно один из sessionId/tripId заполнен).
  const claimResult = await libsql.execute({
    sql: `UPDATE TrafficJob SET status = 'running', lockedBy = ?, lockedAt = ?, updatedAt = ?
          WHERE id IN (SELECT id FROM TrafficJob WHERE status = 'pending' AND scheduledFor <= ? ORDER BY priority DESC, scheduledFor ASC LIMIT ?)
          RETURNING id, sessionId, tripId, attempts`,
    args: [workerId, now, now, now, batchSize],
  });

  if (claimResult.rows.length === 0) return [];

  const claimed = claimResult.rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id),
      sessionId: row.sessionId == null ? null : String(row.sessionId),
      tripId: row.tripId == null ? null : String(row.tripId),
      attempts: Number(row.attempts || 0),
    };
  });

  // ——— v2.26.0: ПОЕЗДКОВЫЕ задания (tripId != NULL) — ТЗ §9 ———
  // Поток точек поездки = конкатенация точек её записей (ORDER BY timestamp).
  // Routing legs = активные отрезки, разделённые паузами/остановками
  // > ACTIVE_TRIP_MIN_LEG_SEC (§9 ТЗ); микро-участки < порога отбрасываются;
  // свыше TRIP_MAX_ROUTING_LEGS — сливаются СОСЕДНИЕ КРАТЧАЙШИЕ (не «5 крупнейших»,
  // как у записей v2.25 — у поездки важно не потерять средние участки).
  const tripJobs = claimed.filter((c) => c.tripId != null);
  const sessionJobs = claimed.filter((c) => c.tripId == null && c.sessionId != null);
  const deadJobs = claimed.filter((c) => c.tripId == null && c.sessionId == null);
  const jobs: JobWithPoints[] = [];

  for (const c of deadJobs) {
    await libsql.execute({ sql: `UPDATE TrafficJob SET status = 'dead', error = 'neither sessionId nor tripId set', updatedAt = ? WHERE id = ?`, args: [now, c.id] });
  }

  if (tripJobs.length > 0 && tripsEnabled()) {
    const tripIds = tripJobs.map((c) => c.tripId as string);
    const tph = tripIds.map(() => "?").join(", ");
    const tripsRes = await libsql.execute({
      sql: `SELECT id, deviceId, sessionIds, startTime FROM Trip WHERE id IN (${tph})`,
      args: tripIds,
    });
    const tripById = new Map<string, { deviceId: string; sessionIds: string[]; startTimeMs: number | null }>();
    for (const r of tripsRes.rows as Record<string, unknown>[]) {
      let ids: string[] = [];
      try {
        const parsed = JSON.parse(String(r.sessionIds ?? "[]"));
        if (Array.isArray(parsed)) ids = parsed.map(String);
      } catch { /* битый JSON → пустой состав → dead */ }
      // v2.33.0: время первого движения — «момент старта» для utc-плана 2ГИС
      const startMs = r.startTime != null ? Date.parse(String(r.startTime)) : NaN;
      tripById.set(String(r.id), { deviceId: String(r.deviceId), sessionIds: ids, startTimeMs: Number.isFinite(startMs) ? startMs : null });
    }
    // Точки всех записей всех поездок одним набором чанков
    const allSessionIds = [...new Set(tripJobs.flatMap((c) => tripById.get(c.tripId as string)?.sessionIds ?? []))];
    const tripPoints = new Map<string, MethodologyPoint[]>();
    for (let i = 0; i < allSessionIds.length; i += 8) {
      const chunk = allSessionIds.slice(i, i + 8);
      const ph = chunk.map(() => "?").join(", ");
      const ptsRes = await libsql.execute({
        // v2.38.2 (ревью F60): + accuracy/bearing — гигиена точек (см. hygieneWorkerPoint)
        sql: `SELECT sessionId, lat, lon, speed, timestamp, accuracy, bearing FROM GpsPoint WHERE sessionId IN (${ph}) ORDER BY timestamp ASC`,
        args: chunk,
      });
      for (const p of ptsRes.rows as Record<string, unknown>[]) {
        const hp = hygieneWorkerPoint(p);
        if (hp == null) continue;
        const sid = String(p.sessionId);
        if (!tripPoints.has(sid)) tripPoints.set(sid, []);
        tripPoints.get(sid)!.push(hp);
      }
    }
    for (const c of tripJobs) {
      const trip = tripById.get(c.tripId as string);
      if (!trip || trip.sessionIds.length === 0) {
        await libsql.execute({ sql: `UPDATE TrafficJob SET status = 'dead', error = 'trip not found or empty', updatedAt = ? WHERE id = ?`, args: [now, c.id] });
        continue;
      }
      // Конкатенированный поток поездки (asc по timestamp, склейка записей)
      const pts = trip.sessionIds
        .flatMap((sid) => normalizeSessionSpeeds(tripPoints.get(sid) ?? []))
        .sort((a, b) => a.timestamp - b.timestamp);
      if (pts.length < 2) {
        await libsql.execute({ sql: `UPDATE TrafficJob SET status = 'dead', error = 'trip has <2 points', updatedAt = ? WHERE id = ?`, args: [now, c.id] });
        continue;
      }
      // Routing legs (§9 ТЗ): сплит по остановкам > ACTIVE_TRIP_MIN_LEG_SEC
      const motion = computeMovingTime(pts);
      const active = computeActiveTrip(pts, motion, {
        splitSec: Math.max(60, env().ACTIVE_TRIP_MIN_LEG_SEC),
        minLegSec: Math.max(5, env().ACTIVE_TRIP_MIN_LEG_SEC),
      });
      let legs = active.hasActiveTrip && active.legs.length > 0 ? active.legs : [];
      // Слияние СОСЕДНИХ кратчайших до ≤ TRIP_MAX_ROUTING_LEGS (§9 ТЗ)
      const maxLegs = env().TRIP_MAX_ROUTING_LEGS;
      while (legs.length > maxLegs) {
        let bestIdx = 0;
        let bestCost = Infinity;
        for (let i = 0; i + 1 < legs.length; i++) {
          const cost = legs[i].durationSec + legs[i + 1].durationSec;
          if (cost < bestCost) { bestCost = cost; bestIdx = i; }
        }
        const a = legs[bestIdx];
        const b = legs[bestIdx + 1];
        legs = [
          ...legs.slice(0, bestIdx),
          { ...a, endTime: b.endTime, durationSec: (b.endTime - a.startTime) / 1000, endCoord: b.endCoord },
          ...legs.slice(bestIdx + 2),
        ];
      }
      const legEnds = legs.map((l) => ({
        startLat: l.startCoord.lat, startLon: l.startCoord.lon,
        endLat: l.endCoord.lat, endLon: l.endCoord.lon,
        startMs: l.startTime, // v2.33.0: utc 2ГИС = начало каждого leg
      }));
      const gpsPoints = (active.hasActiveTrip
        ? pts.filter((p) => p.timestamp >= active.activeStartTime && p.timestamp <= active.activeEndTime)
        : pts
      ).map((p) => ({ lat: p.lat, lon: p.lon }));
      jobs.push({
        id: c.id, sessionId: null, tripId: c.tripId, attempts: c.attempts,
        // v2.38.1 (F7): границы активной части поездки (для §10.0 routeHash;
        // поездковые джобы хэш не персистят — нет Session-строки, поле заделом)
        session: {
          id: `trip:${c.tripId}`, deviceId: trip.deviceId, gpsPoints, departAtMs: trip.startTimeMs ?? undefined,
          activeStart: active.hasActiveTrip ? { lat: active.activeStartCoord.lat, lon: active.activeStartCoord.lon } : null,
          activeEnd: active.hasActiveTrip ? { lat: active.activeEndCoord.lat, lon: active.activeEndCoord.lon } : null,
          ...(legEnds.length > 0 ? { legEnds } : {}),
        },
      });
    }
  } else if (tripJobs.length > 0) {
    // Поездки выключены (expand-фаза) — поездковые джобы не берём вовсе
    for (const c of tripJobs) {
      await libsql.execute({ sql: `UPDATE TrafficJob SET status = 'pending', lockedBy = NULL, lockedAt = NULL, scheduledFor = ?, updatedAt = ? WHERE id = ?`, args: [new Date(Date.now() + 60_000).toISOString(), now, c.id] });
    }
  }

  // ——— Сессионные задания (как в v2.25, без изменений поведения) ———
  const sessionIds = sessionJobs.map((c) => c.sessionId as string);
  if (sessionIds.length === 0) return jobs;
  const placeholders = sessionIds.map(() => "?").join(",");

  const sessionsRes = await libsql.execute({
    sql: `SELECT id, deviceId, startTime FROM Session WHERE id IN (${placeholders})`,
    args: sessionIds, // v2.19.0: string[] — валидные InValue (было `as any`)
  });
  const sessionMap = new Map<string, string>();
  const sessionDepartMs = new Map<string, number>(); // v2.33.0: utc-план «на момент старта»
  for (const r of sessionsRes.rows) {
    const row = r as Record<string, unknown>;
    sessionMap.set(String(row.id), String(row.deviceId));
    const ms = row.startTime != null ? Date.parse(String(row.startTime)) : NaN;
    if (Number.isFinite(ms)) sessionDepartMs.set(String(row.id), ms);
  }
  const ptsRes = await libsql.execute({
    // v2.38.2 (ревью F60): + accuracy/bearing — гигиена точек (см. hygieneWorkerPoint)
    sql: `SELECT sessionId, lat, lon, speed, timestamp, accuracy, bearing FROM GpsPoint WHERE sessionId IN (${placeholders}) ORDER BY sessionId, timestamp ASC`,
    args: sessionIds, // v2.19.0: string[] — валидные InValue (было `as any`)
  });
  const pointsMap = new Map<string, MethodologyPoint[]>();
  for (const r of ptsRes.rows) {
    const p = r as Record<string, unknown>;
    const hp = hygieneWorkerPoint(p);
    if (hp == null) continue;
    const sid = String(p.sessionId);
    if (!pointsMap.has(sid)) pointsMap.set(sid, []);
    pointsMap.get(sid)!.push(hp);
  }

  const jobs2: JobWithPoints[] = [];
  for (const c of sessionJobs) {
    const deviceId = sessionMap.get(c.sessionId as string);
    if (!deviceId) {
      await libsql.execute({ sql: `UPDATE TrafficJob SET status = 'dead', error = 'session not found', updatedAt = ? WHERE id = ?`, args: [now, c.id] });
      continue;
    }
    const allPoints = normalizeSessionSpeeds(pointsMap.get(c.sessionId as string) ?? []);
    // v2.16.0 (B-10): активное окно — КАНОНИЧЕСКИЙ §4.11 (state machine из
    // active-trip.ts), как во всех метриках/UI. Раньше здесь была третья
    // расходящаяся реализация «first speed>0 … last speed>0» — маршрутная
    // геометрия снапшотилась другим окном, чем дистанция/длительность.
    const motion = computeMovingTime(allPoints);
    const active = computeActiveTrip(allPoints, motion);
    const gpsPoints = active.hasActiveTrip
      ? allPoints
          .filter((p) => p.timestamp >= active.activeStartTime && p.timestamp <= active.activeEndTime)
          .map((p) => ({ lat: p.lat, lon: p.lon }))
      : allPoints.map((p) => ({ lat: p.lat, lon: p.lon }));
    // v2.25.0 (П.5): границы каждой поездки — мульти-leg маршрутизация в processOneJob.
    // legs всегда непусты при hasActiveTrip (computeActiveTrip гарантирует);
    // для legacy-ответов без legs — fallback на span-границы.
    const legEnds = active.hasActiveTrip
      ? (active.legs.length > 0
          ? active.legs.map((l) => ({
              startLat: l.startCoord.lat,
              startLon: l.startCoord.lon,
              endLat: l.endCoord.lat,
              endLon: l.endCoord.lon,
              startMs: l.startTime, // v2.33.0: utc 2ГИС = начало каждого leg
            }))
          : [{
              startLat: active.activeStartCoord.lat,
              startLon: active.activeStartCoord.lon,
              endLat: active.activeEndCoord.lat,
              endLon: active.activeEndCoord.lon,
              startMs: active.activeStartTime,
            }])
      : undefined;

    jobs2.push({
      id: c.id, sessionId: c.sessionId, tripId: null, attempts: c.attempts,
      session: {
        id: c.sessionId as string, deviceId, gpsPoints,
        departAtMs: sessionDepartMs.get(c.sessionId as string),
        // v2.38.1 (F7): границы активной части записи — вход computeRouteHash
        // в processOneJob (персистится в Session.routeHash/topologyHash)
        activeStart: active.hasActiveTrip ? { lat: active.activeStartCoord.lat, lon: active.activeStartCoord.lon } : null,
        activeEnd: active.hasActiveTrip ? { lat: active.activeEndCoord.lat, lon: active.activeEndCoord.lon } : null,
        ...(legEnds ? { legEnds } : {}),
      },
    });
  }
  return [...jobs, ...jobs2];
}

// v2.19.0: result — честный RouteResult из routing/chain (было `any`).
// v2.38.1 (ревью F7): routeHashInfo — посчитанные в processOneJob §10.0-хэши;
// при status="completed" персистятся в Session.routeHash/topologyHash ровно
// там же, где их писал внешний протокол /api/worker/complete для мини-сервиса
// (см. src/app/api/worker/complete/route.ts → «v2.9: персист routeHash…»).
async function completeJob(
  jobId: string,
  status: "completed" | "failed",
  result: RouteResult | null,
  errorMsg: string | null,
  attempts: number,
  requestId: string,
  routeHashInfo?: RouteHashResult | null,
) {
  const now = new Date().toISOString();
  // v2.38.2 (ревью F62): attempts инкрементируется ТОЛЬКО здесь (complete) —
  // реклейм счётчик не трогает, «dead после 3» = 3 РЕАЛЬНЫХ фейла (раньше
  // reclaim +1 и complete +1: 2 реклейма + первый фейл = сразу dead).
  const newAttempts = attempts + 1;
  let finalStatus: string = status;
  let scheduledFor: string | null = null;

  if (status === "failed") {
    inc("traffic_job_failed_total", "Traffic jobs failed", 1);
    if (newAttempts < 3) {
      const backoffMs = Math.pow(2, newAttempts) * 1000;
      finalStatus = "pending";
      scheduledFor = new Date(Date.now() + backoffMs).toISOString();
    } else {
      finalStatus = "dead";
    }
  } else {
    inc("traffic_job_completed_total", "Traffic jobs completed", 1);
  }

  if (scheduledFor) {
    await libsql.execute({
      sql: `UPDATE TrafficJob SET status = ?, attempts = ?, error = ?, result = ?, scheduledFor = ?, lockedBy = NULL, lockedAt = NULL, updatedAt = ? WHERE id = ?`,
      args: [finalStatus, newAttempts, errorMsg, result ? JSON.stringify(result) : null, scheduledFor, now, jobId],
    });
  } else {
    await libsql.execute({
      sql: `UPDATE TrafficJob SET status = ?, attempts = ?, error = ?, result = ?, lockedBy = NULL, lockedAt = NULL, updatedAt = ? WHERE id = ?`,
      args: [finalStatus, newAttempts, errorMsg, result ? JSON.stringify(result) : null, now, jobId],
    });
  }

  if (status === "completed") {
    // v2.26.0: обновление статуса Session — ТОЛЬКО для сессионных джобов (у
    // поездковых sessionId IS NULL → подзапрос возвращает NULL → no-op, но
    // явный guard читаемее и не зависит от SQL-семантики NULL).
    await libsql.execute({
      sql: `UPDATE Session SET status = 'completed', updatedAt = ?
            WHERE id = (SELECT sessionId FROM TrafficJob WHERE id = ?)
              AND id IS NOT NULL AND status IN ('recording', 'processing')`,
      args: [now, jobId],
    });
    // v2.38.1 (ревью F7): персист §10.0 routeHash/topologyHash в Session — то,
    // что раньше делал только внешний мини-сервис через /api/worker/complete.
    // Оживает вся группа §10.0–§10.6 (routeId-группировка, RouteAvg/Best/
    // Worst/StdDev, TrafficPattern, DayOfWeek, RouteTrend, HotspotSegments).
    // Подзапрос sessionId — как выше: поездковые джобы (sessionId NULL) — no-op.
    // Ошибка записи — non-fatal (джоб уже завершён; как в complete-роуте).
    if (routeHashInfo && routeHashInfo.routeHash) {
      try {
        await libsql.execute({
          sql: `UPDATE Session SET routeHash = ?, topologyHash = ?, updatedAt = ?
                WHERE id = (SELECT sessionId FROM TrafficJob WHERE id = ?) AND id IS NOT NULL`,
          args: [routeHashInfo.routeHash, routeHashInfo.topologyHash, now, jobId],
        });
        inc("route_id_assignments_total", "routeId (routeHash) assignments via worker", 1);
      } catch (err) {
        logger.warn("routeHash persist failed (non-fatal)", {
          requestId, jobId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  logger.info("job completed", { requestId, jobId, status: finalStatus, attempts: newAttempts, provider: result?.provider, distanceM: result?.distanceM, durationSec: result?.durationSec });
}

// v2.38.1 (ревью F7): вычисление §10.0 routeHash/topologyHash для ДЖОБА и
// запись хэшей в result-JSON — паритет формы протокола мини-сервиса
// (processor.ts возвращал их полями RouteResult.routeHash/topologyHash,
// /api/worker/complete персистил в Session). Поездковые джобы хэш не считают
// (sessionId NULL — нет Session-строки для персиста, §10-группировка — по записям).
// Активные границы (activeStart/activeEnd) готовит pollJobs каноническим окном
// §4.11 (active-trip.ts) — тем же, что все метрики/UI.
async function withRouteHash(
  job: JobWithPoints,
  result: RouteResult | null,
): Promise<{ result: RouteResult | null; routeHashInfo: RouteHashResult | null }> {
  if (job.sessionId == null || result == null) return { result, routeHashInfo: null };
  const routeHashInfo = await computeRouteHash(
    job.session.activeStart ?? null,
    job.session.activeEnd ?? null,
    result.segments,
  );
  if (!routeHashInfo.routeHash) return { result, routeHashInfo }; // нет активной поездки — parity: NULL
  // Хэши внутрь result-JSON (форма мини-сервиса): canonicalGroupPolyline и
  // админ-инструменты читают TrafficJob.result единообразно.
  const enriched = {
    ...result,
    routeHash: routeHashInfo.routeHash,
    topologyHash: routeHashInfo.topologyHash,
  } as RouteResult;
  return { result: enriched, routeHashInfo };
}

// v2.38.2 (ревью F61): Promise.race НЕ отменяет таймаут-таймеры — победивший
// маршрут оставлял 15/45-секундный setTimeout жить дальше (мёртвый reject в
// уже решённой гонке + лишний тик event-loop; «очистка таймеров race» из
// находки). Обёртка чистит таймер при любом исходе; сообщения и задержки —
// прежние (паритет логов/семантики таймаутов).
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (err) => { clearTimeout(timer); reject(err instanceof Error ? err : new Error(String(err))); },
    );
  });
}

async function processOneJob(job: JobWithPoints, parentRequestId: string) {
  const requestId = crypto.randomUUID();
  // v2.26.0 (ТЗ §14): поездковое задание — своя метрика (сессионные считаются
  // traffic_job_completed_total как раньше)
  if (job.tripId != null) inc("trip_plan_jobs_total", "Trip routing jobs processed", 1);
  const points = job.session.gpsPoints;
  if (points.length < 2) {
    await completeJob(job.id, "completed", { provider: "haversine", distanceM: 0, durationSec: 0, polyline: [], segments: [], trafficFetched: false }, null, job.attempts, requestId);
    return;
  }
  const start = points[0];
  const end = points[points.length - 1];
  const legEnds = job.session.legEnds;
  logger.info("job started", { requestId, parentRequestId, jobId: job.id, sessionId: job.sessionId, points: points.length, legs: legEnds?.length ?? 1 });
  try {
    // v2.25.0 (П.5): МУЛЬТИ-LEG МАРШРУТИЗАЦИЯ. Запись на весь день («утром
    // доехал → 8,5 ч на парковке → вечером уехал») раньше получала ОДИН маршрут
    // от первой до последней точки — «дом → почти дом», 1,7 км, план 3 мин — и
    // план-факт показывал «+558,7 мин перерасхода» при факте 36 км. Теперь каждая
    // поездка (leg) маршрутизируется отдельно: дистанции/времена суммируются,
    // сегменты конкатенируются, legDirectM = Σ прямых участков (для базовой
    // линии §3.2 без сквозного спана). Лимит 5 legs; свыше — берём 5 крупнейших
    // (по расстоянию старт→финиш) — экстремальный случай спама поездками.
    if (legEnds && legEnds.length > 1) {
      const MAX_LEGS = 5;
      const selected =
        legEnds.length <= MAX_LEGS
          ? legEnds
          : [...legEnds]
              .sort((a, b) => haversineM(a.startLat, a.startLon, a.endLat, a.endLon) - haversineM(b.startLat, b.startLon, b.endLat, b.endLon))
              .reverse()
              .slice(0, MAX_LEGS);
      const MULTI_TIMEOUT_MS = 45000; // 5 legs × (2ГИС 15с + OSRM 8с) — щедрый общий бюджет
      const routeAllLegs = async (): Promise<RouteResult> => {
        let distanceM = 0;
        let durationSec = 0;
        let legDirectM = 0;
        let allTraffic = true;
        const providers = new Set<string>();
        const diagnostics: string[] = [];
        const segments: RouteSegment[] = [];
        for (const leg of selected) {
          // v2.33.0: utc = момент начала leg (пробки 2ГИС на этот момент)
          const r = await routeRequest(leg.startLat, leg.startLon, leg.endLat, leg.endLon, leg.startMs ?? job.session.departAtMs);
          if (!r) { allTraffic = false; continue; }
          distanceM += r.distanceM;
          durationSec += r.durationSec;
          allTraffic = allTraffic && !!r.trafficFetched;
          providers.add(r.provider);
          if (r.diagnostics) diagnostics.push(...r.diagnostics);
          legDirectM += haversineM(leg.startLat, leg.startLon, leg.endLat, leg.endLon);
          if (Array.isArray(r.segments)) segments.push(...r.segments);
        }
        if (distanceM <= 0) {
          // все legs не замаршрутизировались — честный fallback одним спаном
          const fallback = await routeRequest(start.lat, start.lon, end.lat, end.lon, job.session.departAtMs);
          return (
            fallback ?? {
              provider: "haversine",
              distanceM: haversineM(start.lat, start.lon, end.lat, end.lon),
              durationSec: 0,
              polyline: [],
              segments: [],
              trafficFetched: false,
            }
          );
        }
        const provider = providers.size === 1 ? [...providers][0] : [...providers].sort().join("+");
        return {
          provider,
          distanceM,
          durationSec,
          polyline: [],
          segments,
          trafficFetched: allTraffic,
          diagnostics,
          legCount: selected.length,
          legDirectM: Math.round(legDirectM),
        };
      };
      // v2.38.2 (F61): гонка с таймаутом БЕЗ утечки таймера (см. withTimeout)
      const result = await withTimeout(routeAllLegs(), MULTI_TIMEOUT_MS, "routeRequest multi-leg timeout 45s");
      // v2.38.1 (ревью F7): §10.0 routeHash/topologyHash для сессионного джоба
      Object.assign(result, { geometryOverlap: result.provider === "2gis" ? routeOverlap(points, result.segments) : null });
      const applied = await withRouteHash(job, result);
      await completeJob(job.id, "completed", applied.result, null, job.attempts, requestId, applied.routeHashInfo);
      return;
    }
    // Одиночная поездка: активные (leg) границы вместо сырых первой/последней точки.
    const routeStart = legEnds && legEnds.length === 1 ? { lat: legEnds[0].startLat, lon: legEnds[0].startLon } : start;
    const routeEnd = legEnds && legEnds.length === 1 ? { lat: legEnds[0].endLat, lon: legEnds[0].endLon } : end;
    // v2.33.0: utc = момент старта leg/поездки — «план на момент старта» (2ГИС)
    const departAtMs = (legEnds && legEnds.length === 1 ? legEnds[0].startMs : undefined) ?? job.session.departAtMs;
    // v2.38.2 (F61): гонка с таймаутом БЕЗ утечки таймера (см. withTimeout)
    const result = await withTimeout(routeRequest(routeStart.lat, routeStart.lon, routeEnd.lat, routeEnd.lon, departAtMs), 15000, "routeRequest timeout 15s");
    // v2.38.1 (ревью F7): §10.0 routeHash/topologyHash для сессионного джоба
    Object.assign(result, { geometryOverlap: result.provider === "2gis" ? routeOverlap(points, result.segments) : null });
    const applied = await withRouteHash(job, result);
    await completeJob(job.id, "completed", applied.result, null, job.attempts, requestId, applied.routeHashInfo);
  } catch (err) {
    await completeJob(job.id, "failed", null, err instanceof Error ? err.message : String(err), job.attempts, requestId);
  }
}

// v2.14.0 (Ф3): «жнец» зависших recording-сессий.
// Проблема: сессия финализируется ТОЛЬКО когда приходит следующий батч с
// разрывом >60с (код инжеста). Если телефон замолчал совсем (iOS убила логгер /
// владелец закрыл приложение) — последняя сессия навсегда остаётся 'recording'
// (реальный кейс 02.09: e39cd66f висела 6 часов, пока не пришли вечерние пуши).
// Решение: раз в цикл опроса закрываем сессии, у которых нет GPS-точек дольше
// STALE_RECORDING_TTL_MS. Гонка с инжестом безвредна: активно пишущая сессия
// обновляет updatedAt каждым батчем → в выборку не попадает; если же батч
// прилетел в момент закрытия — он доишется в завершённую сессию, а следующий
// батч откроет новую (UI склеит их при паузе < 10 мин — Ф1).
const STALE_RECORDING_TTL_MS = 10 * 60_000;

async function reapStaleRecordingSessions(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_RECORDING_TTL_MS).toISOString();
  const stale = await libsql.execute({
    sql: `SELECT id FROM Session
          WHERE status = 'recording' AND deletedAt IS NULL AND updatedAt < ?
          LIMIT 10`,
    args: [cutoff],
  });
  for (const r of stale.rows) {
    const id = String((r as Record<string, unknown>).id);
    await finalizeSession(id); // completed + TrafficJob — та же логика, что при gap>60с
    inc("recording_reaped_total", "Stale recording sessions closed by reaper", 1);
  }
  return stale.rows.length;
}

// v2.17.1: фоновый прогрев corpus-калибровки EcoScore (§7.3). Холодный свип
// (JOIN всех живых сессий с точками + методология по каждой) занимает на проде
// ~15–20 с — до v2.17.1 его платил ПЕРВЫЙ пользовательский stats-запрос после
// старта инстанса (замер прод-лога v2.17.0: /api/stats/batch 20,3 с,
// [id]/stats 21,5 с, speed-record 13,2 с — все ждали одного свипа). Воркер
// in-process (общий globalThis-кэш с роутами) → прогреваем в фоне: первый
// цикл воркера (~5 с после старта) и далее каждые 4 мин (TTL кэша 5 мин —
// обновляем ДО истечения, пользователь не видит холодного прохода).
// Fire-and-forget: свип не блокирует poll-цикл (TrafficJob/ExportJob/жнец);
// коалесценция с пользовательскими вызовами — внутри eco-corpus (inflight).
const CORPUS_PREWARM_INTERVAL_MS = 4 * 60_000;
let corpusPrewarmLastAt = 0;
function prewarmCorpusBaselines(): void {
  if (Date.now() - corpusPrewarmLastAt < CORPUS_PREWARM_INTERVAL_MS) return;
  corpusPrewarmLastAt = Date.now(); // ставим ДО прохода: сбой не ретраится чаще раза в 4 мин
  void getCorpusEcoBaselines(); // ошибки логируются внутри (fallback на дефолты)
}

// ——— v2.40.5 (квота-M-6): квотный circuit-breaker инжест-воркера ———
// Проблема (аудит Task 22, M-6): при исчерпании дневной квоты чтений D1
// (~08:30 UTC в тяжёлые дни) poll-циклы продолжались каждые 5–30 с ДО 00:00
// UTC: pollJobs/pollExportJobs/оба жнеца/counts-запрос — каждый об ошибку
// «exceeded D1's free tier daily row read limit» = ~17 000 бесполезных ошибочных
// циклов/день. Счётчики БД не двигаются, квота не восстанавливается — только
// шум в логах и лишние HTTP-раундтрипы к шлюзу.
// Решение: первый квотный сбой в цикле открывает окно бэкоффа 10 минут
// (QUOTA_BACKOFF_MS): до истечения окна poll-таймер спит ОСТАТОК окна, а не
// базовые 5 с. 10-минутная ретро-проба (а не «до 00:00 UTC») выбрана
// осознанно: квота D1 считается поминутно, окно исчерпания может закрыться
// раньше полуночи (буфер восстанавливается), а полная пауза до полуночи
// потребовала бы предположений о таймзоне биллинга. Цена ретро-пробы — один
// ошибочный цикл раз в 10 мин (144/день против 17 280) — пренебрежима.
const QUOTA_BACKOFF_MS = 10 * 60_000;
let quotaBackoffUntil = 0;
let quotaBackoffLoggedAt = 0;

/** Логирует сбой этапа poll-цикла; при квотной ошибке — открывает окно breaker'а.
 *  Возвращает true, если ошибка квотная (вызывающий может пропустить обычный error-лог). */
function noteWorkerDbError(stage: string, err: unknown, requestId: string): boolean {
  if (!isD1QuotaError(err)) return false;
  const now = Date.now();
  quotaBackoffUntil = Math.max(quotaBackoffUntil, now + QUOTA_BACKOFF_MS);
  if (now - quotaBackoffLoggedAt > 5 * 60_000) { // не чаще раза в 5 мин — лог не штормит
    quotaBackoffLoggedAt = now;
    logger.warn("worker D1 quota backoff opened (10 min)", {
      requestId,
      stage,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return true;
}

async function pollOnce(rt: WorkerRuntime) {
  const requestId = crypto.randomUUID();
  try {
    const jobs = await pollJobs(rt, env().WORKER_BATCH_SIZE);
    if (jobs.length > 0) {
      // Await DB overrides once per active batch, before the synchronous routing chain.
      if (jobs.some(job => job.session.gpsPoints.length > 1)) await getSetting("TWO_GIS_API_KEY");
      logger.info("polled jobs", { requestId, workerId: rt.workerId, count: jobs.length });
      const limit = pLimit(env().WORKER_MAX_CONCURRENCY);
      // v2.38.2 (F61): rt.inFlight ведётся по-настоящему — reclaim в pollJobs
      // не трогает джобы, которые ЭТОТ процесс обрабатывает прямо сейчас
      // (межпроцессных владельцев различает TTL сверх worst-case, см. pollJobs)
      await Promise.all(jobs.map((job) => limit(async () => {
        rt.inFlight.add(job.id);
        try {
          await processOneJob(job, requestId);
        } finally {
          rt.inFlight.delete(job.id);
        }
      })));
    }
  } catch (err) {
    noteWorkerDbError("poll cycle", err, requestId); // v2.40.5 (M-6): квота → breaker
    logger.error("poll cycle failed", { requestId, error: err instanceof Error ? err.message : String(err) });
  }
  // P1-8: обработка ExportJob (раньше навсегда оставались pending → «вечные 202»)
  try {
    await pollExportJobs();
  } catch (err) {
    noteWorkerDbError("export poll", err, requestId); // v2.40.5 (M-6)
    logger.error("export poll failed", { requestId, error: err instanceof Error ? err.message : String(err) });
  }
  // v2.14.0 (Ф3): закрытие зависших recording-сессий (тишина > 10 мин).
  // Отдельный try/catch — сбой «жнеца» никогда не мешает остальному циклу.
  try {
    const reaped = await reapStaleRecordingSessions();
    if (reaped > 0) {
      logger.info("reaped stale recording sessions", { requestId, count: reaped });
    }
  } catch (err) {
    noteWorkerDbError("recording reaper", err, requestId); // v2.40.5 (M-6)
    logger.error("recording reaper failed", { requestId, error: err instanceof Error ? err.message : String(err) });
  }
  // v2.26.0 (ТЗ §7-п.4): «жнец» ПОЕЗДОК — закрытие trip.status=recording при
  // тишине > TRIP_SPLIT_SEC (поездка видна и в recording; закрытие ставит
  // план-джоб, если его ещё нет). Отдельный try/catch — тот же принцип.
  try {
    const closedTrips = await closeStaleTrips();
    if (closedTrips > 0) {
      logger.info("closed stale trips", { requestId, count: closedTrips });
    }
  } catch (err) {
    noteWorkerDbError("trip reaper", err, requestId); // v2.40.5 (M-6)
    logger.error("trip reaper failed", { requestId, error: err instanceof Error ? err.message : String(err) });
  }
  // v2.17.1: фоновый прогрев corpus-калибровки EcoScore (см. комментарий выше)
  prewarmCorpusBaselines();
}

// P1-8: обработка ExportJob (раньше навсегда оставались pending → «вечные 202»).
// v2.9.10: запись файла на диск убрана (download-роут регенерирует контент
// на лету через generateExport). Worker только генерирует контент, считает
// размер и обновляет метаданные в БД (fileSize, expiresAt).
//
// v2.38.1 (ревью F9): РЕКЛЕЙМ зависших running-джобов — зеркало механизма
// TrafficJob R5/R6 (TTL + attempts → dead). До этого claim ставил
// status='running' БЕЗ отметки времени: сбой процесса между claim и completed
// (деплой с autoDeploy, OOM на 512 МБ) → джоб навсегда running → poll-роут
// вечно отдаёт 202 — P1-8 «вечные 202» вернулся третьим путём.
//
// МЕХАНИКА: в ExportJob НЕТ колонки lockedAt (prisma/schema.prisma — только
// lockedBy/createdAt/completedAt), а даты создаются при claim-е. Помечать
// время блокировки в СВОЕЙ таблице _ExportJobLock (jobId → lockedAt, ISO):
//   • паттерн ensure-on-boot — как _AlertState в alerts.ts: CREATE TABLE IF
//     NOT EXISTS при первом использовании, НЕ через prisma-схему;
//   • без ALTER TABLE ExportJob: DDL над prisma-управляемой таблицей — дрейф
//     (находка F26), и операция не из «санкционированного» набора шлюза D1;
//   • изоляция порядка: СНАЧАЛА строка блокировки (INSERT OR REPLACE…SELECT
//     LIMIT 2), ЗАТЕМ claim «pending + свежая блокировка» (UPDATE…RETURNING).
//     Смерть процесса между стейтментами не оставляет running-без-блокировки:
//     pending с осиротевшей блокировкой перезахватывается следующим циклом
//     (OR REPLACE), а running с блокировкой старше TTL — реклеймится.
const EXPORT_LOCK_TTL_MS = 10 * 60_000; // = STALE_RECORDING_TTL_MS жнеца: деплой/рестарт укладывается
let exportLockTableEnsured = false;

async function ensureExportLockTable(): Promise<void> {
  if (exportLockTableEnsured) return;
  // Идемпотентно; сбой — next-попытка на следующем цикле (реклейм просто не
  // сработает до появления таблицы, старое поведение — не хуже сегодняшнего).
  await libsql.execute(
    "CREATE TABLE IF NOT EXISTS _ExportJobLock (jobId TEXT PRIMARY KEY, lockedAt TEXT NOT NULL)"
  );
  exportLockTableEnsured = true;
}

/** Реклейм ExportJob: running дольше TTL → pending (attempts+1), после 3-й
 *  попытки — dead (зеркало TrafficJob: 60 с / dead после 10 → здесь 10 мин / dead после 3). */
async function reclaimStuckExportJobs(): Promise<number> {
  try {
    await ensureExportLockTable();
    const cutoff = new Date(Date.now() - EXPORT_LOCK_TTL_MS).toISOString();
    const res = await libsql.execute({
      sql: `UPDATE ExportJob
            SET status = CASE WHEN attempts >= 2 THEN 'dead' ELSE 'pending' END,
                attempts = attempts + 1,
                error = 'reclaimed: stuck running > 10 min (F9)',
                lockedBy = NULL
            WHERE status = 'running'
              AND id IN (SELECT jobId FROM _ExportJobLock WHERE lockedAt < ?)`,
      args: [cutoff],
    });
    // Чистка блокировок джобов, которые больше не running (completed/dead/
    // реклеймнутые) — таблица не растёт бесконечно.
    await libsql.execute({
      sql: `DELETE FROM _ExportJobLock WHERE jobId NOT IN (SELECT id FROM ExportJob WHERE status = 'running')`,
      args: [],
    });
    const n = Number(res.rowsAffected ?? 0);
    if (n > 0) inc("export_reclaimed_total", "Export jobs reclaimed from stuck running", n);
    return n;
  } catch (err) {
    // Реклейм — страховка: сбой не должен ломать poll-цикл (лучшая деградация —
    // прежнее поведение без реклейма).
    logger.warn("export reclaim failed (non-fatal)", { error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

async function pollExportJobs(): Promise<void> {
  const now = new Date().toISOString();
  // v2.38.1 (ревью F9): сначала реклейм зависших running (см. блок выше)
  const reclaimed = await reclaimStuckExportJobs();
  if (reclaimed > 0) {
    logger.warn("reclaimed stuck export jobs", { count: reclaimed, ttlMs: EXPORT_LOCK_TTL_MS });
  }
  // v2.16.0 (R1, КРИТИЧНО): в таблице ExportJob НЕТ колонки updatedAt (см.
  // prisma/schema.prisma — только createdAt/completedAt). Все SQL ниже
  // НЕ пишут updatedAt (даты меняются через completedAt) — иначе «no such
  // column» → claim падал навсегда → «вечные 202» (P1-8).
  await ensureExportLockTable();
  // Шаг 1 (F9): резервируем строки блокировки под будущий claim — INSERT
  // OR REPLACE перезатирает осиротевшие блокировки прошлых циклов.
  await libsql.execute({
    sql: `INSERT OR REPLACE INTO _ExportJobLock (jobId, lockedAt)
          SELECT id, ? FROM ExportJob WHERE status = 'pending' ORDER BY createdAt ASC LIMIT 2`,
    args: [now],
  });
  // Шаг 2 (F9): claim только ТОГО, что мы только что заблокировали и что ещё
  // pending (WHERE lockedAt = ? — временная метка этого цикла; poll-циклы
  // строго последовательны в одном процессе, коллизий меток нет).
  const claim = await libsql.execute({
    sql: `UPDATE ExportJob SET status = 'running', lockedBy = ?
          WHERE status = 'pending' AND id IN (SELECT jobId FROM _ExportJobLock WHERE lockedAt = ?)
          RETURNING id, sessionId, format, attempts`,
    args: [env().WORKER_ID, now],
  });
  if (claim.rows.length === 0) return;

  for (const r of claim.rows) {
    const row = r as Record<string, unknown>;
    const jobId = String(row.id);
    const sessionId = String(row.sessionId);
    const format = String(row.format) as "gpx" | "kml" | "json";
    const attempts = Number(row.attempts || 0);
    try {
      const sessionRes = await libsql.execute({
        sql: `SELECT * FROM Session WHERE id = ?`,
        args: [sessionId],
      });
      if (sessionRes.rows.length === 0) throw new Error("session not found");
      const session = toCamel(sessionRes.rows[0] as Record<string, unknown>);
      const ptsRes = await libsql.execute({
        sql: `SELECT * FROM GpsPoint WHERE sessionId = ? ORDER BY timestamp ASC`,
        args: [sessionId],
      });
      session.gpsPoints = ptsRes.rows.map((p) => toCamel(p as Record<string, unknown>));

      const { generateExport } = await import("./export");
      const { content, ext } = generateExport(session as never, format);
      // P0-фикс v2.9.10: запись файла экспорта на диск УБРАНА — она была
      // бесполезна (download-роут регенерирует контент через generateExport()
      // из сессии в БД, файл с диска не читается). Теперь worker-runtime.ts
      // не содержит fs/path импортов вообще → Edge-bundle чистый → build OK.
      // Сохраняем только метаданные в БД (fileSize, expiresAt). fileUrl
      // хранит логический путь (для совместимости со схемой и логами), но
      // это просто строка — fs-операций по ней нет.
      const logicalFileRef = `export://${jobId}.${ext}`;
      // v2.11.0 (АУДИТ C-4): expiresAt — ISO-строка (было число epoch-ms:
      // в SQLite integer < text → сравнения «истёк/не истёк» ломались).
      const expiresAt = new Date(Date.now() + env().EXPORT_URL_TTL_HOURS * 3600 * 1000).toISOString();
      await libsql.execute({
        sql: `UPDATE ExportJob SET status = 'completed', fileUrl = ?, fileSize = ?, expiresAt = ?, completedAt = ?, error = NULL WHERE id = ?`,
        args: [logicalFileRef, Buffer.byteLength(content), expiresAt, now, jobId],
      });
      inc("export_completed_total", "Exports completed", 1, format);
      logger.info("export job completed", { jobId, sessionId, format, bytes: Buffer.byteLength(content) });
      // v2.38.1 (F9): блокировка снята — строка _ExportJobLock больше не нужна
      await libsql.execute({ sql: `DELETE FROM _ExportJobLock WHERE jobId = ?`, args: [jobId] }).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const newAttempts = attempts + 1;
      const nextStatus = newAttempts < 3 ? "pending" : "dead";
      await libsql.execute({
        sql: `UPDATE ExportJob SET status = ?, attempts = ?, error = ? WHERE id = ?`,
        args: [nextStatus, newAttempts, msg.slice(0, 500), jobId],
      });
      // v2.38.1 (F9): блокировка снята и в неудачной ветви (джоб вернулся в
      // pending/dead — реклейм-кандидатом быть не должен)
      await libsql.execute({ sql: `DELETE FROM _ExportJobLock WHERE jobId = ?`, args: [jobId] }).catch(() => {});
      inc("export_failed_total", "Export jobs failed", 1);
      logger.error("export job failed", { jobId, error: msg, attempts: newAttempts });
    }
  }
}

export function startWorkerRuntime(): WorkerRuntime {
  if (g[GLOBAL_KEY]) return g[GLOBAL_KEY]!;
  const e = env();
  const rt: WorkerRuntime = {
    startedAt: Date.now(),
    inFlight: new Set(),
    shuttingDown: false,
    pollTimer: null,
    pollIntervalMs: e.WORKER_POLL_INTERVAL_MS,
    workerId: e.WORKER_ID,
    stop: () => { rt.shuttingDown = true; if (rt.pollTimer) clearTimeout(rt.pollTimer); logger.info("worker runtime stopped", { workerId: rt.workerId }); },
  };

  // v2.38.2 (ревью F63): конфиг WORKER_POLL_INTERVAL_MS — база И МИНИМУМ
  // адаптивного интервала на КАЖДОМ тике (раньше хардкод 2000/5000/30000
  // брал верх после первого тика — env действовал один раз). Загрузка/норма =
  // base (быстрее настроенного не уходим: оператор, которому нужен быстрый
  // дрейн бэклога, ставит меньший env); простой = 12×base (дефолт 5 с → 60 с);
  // сбой подсчёта → base, а не хардкод-5000.
  // v2.40.5 (квота-M-6, аудит Task 22): 6× → 12×. Простой = 60 с при дефолтном
  // WORKER_POLL_INTERVAL_MS=5000: пустой counts-запрос раз в минуту вместо
  // раз в 30 с — вдвое меньше фоновых чтений TrafficJob при длительных
  // окнах без джобов (ночь). Драйв новых джобов не страдает: инжест создаёт
  // TrafficJob синхронно в своём запросе, а cron-тик шлюза каждую минуту
  // дергает runWorkerTick независимо от этого таймера.
  // Квотный breaker (M-6): окно 10 минут от первого квотного сбоя — интервал
  // НЕ сбрасывается на base ошибкой counts-запроса (прежнее поведение:
  // сбой подсчёта → 5 с → шторм 17 280 циклов/день на исчерпанной квоте).
  const baseIntervalMs = e.WORKER_POLL_INTERVAL_MS;
  const schedulePoll = () => {
    if (rt.shuttingDown) return;
    rt.pollTimer = setTimeout(async () => {
      try { await pollOnce(rt); } catch (err) { logger.error("pollOnce threw", { error: err instanceof Error ? err.message : String(err) }); }
      // Adaptive polling + metrics
      let nextInterval = baseIntervalMs;
      try {
        const countsRes = await libsql.execute("SELECT status, COUNT(*) as c FROM TrafficJob WHERE status IN ('pending','running') GROUP BY status");
        let pending = 0, running = 0;
        for (const r of countsRes.rows) {
          const row = r as Record<string, unknown>;
          if (row.status === "pending") pending = Number(row.c);
          else if (row.status === "running") running = Number(row.c);
        }
        set("worker_pending_jobs", pending, "Pending traffic jobs");
        set("worker_running_jobs", running, "Running traffic jobs");
        if (pending === 0 && running === 0) nextInterval = baseIntervalMs * 12;
      } catch (countsErr) {
        // v2.40.5 (M-6): квотный сбой counts-запроса — открываем/продлеваем окно
        // breaker'а и НЕ сбрасываем интервал на base (это и был баг: ошибка
        // подсчёта при исчерпанной квоте возвращала воркер к 5-секундному
        // шторму). Нет квотной ошибки — прежнее поведение (base).
        noteWorkerDbError("counts query", countsErr, "schedulePoll");
      }
      // v2.40.5 (M-6): активное окно квотного бэкоффа доминирует над адаптивным
      // интервалом: спим ОСТАТОК окна (≤10 мин), ретро-проба сама закроет его
      // при успехе или продлит при повторной квотной ошибке.
      const quotaRemaining = quotaBackoffUntil - Date.now();
      if (quotaRemaining > 0) {
        nextInterval = Math.max(nextInterval, quotaRemaining);
      } else if (quotaBackoffUntil > 0) {
        // окно истекло и последний тик прошёл без квотных ошибок — сбрасываем
        quotaBackoffUntil = 0;
      }
      rt.pollIntervalMs = nextInterval;
      schedulePoll();
    }, rt.pollIntervalMs);
  };

  g[GLOBAL_KEY] = rt;
  // v2.9.10: process.on("SIGTERM"/"SIGINT") УБРАН — Turbopack хардкодит
  // Edge-бандл instrumentation.ts (см. коммент в начале этого файла и в
  // instrumentation.ts), а process.on — Node.js API, не поддерживается в
  // Edge Runtime → "Ecmascript file had an error" → build failed.
  // Грейсфул-шатдаун не критичен: воркер in-process, при SIGTERM/SIGINT
  // операционка убивает весь процесс Next.js, pollTimer (setTimeout) умирает
  // вместе с ним, никаких утечек. rt.stop() только чистил таймер и логировал.
  logger.info("worker runtime started (in-process)", { workerId: rt.workerId, pollIntervalMs: rt.pollIntervalMs });
  schedulePoll();
  return rt;
}

export function getWorkerRuntime(): WorkerRuntime | null {
  return g[GLOBAL_KEY] ?? null;
}

// v2.40.0 (§B5): одноразовый тик воркера по HTTP — драйвер для Cron Triggers
// d1-gateway-воркера (Cloudflare Workers: setInterval в instrumentation.ts
// не переживает eviction изолейта; cron */1 вызывает POST /api/worker/tick,
// который запускает ОДИН pollOnce-цикл — TrafficJob/ExportJob/жнец сессий/
// жнец поездок). Атомарный claim в pollJobs (UPDATE…RETURNING + lockedBy)
// исключает двойную обработку, когда in-process-интервал и cron-тик живут
// одновременно: джоб достаётся ровно одному владельцу. Лёгкий rt БЕЗ
// globalThis-регистрации и таймера — чистый одноразовый прогон.
export async function runWorkerTick(): Promise<{ ran: true; workerId: string }> {
  const e = env();
  const rt: WorkerRuntime = {
    startedAt: Date.now(),
    inFlight: new Set(),
    shuttingDown: false,
    pollTimer: null,
    pollIntervalMs: e.WORKER_POLL_INTERVAL_MS,
    workerId: `${e.WORKER_ID}-tick`,
    stop: () => {},
  };
  await pollOnce(rt);
  return { ran: true, workerId: rt.workerId };
}
