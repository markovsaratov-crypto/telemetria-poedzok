// src/lib/restore-core.ts — чистое ядро restore (без HTTP/авторизации).
// Извлечено из /api/admin/restore/route.ts (v2.32.0): один источник таблиц/порядков/
// BigInt-оживления для локального restore и restore-from-GitHub + покрывается
// unit-тестами (tests/restore-core.test.ts).
// v2.38.1 (ревью F3): INSERT — многорядные (группы строк с одинаковым набором
// колонок), размер чанка — из db.ts (multiRowInsertChunk, лимит D1 ≤100
// параметров); применение батчей чанками ≤400 — в restore-роуте (batchChunked).
import { multiRowInsertChunk } from "./db";

export interface BackupDump {
  version: string;
  timestamp: string;
  users?: Array<Record<string, unknown>>;
  // v2.38.1 (ревью F25): метаданные снапшота дампа (capturedAt/границы данных) —
  // informational: старый restore их не читает, новый — может сверять. Данными
  // не являются, в known-набор включены, чтобы не светились как unknownTables.
  watermark?: Record<string, unknown>;
  [table: string]: unknown;
}

// Backup dump includes these top-level array keys (see src/lib/backup.ts).
const TABLES = [
  "Session",
  "GpsPoint",
  "Trip",
  "IngestMessage",
  "Route",
  "RouteCache",
  "TrafficJob",
  "AuditLog",
  "ExportJob",
  "BackupJob",
  "Setting",
  "_AlertState",
] as const;

// Tables that need BigInt revival for the timestamp column.
const BIGINT_COLUMNS: Record<string, string[]> = {
  GpsPoint: ["timestamp"],
};

// Колонки-вайлист для рестора: неизвестные колонки из дампа отбрасываются
// (с журналом у вызывающего), полностью пустые строки — пропускаются.
const ALLOWED_COLUMNS: Record<string, ReadonlyArray<string>> = {
  Session: ["id", "userId", "deviceId", "clientId", "deviceName", "startTime", "endTime", "pointCount", "payloadBytes", "status", "deletedAt", "purgedAt", "routeId", "routeHash", "topologyHash", "trafficJobId", "notes", "tags", "createdAt", "updatedAt", "statsCache", "eventsCache", "trackCache", "cachePointCount", "cacheVersion"],
  GpsPoint: ["id", "sessionId", "lat", "lon", "speed", "altitude", "accuracy", "timestamp", "bearing"],
  // Trip — колонки prisma/schema.prisma (без join-таблицы: состав поездки
  // хранится в sessionIds JSON, _SessionTrips в БД нет).
  Trip: ["id", "deviceId", "userId", "status", "startTime", "endTime", "spanStart", "spanEnd", "startLat", "startLon", "endLat", "endLon", "sessionIds", "sessionCount", "deletedAt", "trafficJobId", "createdAt", "updatedAt", "activeDurationSec", "movingTimeSec", "idleTimeSec", "gapTimeSec", "interFragmentGapSec", "internalStopTimeSec", "distanceM", "pointCountActual", "maxSpeedMs", "ecoScore", "planDistanceM", "planDurationSec", "planComparable", "planCoverage", "routingLegCount", "statsComputedAt"],
  IngestMessage: ["deviceId", "messageId", "firstSeenAt"],
  _AlertState: ["key", "value", "updatedAt"],
  Route: ["id", "userId", "name", "description", "startLat", "startLon", "endLat", "endLon", "createdAt", "updatedAt"],
  RouteCache: ["id", "hash", "result", "todBucket", "routeId", "expiresAt", "createdAt"],
  TrafficJob: ["id", "sessionId", "tripId", "status", "attempts", "priority", "scheduledFor", "lockedBy", "lockedAt", "result", "error", "createdAt", "updatedAt"],
  AuditLog: ["id", "userId", "action", "targetId", "targetType", "actorType", "actorId", "metadata", "sessionId", "createdAt"],
  ExportJob: ["id", "sessionId", "format", "status", "fileUrl", "fileSize", "expiresAt", "attempts", "lockedBy", "createdAt", "completedAt", "error"],
  BackupJob: ["id", "status", "type", "filePath", "fileSize", "checksum", "attempts", "lockedBy", "createdAt", "completedAt", "error"],
  Setting: ["key", "value", "updatedAt", "updatedBy"],
};

// FK-safe delete order: children first, then parents.
const DELETE_ORDER: ReadonlyArray<(typeof TABLES)[number]> = [
  "GpsPoint",
  "IngestMessage",
  "_AlertState",
  "AuditLog",
  "ExportJob",
  "TrafficJob",
  "Trip",
  "RouteCache",
  "Session",
  "Route",
  "BackupJob",
  "Setting",
];

// FK-safe insert order: parents first, then children.
const INSERT_ORDER: ReadonlyArray<(typeof TABLES)[number]> = [
  "Setting",
  "BackupJob",
  "Route",
  "Session",
  "Trip",
  "RouteCache",
  "TrafficJob",
  "ExportJob",
  "AuditLog",
  "GpsPoint",
  "IngestMessage",
  "_AlertState",
];

export function reviveBigInt(value: unknown): unknown {
  if (typeof value === "string" && value.startsWith("BIGINT:")) {
    const digits = value.slice("BIGINT:".length);
    try {
      return (globalThis as { BigInt?: (s: string) => unknown }).BigInt
        ? (globalThis as { BigInt: (s: string) => unknown }).BigInt(digits)
        : Number(digits);
    } catch {
      return Number(digits);
    }
  }
  return value;
}

export function reviveRow(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const bigintCols = BIGINT_COLUMNS[table] ?? [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = bigintCols.includes(k) ? reviveBigInt(v) : v;
  }
  return out;
}

export interface RestoreStatement {
  sql: string;
  args: unknown[];
}

export interface RestoreBuildResult {
  stmts: RestoreStatement[];
  tablesCount: Record<string, number>;
  /** Ключи дампа, не входящие в известный набор таблиц (кроме служебных) — для warn-лога. */
  unknownTables: string[];
}

/** Fail before the first destructive statement, including valid JSON which
 * is not a backup. A checksum alone cannot establish the shape of a dump. */
export function validateBackupDump(value: unknown): asserts value is BackupDump {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid backup object");
  const dump = value as Record<string, unknown>;
  if (typeof dump.version !== "string" || !dump.version || typeof dump.timestamp !== "string" || !Number.isFinite(Date.parse(dump.timestamp))) {
    throw new Error("Invalid backup metadata");
  }
  for (const table of TABLES) {
    if (dump[table] === undefined && table !== "Session" && table !== "GpsPoint") continue;
    if (!Array.isArray(dump[table])) throw new Error(`Invalid backup table: ${table}`);
    for (const row of dump[table] as unknown[]) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`Invalid backup row: ${table}`);
    }
  }
  const sessions = new Map<string, Record<string, unknown>>();
  for (const row of dump.Session as Record<string, unknown>[]) {
    if (typeof row.id !== "string" || !row.id || sessions.has(row.id)) throw new Error("Invalid/duplicate Session id");
    sessions.set(row.id, row);
  }
  const pointIds = new Set<string>();
  for (const row of dump.GpsPoint as Record<string, unknown>[]) {
    if (typeof row.id !== "string" || !row.id || pointIds.has(row.id)) throw new Error("Invalid/duplicate GpsPoint id");
    pointIds.add(row.id);
    if (!sessions.has(String(row.sessionId))) throw new Error("GpsPoint references a missing Session");
    const timestamp = reviveBigInt(row.timestamp);
    if ((typeof timestamp !== "number" && typeof timestamp !== "bigint") || !Number.isSafeInteger(Number(timestamp)) || Number(timestamp) <= 0) {
      throw new Error("Invalid GpsPoint timestamp");
    }
  }
  for (const row of (dump.Trip ?? []) as Record<string, unknown>[]) {
    let ids: unknown;
    try { ids = JSON.parse(String(row.sessionIds)); } catch { throw new Error("Invalid Trip sessionIds"); }
    if (!Array.isArray(ids)) throw new Error("Invalid Trip sessionIds");
    for (const id of ids) {
      const session = sessions.get(String(id));
      if (!session || (session.userId ?? null) !== (row.userId ?? null) || session.deviceId !== row.deviceId) {
        throw new Error("Trip contains a missing or foreign Session");
      }
    }
  }
}

/** Accounts are deliberately absent from the restore's destructive phase.
 * Require existing identities instead of failing halfway through FK inserts. */
export function referencedBackupUserIds(dump: BackupDump): string[] {
  const ids = new Set<string>();
  for (const table of ["Session", "Trip", "Route"]) {
    for (const row of (dump[table] ?? []) as Record<string, unknown>[]) {
      if (row.userId != null) ids.add(String(row.userId));
    }
  }
  return [...ids];
}

/**
 * Собирает statements атомарного restore-батча: DELETE всех таблиц в FK-safe
 * порядке (текущая BackupJob-строка `backupId` сохраняется для провенанса) +
 * INSERT строк дампа (parents first).
 * v2.38.1 (ревью F3): по одному INSERT на строку реальный прод-дамп
 * (79 сессий, 48 358 точек) давал ~48,5K стейтментов — один /batch-вызов
 * шлюза превышал лимит 500 → restore на D1 всегда падал (RTO недостижим).
 * Теперь строки с ОДИНАКОВЫМ набором колонок (после вайлист-фильтра)
 * группируются в один многорядный INSERT по CH строк (CH = 90/колонок —
 * единый расчёт multiRowInsertChunk в db.ts): ~10× меньше стейтментов у
 * GpsPoint. Строки с РАЗНЫМИ наборами колонок — отдельные стейтменты:
 * семантика прежняя, отсутствующая колонка получает DEFAULT (принудительный
 * NULL не подставляется). Порядок строк внутри таблицы — порядок дампа
 * (детерминирован); Map-группы — в порядке первого появления сигнатуры.
 */
export function buildRestoreStatements(dump: BackupDump, backupId: string): RestoreBuildResult {
  validateBackupDump(dump);
  const stmts: RestoreStatement[] = [];
  const tablesCount: Record<string, number> = {};

  // v2.32.0 (найдено функциональным тестом): _AlertState создаётся рантаймом
  // alerts.ts (CREATE TABLE IF NOT EXISTS), а не prisma-схемой — свежая БД из
  // `prisma db push` её НЕ имеет, и restore в такую БД падал «no such table».
  // Самовосстановление схемы: no-op на существующей таблице, спасает restore
  // в новую БД (runbook полного переноса).
  stmts.push({
    sql: "CREATE TABLE IF NOT EXISTS _AlertState (key TEXT PRIMARY KEY, value TEXT, updatedAt TEXT)",
    args: [],
  });

  // Delete children first, parents last (FK-safe).
  for (const table of DELETE_ORDER) {
    // Preserve the current BackupJob row so the restore provenance is not lost.
    if (table === "BackupJob") {
      stmts.push({ sql: `DELETE FROM BackupJob WHERE id != ?`, args: [backupId] });
    } else {
      stmts.push({ sql: `DELETE FROM ${table}`, args: [] });
    }
  }

  // Insert parents first, children last (FK-safe).
  for (const table of INSERT_ORDER) {
    const rows = (dump[table] as Array<Record<string, unknown>> | undefined) ?? [];
    if (rows.length === 0) {
      tablesCount[table] = 0;
      continue;
    }
    const allowed = ALLOWED_COLUMNS[table] ?? [];
    // v2.38.1 (ревью F3): группировка по сигнатуре колонок —
    // многорядный INSERT требует одинаковый набор колонок у всех строк.
    const groups = new Map<string, Array<{ keys: string[]; row: Record<string, unknown> }>>();
    for (const rawRow of rows) {
      // Don't re-insert the current BackupJob row (already preserved).
      if (table === "BackupJob" && rawRow.id === backupId) continue;
      const row = reviveRow(table, rawRow);
      const keys = Object.keys(row).filter((k) => allowed.includes(k));
      if (keys.length === 0) continue;
      const sig = keys.join(",");
      const entry = { keys, row };
      const bucket = groups.get(sig);
      if (bucket) bucket.push(entry);
      else groups.set(sig, [entry]);
    }
    for (const entries of groups.values()) {
      const keys = entries[0]!.keys;
      const CH = multiRowInsertChunk(keys.length);
      const rowPh = `(${keys.map(() => "?").join(", ")})`;
      for (let i = 0; i < entries.length; i += CH) {
        const chunk = entries.slice(i, i + CH);
        stmts.push({
          sql: `INSERT INTO ${table} (${keys.join(", ")}) VALUES ${chunk.map(() => rowPh).join(", ")}`,
          args: chunk.flatMap((e) => keys.map((k) => e.row[k])),
        });
      }
    }
    tablesCount[table] = rows.length;
  }

  // v2.38.1 (ревью F25): watermark — метаданные снапшота, не таблица
  const known = new Set<string>([...TABLES, "version", "timestamp", "users", "watermark"]);
  const unknownTables = Object.keys(dump).filter((k) => !known.has(k));
  return { stmts, tablesCount, unknownTables };
}

/** Счётчики строк дампа по таблицам (для drill-проверки и сверок без SQL). */
export function countDumpRows(dump: BackupDump): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const rows = (dump[table] as Array<Record<string, unknown>> | undefined) ?? [];
    counts[table] = rows.length;
  }
  return counts;
}
