// src/components/v4/analytics-view.tsx — вкладка Аналитика v4 (v2.10.1).
// 11 блоков (порядок утверждён, не менять):
//   1. Шапка сессии + таймлайн записи
//   2. 01 Основные показатели (7 KPI)          — LIVE /api/sessions/[id]/stats
//   3. 02 Оценка вождения — EcoScore + Эффективность — LIVE stats + events
//   4. 03 Скоростной профиль                  — LIVE stats
//   5. 04 План и факт · время                  — LIVE stats.route + route-comparison (v2.10.1)
//   6. 05 Карта поездки                        — LIVE /api/sessions/[id]/track (Leaflet)
//   7. 06 Поведение и манёвры                 — LIVE /api/sessions/[id]/events (G-G diagram)
//   8. 07 Пробки и заторы                      — LIVE stats.methodology + stats.route (v2.10.1)
//   9. 08 География и рельеф                  — LIVE stats.methodology + bbox (v2.10.1)
//  10. 09 Тяжёлые участки (аккордеон)         — LIVE /api/routes/heavy-segments (v2.10.1)
//  11. 10 Частые маршруты                      — LIVE /api/routes/grouped + /trend (v2.10.1)
//  12. 11 Качество данных (аккордеон)         — LIVE stats.methodology (v2.10.1)

"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { motion } from "framer-motion";
import {
  BUCKETS,
  ecoZone,
  effZone,
  heatColor,
  type PeriodKey,
} from "@/lib/v4-utils";
import { fmtSecShort, fmtSecFull, fmtDurMin, fmtNumber, fmtNum, fmtDistKm, pluralRu, fmtMonthShort } from "@/lib/format";
import {
  useSessionStats,
  useRouteComparison,
  useRouteGroups,
  useHeavySegments,
  useRouteTrend,
  useSessions,
  useReverseGeocode,
  useHealth,
  type SessionStats,
  type RouteGroupInfo,
  type HeavySegmentGroup,
  type HeavySegmentsData,
  type RouteComparisonData,
  type RouteTrendData,
} from "@/lib/hooks";
import { useV4Track, useV4Events, usePeriodStats, useSpeedRecord, type PeriodAggregate } from "@/lib/v4-hooks";
import { useTrips } from "@/lib/trip-hooks";
// v2.38.2 · F75: ?screen= при запуске (PWA-ярлык «Все поездки» → /m?screen=trips)
import { useLaunchScreen } from "@/hooks/use-launch-screen";
import type { TrackResponse, EventsResponse } from "@/lib/api-client";
import { bindTips } from "./use-v4-tipbox";
import { SESSIONS_LIST_QUERY } from "./telematika-layout";
import { BulletChart } from "./widgets/bullet-chart";

// ——— v2.39.0 (§A5, docs/OPTIMIZATION-PROPOSAL.md): фронтенд-скорость ———
// Тяжёлые секции (спидограмма/карта/G-G — сотни SVG-точек и тайлов) получают
// content-visibility:auto + contain-intrinsic-size: вне вьюпорта браузер
// пропускает layout/paint (INP/LCP ↓ на мобильных). Значение 380px — рост
// секции с картой; auto-префикс запоминает фактический размер после рендера,
// скроллбар не прыгает.
const HEAVY_SECTION_CV_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 380px",
};

// v2.10.0 R2: Leaflet MapTrack — dynamic import с ssr: false (Leaflet требует window).
const V4MapTrack = dynamic(
  () => import("./widgets/map-track").then((m) => m.V4MapTrack),
  {
    ssr: false,
    loading: () => (
      <div
        style={{
          height: 380,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--muted)",
          fontSize: 12,
          background: "var(--bg)",
        }}
      >
        Загрузка карты…
      </div>
    ),
  }
);

interface Props {
  period: PeriodKey;
  sessionId: string | null;
}

// v2.43.0 (CR-L, порт telemat-fix-a1): выбор ПОЕЗДКИ в dropdown «Аналитики» —
// id вида "t:<tripId>" (псевдо-запись из /api/trips). Агрегат по sessionIds
// поездки считается тем же механизмом, что период-агрегат.
function isTripSelection(sessionId: string | null): boolean {
  return typeof sessionId === "string" && sessionId.startsWith("t:");
}

// «ДД МЕС ЧЧ:ММ» — заголовок карточки агрегата при выбранной поездке (R6).
function fmtTripSpanLabel(startTime: string): string {
  try {
    const d = new Date(startTime);
    const dd = String(d.getDate()).padStart(2, "0");
    const mo = fmtMonthShort(d.getMonth());
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${dd} ${mo} ${hh}:${mm}`;
  } catch {
    return String(startTime);
  }
}

export function AnalyticsView({ period, sessionId }: Props) {
  // v2.10.0 R1+R2 + v2.10.1: live API hooks для ВСЕХ 11 блоков.
  // 01 KPI, 02 Score, 03 Speed, 04 PlanFact, 05 Map, 06 Behavior, 07 Traffic,
  // 08 Geo, 09 Heavy, 10 Routes, 11 Quality — все используют live API.
  // v2.43.0 (CR-L): в режиме выбранной поездки одиночные запросы записи
  // отключены — агрегат по sessionIds поездки питает все блоки.
  const tripMode = isTripSelection(sessionId);
  const singleId = tripMode ? null : sessionId;
  const stats = useSessionStats(singleId);
  const track = useV4Track(singleId);
  const events = useV4Events(singleId);
  const comparison = useRouteComparison(singleId); // v2.10.1: для блока 04
  // v2.12.0 (D-8): блоки 09/10 уважают выбранный период (?period= на сервере)
  const groups = useRouteGroups(period);
  const heavy = useHeavySegments(period);
  // v2.11.0 (U-13): источник записи (deviceName/deviceId) — из общего кэша
  // сессий без лишнего запроса.
  // v2.38.2 · F83 (кодревью): раньше {limit:50} ≠ layout-ному
  // {limit:50, minPoints:10} — комментарий про «тот же queryKey» был ложным:
  // два параллельных GET /api/sessions и два независимых 30с-поллинга.
  // Теперь общий SESSIONS_LIST_QUERY — один запрос/поллинг с layout и app-root.
  // Побочный эффект фильтра блипов: у записи <10 точек (не выбрать из dropdown)
  // источник покажет «сессия» вместо deviceName — равноценный fallback.
  const sessions = useSessions(SESSIONS_LIST_QUERY);

  // v2.10.2: период-режим — метрики по ВСЕМ поездкам выбранного периода.
  // Активен, когда конкретная поездка не выбрана (клик по period-pill) ИЛИ
  // выбрана поездка из dropdown ("t:<tripId>") — тогда агрегат по ЕЁ
  // sessionIds (v2.43.0 CR-L: синхрон со вкладкой «Поездки» — куски-фрагменты
  // записи больше не появляются в «Аналитике» отдельными карточками).
  // Выбор конкретной записи (обычный UUID) → только её данные (режим ниже).
  const periodAgg = usePeriodStats(period, sessionId);
  // v2.43.0 (CR-L): метаданные выбранной поездки — из общего кэша /api/trips
  // (тот же queryKey, что dropdown и вкладка «Поездки» — без лишнего запроса).
  const tripsQ = useTrips({ limit: 50 });
  const selectedTrip = React.useMemo(() => {
    if (!tripMode || !sessionId) return null;
    const tid = sessionId.slice(2);
    return tripsQ.data?.trips.find((t) => t.id === tid) ?? null;
  }, [tripMode, sessionId, tripsQ.data]);
  // v2.13.0 (Ф1): §4.5 MaxSpeedAllTime — один запрос на приложение (кэш 5 мин)
  const speedRecord = useSpeedRecord();
  const record = speedRecord.data
    ? { kmh: speedRecord.data.maxSpeedAllTimeKmh, date: speedRecord.data.date }
    : undefined;

  // v2.38.2 · F75: чтение ?screen= на маунте дефолтной вкладки — переключает
  // раздел штатным Alt-N keydown-роутером telematika-layout (гварды ролей те же).
  useLaunchScreen();

  const rootRef = React.useRef<HTMLDivElement>(null);

  // v2.38.2 · F88 (кодревью): bindTips после КАЖДОГО рендера → один скан при
  // монтировании + MutationObserver на поддереве (добавление узлов / появление
  // data-tip): блоков с data-tip здесь десятки, а рендеров — на каждый keystroke
  // и каждое прилётие данных. Поведение идентично (bindTips идемпотентен,
  // новые элементы биндятся в тот же момент); атрибуты tabindex/role, которые
  // пишет сам bindTips, не входят в attributeFilter — циклов нет.
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    bindTips(root);
    const mo = new MutationObserver((muts) => {
      if (muts.some((m) => m.addedNodes.length > 0)) bindTips(root);
    });
    mo.observe(root, { childList: true, subtree: true, attributeFilter: ["data-tip"] });
    return () => mo.disconnect();
  }, []);

  // === Период-режим / режим выбранной поездки: метрики по агрегату ===
  if (!sessionId || tripMode) {
    const agg = periodAgg.data;

    if (periodAgg.isLoading) {
      return (
        <div ref={rootRef}>
          <div className="card" style={{ padding: "28px 20px", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            {tripMode
              ? "Считаем метрики поездки…"
              : `Считаем метрики за период «${PERIOD_LABELS[period]}»…`}
          </div>
        </div>
      );
    }

    if (periodAgg.isError) {
      return (
        <div ref={rootRef}>
          <div className="card" style={{ padding: "28px 20px", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            {tripMode
              ? "Не удалось загрузить метрики поездки. Обновите страницу или нажмите ⟳ в панели сверху."
              : "Не удалось загрузить метрики за период. Обновите страницу или нажмите ⟳ в панели сверху."}
          </div>
          <HeavySegmentsBlock data={heavy.data} isLoading={heavy.isLoading} />
          <RoutesBlock groups={groups.data} />
        </div>
      );
    }

    if (!agg || agg.trips === 0) {
      return (
        <div ref={rootRef}>
          <div className="card" style={{ padding: "28px 20px", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            {tripMode
              ? "Поездка ещё собирается: записей с посчитанными метриками нет. Обновите страницу или нажмите ⟳ в панели сверху."
              : `За период «${PERIOD_LABELS[period]}» поездок нет.`}
            {!tripMode && (
              <>
                <br />
                {/* v2.43.0 (CR-L): dropdown листает ПОЕЗДКИ — слово «запись» здесь больше не встречается */}
                Выберите другой период или конкретную поездку в фильтре «Все поездки · период».
              </>
            )}
          </div>
          <HeavySegmentsBlock data={heavy.data} isLoading={heavy.isLoading} />
          <RoutesBlock groups={groups.data} />
        </div>
      );
    }

    // Блоки 01–08 и 11 — агрегат периода/поездки; 09/10 — агрегаты по routeHash-группам.
    return (
      <div ref={rootRef}>
        <PeriodHeader agg={agg} period={period} tripSelectedAt={selectedTrip?.spanStart ?? null} />
        <KpiBlock stats={agg.stats} period={period} record={record} aggregated />
        <DrivingScoreBlock stats={agg.stats} events={agg.events} aggregated />
        <SpeedProfileBlock stats={agg.stats} aggregated />
        <PlanFactBlock stats={agg.stats} comparison={null} aggregated />
        <MapBlock track={agg.track} isLoading={false} isError={false} aggregated />
        <BehaviorBlock events={agg.events} stats={agg.stats} aggregated />
        <TrafficBlock stats={agg.stats} aggregated />
        <GeoBlock stats={agg.stats} aggregated />
        <HeavySegmentsBlock data={heavy.data} isLoading={heavy.isLoading} />
        <RoutesBlock groups={groups.data} />
        <DataQualityBlock stats={agg.stats} aggregated />
      </div>
    );
  }

  // === Режим конкретной поездки: данные только по ней ===
  // v2.11.0 (U-6): ошибка загрузки статистики — раньше вечное «загрузка…»;
  // теперь карточка ошибки, зеркальная период-режиму.
  if (stats.isError) {
    return (
      <div ref={rootRef}>
        <div className="card" style={{ padding: "28px 20px", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
          Не удалось загрузить статистику поездки. Обновите страницу или нажмите ⟳ в панели сверху.
        </div>
        <HeavySegmentsBlock data={heavy.data} isLoading={heavy.isLoading} />
        <RoutesBlock groups={groups.data} />
      </div>
    );
  }

  // U-13: источник записи — deviceName || deviceId из кэша списка сессий.
  const sessionMeta = sessionId
    ? (sessions.data?.sessions.find((s) => s.id === sessionId) ?? null)
    : null;
  const sessionSource = sessionMeta
    ? sessionMeta.deviceName || sessionMeta.deviceId || "сессия"
    : "сессия";

  return (
    <div ref={rootRef}>
      <SessionHeader
        stats={stats.data}
        period={period}
        source={sessionSource}
        endLat={sessionMeta?.endLat ?? null}
        endLon={sessionMeta?.endLon ?? null}
      />
      <KpiBlock stats={stats.data} period={period} record={record} />
      <DrivingScoreBlock stats={stats.data} events={events.data} />
      <SpeedProfileBlock stats={stats.data} />
      <PlanFactBlock stats={stats.data} comparison={comparison.data} />
      <MapBlock track={track.data} isLoading={track.isLoading} isError={track.isError} />
      <BehaviorBlock events={events.data} stats={stats.data} />
      <TrafficBlock stats={stats.data} />
      <GeoBlock stats={stats.data} />
      <HeavySegmentsBlock data={heavy.data} isLoading={heavy.isLoading} />
      <RoutesBlock groups={groups.data} />
      <DataQualityBlock stats={stats.data} />
    </div>
  );
}

// Подписи периодов (совпадают с PERIOD_LIST в telematika-layout).
// v2.12.0: «Месяц» удалён — 4 периода: Сегодня / 7 дней / 30 дней / Всё время.
const PERIOD_LABELS: Record<PeriodKey, string> = {
  today: "Сегодня",
  week: "7 дней",
  d30: "30 дней",
  all: "Всё время",
};

// Шапка периода (период-режим, v2.10.2): N поездок + диапазон дат + сводный таймлайн.
// v2.43.0 (CR-L, R5/R6): режим выбранной поездки — ярлык «поездка», заголовок
// «ДД МЕС ЧЧ:ММ» вместо названия периода, счётчик «1 поездка · N записей».
function PeriodHeader({
  agg,
  period,
  tripSelectedAt,
}: {
  agg: PeriodAggregate;
  period: PeriodKey;
  tripSelectedAt?: string | null;
}) {
  const tripTitle = tripSelectedAt ? fmtTripSpanLabel(tripSelectedAt) : null;
  const totalMin = secToMin(agg.stats.duration);
  // FIX-C1: «в поездках» — Σ активных длительностей (§4.11), а не Σ MovingTime:
  // светофоры и пробки внутри поездок — часть поездки, а не «не-поездка».
  const activeMin = secToMin(
    agg.stats.methodology?.activeTrip?.hasActiveTrip
      ? agg.stats.methodology.activeTrip.activeDuration
      : agg.stats.movingTime
  );
  const idleMin = secToMin(agg.stats.idleTime);
  const moveMin = secToMin(agg.stats.movingTime);
  const gapSec = agg.stats.gapTime ?? 0;
  const total = Math.max(1, agg.stats.duration || 1);
  const movePct = ((agg.stats.movingTime ?? 0) / total) * 100;
  const idlePct = ((agg.stats.idleTime ?? 0) / total) * 100;
  const gapPct = Math.max(0.1, (gapSec / total) * 100);

  const d1 = new Date(agg.rangeStart);
  const d2 = new Date(agg.rangeEnd);
  const fmt = (d: Date) =>
    d.toLocaleDateString("ru-RU", { day: "2-digit", month: "short" });

  const tripsWord =
    agg.trips % 10 === 1 && agg.trips % 100 !== 11
      ? "поездка"
      : [2, 3, 4].includes(agg.trips % 10) && ![12, 13, 14].includes(agg.trips % 100)
        ? "поездки"
        : "поездок";
  // v2.26.0 (ТЗ §11): «N поездок · M записей» — поездки = серверные Trip
  // (раньше — число записей: 3 куска одной поездки считались «3 поездками»)
  const sessionsWord =
    agg.sessionsCount % 10 === 1 && agg.sessionsCount % 100 !== 11
      ? "запись"
      : [2, 3, 4].includes(agg.sessionsCount % 10) && ![12, 13, 14].includes(agg.sessionsCount % 100)
        ? "записи"
        : "записей";

  return (
    <div className="session">
      <div className="session-top">
        <span className="s-lab">{tripTitle ? "поездка" : "период"}</span>
        <b>
          {tripTitle ?? PERIOD_LABELS[period]} · {fmt(d1)}–{fmt(d2)}
        </b>
        <span>
          {fmtNumber(agg.trips)} {tripsWord}
          {agg.sessionsCount > agg.trips ? (
            <span className="muted">
              {" "}· {fmtNumber(agg.sessionsCount)} {sessionsWord}
            </span>
          ) : null}
        </span>
        <span className="muted">
          · всего <b>{fmtDurMin(totalMin)}</b> · в поездках <b>{fmtDurMin(activeMin)}</b> ·{" "}
          {fmtNumber(agg.stats.pointCount)} {pluralRu(agg.stats.pointCount, ["точка", "точки", "точек"])}
        </span>
      </div>
      <div className="mline">
        <i
          className="ml-move"
          style={{ width: `${movePct}%` }}
          data-tip={`В движении | ${fmtNumber(moveMin)} мин за весь период`}
        />
        <i
          className="ml-idle"
          style={{ width: `${idlePct}%` }}
          data-tip={`На стоянках | ${fmtNumber(idleMin)} мин за весь период`}
        />
        <i
          className="ml-gap"
          style={{ width: `${gapPct}%`, minWidth: gapSec > 0 ? "3px" : "0" }}
          data-tip={`Без сигнала GPS | ${fmtSecFull(gapSec)} за период — паузы в данных длиннее 30 секунд`}
        />
      </div>
      <div className="mline-cap">
        <span>
          <i className="ml-move" style={{ background: "var(--plum)" }} />
          движение · {fmtNumber(moveMin)} мин
        </span>
        <span>
          <i style={{ background: "#DCC9D3" }} />
          стоянки · {fmtNumber(idleMin)} мин
        </span>
        <span>
          <i style={{ background: "repeating-linear-gradient(90deg,#C99A2E 0 3px,#F3E3C9 3px 6px)" }} />
          разрывы · {fmtSecShort(gapSec)}
        </span>
      </div>
    </div>
  );
}

// === Helpers для конвертации единиц ===
// v2.38.2 · F82 (кодревью): локальные fmtNum/fmtInt удалены — вместо них
// канонические fmtNum/fmtNumber из lib/format.ts (Intl ru-RU: та же
// десятичная запятая, плюс разделители тысяч «15 148» по v2.12.0 D-1 —
// локальные версии ≥1000 выводили без группировки).
// v2.34.0: штрафы EcoScore — в % шкалы (0–100), а не «баллах»: «−14,8%",
// как в подписи плашки «до 45 / 30 / 25 %» (ТЗ владельца, п.4).
// v2.38.2 · F82: тело — на общем fmtNum.
function fmtPctRu(p: number): string {
  if (!Number.isFinite(p)) return "—";
  if (Math.abs(p) < 0.05) return "0%";
  return `${p < 0 ? "−" : "+"}${fmtNum(Math.abs(p))}%`;
}
function msToKmh(ms: number | null | undefined): number | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  return ms * 3.6;
}
function secToMin(sec: number | null | undefined): number {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return 0;
  return sec / 60;
}

// === Блок 1: Шапка сессии + таймлайн ===
function SessionHeader({
  stats,
  period,
  source,
  endLat,
  endLon,
}: {
  stats: SessionStats | null | undefined;
  period: PeriodKey;
  // v2.11.0 (U-13): источник записи — deviceName/deviceId из списка сессий
  // (раньше был захардкожен «SensorLogger», что неверно для CSV/ZIP-импорта).
  source?: string;
  // v2.12.0 (Q3): координаты финиша — для адресной идентификации поездки
  endLat?: number | null;
  endLon?: number | null;
}) {
  // v2.12.0 (Q3): адрес конечной точки — идентификация поездки по месту
  // назначения (требование владельца). Кэш на сервере 30 дней.
  const dest = useReverseGeocode(endLat ?? null, endLon ?? null);
  const destShort = dest.data?.short ?? null;
  void period;
  if (!stats) {
    return (
      <div className="session">
        <div className="session-top">
          {/* v2.31.0 (MAJ-11): запись = Session; «поездка» — термин вкладки
              «Поездки» (серверные Trip, 15-мин склейка) */}
          <span className="s-lab">запись</span>
          <b>загрузка…</b>
          <span>{source ?? "сессия"}</span>
          <span className="muted">· ожидание данных статистики</span>
        </div>
      </div>
    );
  }
  const totalMin = secToMin(stats.duration);
  const moveMin = secToMin(stats.movingTime);
  // FIX-C1: «в поездке» — активная длительность (§4.11: включает светофоры/пробки
  // внутри поездки), а не MovingTime. Fallback — для legacy-ответов без activeTrip.
  const activeMin = secToMin(
    stats.methodology?.activeTrip?.hasActiveTrip
      ? stats.methodology.activeTrip.activeDuration
      : stats.movingTime
  );
  const idleMin = secToMin(stats.idleTime);
  const gapSec = stats.gapTime ?? 0;
  // v2.25.0 (П.3): мульти-поездочная запись — legs/длинные паузы
  const legCount = stats.methodology?.activeTrip?.legCount ?? 1;
  const longestStop = stats.methodology?.activeTrip?.longestInternalStopSec ?? 0;
  // Доли движения/стоянок/разрывов на таймлайне (0..100%)
  const total = Math.max(1, stats.duration || 1);
  const movePct = ((stats.movingTime ?? 0) / total) * 100;
  const idlePct = ((stats.idleTime ?? 0) / total) * 100;
  const gapPct = Math.max(0.1, (gapSec / total) * 100);

  // Format session date/label
  const sessionDate = new Date(stats.startTime);
  const dateStr = sessionDate.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "short",
  });
  const timeStr = sessionDate.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div className="session">
      <div className="session-top">
        <span className="s-lab">запись</span>
        <b>
          {dateStr} · {timeStr}
        </b>
        {/* v2.12.0 (Q3): идентификация по адресу финиша вместо имени устройства */}
        <span
          className={destShort ? "dest-addr" : undefined}
          title={dest.data?.address ?? undefined}
          data-tip={dest.data ? `Адрес конечной точки: ${dest.data.address}` : undefined}
        >
          {destShort
            ? `→ ${destShort}`
            : dest.isLoading
              ? "→ адрес финиша…"
              : (source ?? "сессия")}
        </span>
        <span className="muted">
          {/* v2.12.0 (округления): длительность — единый формат (мин/ч, секунды для коротких) */}
          {/* v2.25.0 (П.3): активная длительность = Σ legs; для мульти-поездочных */}
          {/* записей показываем число поездок и самую долгую паузу между ними */}
          · запись <b>{fmtDurMin(totalMin)}</b> · в поездке{" "}
          <b>{fmtDurMin(activeMin)}</b>
          {legCount && legCount > 1 ? (
            <span
              data-tip={`Одна запись — ${legCount} ${pluralRu(legCount, ["поездка", "поездки", "поездок"])} | Стоянка ${fmtDurMin(secToMin(longestStop))} между ними длинная — поездки считаются раздельно | Порог — 15 минут | В движении: ${fmtNumber(moveMin)} мин`}
            >
              {" "}· {legCount} {pluralRu(legCount, ["поездка", "поездки", "поездок"])} · пауза {fmtDurMin(secToMin(longestStop))}
            </span>
          ) : null}{" "}
          · {fmtNumber(stats.pointCount)} {pluralRu(stats.pointCount, ["точка", "точки", "точек"])}
        </span>
      </div>
      <div className="mline">
        <i
          className="ml-move"
          style={{ width: `${movePct}%` }}
          data-tip={`В движении | ${fmtNumber(moveMin)} мин — всё время в движении: старт — от 5 км/ч, остановка — ниже 2 км/ч`}
        />
        <i
          className="ml-idle"
          style={{ width: `${idlePct}%` }}
          data-tip={`На стоянках | ${fmtNumber(idleMin)} мин — скорость ниже 2 км/ч, включая паузы до старта и после финиша`}
        />
        <i
          className="ml-gap"
          style={{ width: `${gapPct}%`, minWidth: gapSec > 0 ? "3px" : "0" }}
          data-tip={`Без сигнала GPS | ${fmtNumber(stats.methodology?.gapCount ?? 0)} пауз суммарно ${fmtSecFull(gapSec)} — интервалы длиннее 30 секунд без данных`}
        />
      </div>
      <div className="mline-cap">
        <span>
          <i className="ml-move" style={{ background: "var(--plum)" }} />
          движение · {fmtNumber(moveMin)} мин
        </span>
        <span>
          <i style={{ background: "#DCC9D3" }} />
          стоянки · {fmtNumber(idleMin)} мин
        </span>
        <span>
          <i style={{ background: "repeating-linear-gradient(90deg,#C99A2E 0 3px,#F3E3C9 3px 6px)" }} />
          разрывы · {fmtSecShort(gapSec)}
        </span>
      </div>
    </div>
  );
}

// === Блок 01: Основные показатели (7 KPI) ===
function KpiBlock({
  stats,
  period,
  record,
  aggregated = false,
}: {
  stats: SessionStats | null | undefined;
  period: PeriodKey;
  // v2.13.0 (Ф1): §4.5 MaxSpeedAllTime из /api/stats/speed-record (кэш 5 мин)
  record?: { kmh: number | null; date: string | null } | undefined;
  aggregated?: boolean;
}) {
  // Compute KPI values from live stats.
  const dur = stats ? secToMin(stats.duration) : 0;
  const dist = stats ? stats.distance / 1000 : 0;
  // FIX-C1: средняя — из API (активная дистанция / активное время, §4.3+§4.11).
  // Раньше пересчитывалась локально как вся дистанция / вся длительность —
  // расходилась с карточкой сессии и занижалась стоянками-хвостами.
  // v2.31.0 (MIN-15б): avgSpeed=null (нет дистанции) — «—», а не «0,0 км/ч»
  const avgKmh = stats?.avgSpeed != null ? msToKmh(stats.avgSpeed) : null;
  const maxKmh = stats ? msToKmh(stats.maxSpeed) ?? 0 : 0;
  const moveMin = stats ? secToMin(stats.movingTime) : 0;
  const idleMin = stats ? secToMin(stats.idleTime) : 0;

  // Спарклайн-значения из speedProfile.v[] (последние 14 точек, км/ч).
  const sparkData = React.useMemo(() => {
    if (!stats?.speedProfile) return [];
    return stats.speedProfile
      .slice(-14)
      .map((p) => (p.v != null && p.v >= 0 ? p.v : 0));
  }, [stats]);

  // FIX-C1 (эргономика): хвосты записи — прямо в подзаголовке секции
  const at = stats?.methodology?.activeTrip;
  const tailsSec =
    at?.hasActiveTrip ? Math.max(0, at.preTripIdle + at.postTripIdle) : 0;

  // v2.13.0 (Ф1): §4.5 MaxSpeedAllTime — живое значение вместо захардкоженного «—».
  const recordKmh = record?.kmh;
  const recordDateLabel = record?.date
    ? new Date(record.date).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })
    : null;

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">01</span>
        <span className="sec-title">Основные показатели</span>
        <span className="sec-sub">
          {stats
            ? aggregated
              ? `${fmtNumber(stats.pointCount)} ${pluralRu(stats.pointCount, ["точка", "точки", "точек"])} · все поездки периода${at?.hasActiveTrip ? ` · активных ${fmtDurMin(secToMin(at.activeDuration))}` : ""}`
              : `${fmtNumber(stats.pointCount)} ${pluralRu(stats.pointCount, ["точка", "точки", "точек"])} · запись ${fmtDurMin(dur)}${tailsSec > 30 ? ` · хвосты ${fmtDurMin(secToMin(tailsSec))} вне аналитики` : ""}`
            : "загрузка статистики…"}
        </span>
      </div>
      <div className="kpi-grid">
        <KpiCard
          label="Длительность"
          tip={`Длительность записи | От первой до последней точки, включая остановки | Путь и скорость ниже считаются только по времени в поездке`}
          value={stats ? fmtDurMin(dur) : "—"}
          unit=""
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#8E2D4E"
        />
        <KpiCard
          label="Дистанция"
          tip={`Пройденный путь | Считается только по времени движения — стоянки не учитываются | Погрешность GPS накапливается: точность ±1–3%`}
          value={stats ? fmtNum(dist, 1) : "—"}
          unit="км"
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#8E2D4E"
        />
        <KpiCard
          label="Средняя скорость"
          tip="Средняя скорость | Путь, поделённый на время в поездке | Больше — лучше"
          value={avgKmh != null ? fmtNum(avgKmh, 1) : "—"}
          unit="км/ч"
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#7B4B9E"
        />
        <KpiCard
          label="Макс. скорость"
          tip="Максимальная скорость | Самый высокий момент за поездку; ошибки GPS отфильтрованы | До 60 км/ч — норма · 60–100 — внимание · выше 100 — очень резко"
          value={stats ? fmtNum(maxKmh, 1) : "—"}
          unit="км/ч"
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#D93A3A"
          variant="k-red"
        />
        <KpiCard
          label="Рекорд скорости"
          tip={`Ваш рекорд скорости за всё время | Сравните с максимумом выбранного периода слева${recordDateLabel ? ` | Установлен ${recordDateLabel}` : ""}`}
          value={recordKmh != null ? fmtNum(recordKmh, 1) : "—"}
          unit="км/ч"
          trend={[recordDateLabel ?? "—", "neu"]}
          sparkData={sparkData}
          color="#7B4B9E"
          variant="k-violet"
        />
        <KpiCard
          label="В движении"
          tip="Время в движении | Всё время в движении: старт — от 5 км/ч, остановка — ниже 2 км/ч | Движение + стоянки + разрывы = длительность записи"
          value={stats ? fmtDurMin(moveMin) : "—"}
          unit=""
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#8E2D4E"
          variant="k-plum"
        />
        <KpiCard
          label="Время стоянок"
          tip="Время стоянок | Всё время со скоростью ниже 2 км/ч: светофоры, ожидание, парковка | Меньше — лучше"
          value={stats ? fmtDurMin(idleMin) : "—"}
          unit=""
          trend={["—", "neu"]}
          sparkData={sparkData}
          color="#B47516"
        />
      </div>
    </section>
  );
}

function KpiCard({
  label,
  tip,
  value,
  unit,
  trend,
  sparkData,
  color,
  variant,
}: {
  label: string;
  tip: string;
  value: string;
  unit: string;
  trend: [string, "up" | "down" | "neu"];
  sparkData: number[];
  color: string;
  variant?: "k-red" | "k-violet" | "k-plum";
}) {
  return (
    <div className={`kpi ${variant ?? ""}`}>
      <div className="label">
        <span data-tip={tip}>{label}</span>
      </div>
      <div className="val">
        {value} <span className="unit">{unit}</span>
      </div>
      <span className={`trend ${trend[1]}`}>{trend[0]}</span>
      <Sparkline data={sparkData} color={color} />
    </div>
  );
}

function Sparkline({ data, color }: { data: number[]; color: string }) {
  // v2.10.0 R1: sparkline from real speedProfile data (last 14 points).
  // v2.38.2 · F81: пока данных нет (загрузка / пустой speedProfile) — честный
  // плейсхолдер «нет динамики» (пунктирная базовая линия в muted-цвете), а НЕ
  // seeded-случайная ломаная (mulberry32): псевдодинамика выдавала себя за
  // реальные измерения и была одинаковой во всех 7 KPI-карточках.
  const pts = React.useMemo(() => {
    if (!data || data.length < 2) return [];
    const mn = Math.min(...data);
    const mx = Math.max(...data);
    const rg = mx - mn + 0.001;
    return data.map((p, i) => {
      const x = 2 + i * (96 / (data.length - 1));
      const y = 24 - ((p - mn) / rg) * 18 - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
  }, [data]);

  // Нет реальных точек → пустое состояние (svg сохранён: слот спарклайна в
  // макете KPI-карточки остаётся на месте, но не изображает динамику).
  if (pts.length === 0) {
    return (
      <svg className="spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
        <line
          x1="2"
          y1="13"
          x2="98"
          y2="13"
          opacity="0.4"
          style={{ stroke: "var(--muted)", strokeWidth: 1, strokeDasharray: "2 4" }}
        />
      </svg>
    );
  }

  const last = pts[pts.length - 1].split(",");
  return (
    <svg className="spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.6" opacity="0.85" />
      <circle cx={last[0]} cy={last[1]} r="2" fill={color} />
    </svg>
  );
}

// === Блок 02: Оценка вождения — ДВА gauge-виджета ===
function DrivingScoreBlock({
  stats,
  events,
  aggregated = false,
}: {
  stats: SessionStats | null | undefined;
  events: EventsResponse | null | undefined;
  aggregated?: boolean;
}) {
  void aggregated; // v2.13.0 (Ф4): aggregated теперь используется (planTrips/planActualDurationSec) — строка оставлена как маркер режима
  // Canonical CAP value + breakdown from stats.methodology.ecoScore.
  // /stats endpoint computes EcoScore with corpus-calibrated baselines (median of
  // all sessions + 1.2x margin for small corpus per §7.3). Fallback to count-based
  // formula only when stats not available.
  // v2.31.0 (MAJ-5): счётчики резких событий — из methodology-конвейера
  // (§7.1/§7.2: смежные интервалы + медиана-3), как в бейдже вкладки «Поездки»;
  // events-сводка — только fallback. Раньше блок 02 и бейдж «Поездок» считали
  // разными конвейерами и расходились в цифрах на одном экране.
  const hb = stats?.methodology?.harshBrakingCount ?? events?.summary?.harshBraking ?? 0;
  const ha = stats?.methodology?.harshAccelCount ?? events?.summary?.harshAcceleration ?? 0;
  const mn = events?.summary?.maneuvers ?? 0;
  const ecoBreakdown = stats?.methodology?.ecoScore?.breakdown;
  // Simplify baseline version label for UI (was "corpus-median-8-margin1.2").
  const rawBaselineVersion = stats?.methodology?.ecoScore?.baselineVersion ?? "default";
  const baselineVersion = rawBaselineVersion.startsWith("corpus-median-")
    ? "корпус-медиана"
    : rawBaselineVersion === "default"
      ? "базовый"
      : rawBaselineVersion;

  const qualityValue = stats?.methodology?.sessionReliability?.value;
  const qualitySufficient = qualityValue != null && Number.isFinite(qualityValue) && qualityValue >= 0.6;
  const canonicalScore = stats?.methodology?.ecoScore?.value;
  const ecoScore = qualitySufficient && canonicalScore != null && Number.isFinite(canonicalScore)
    ? Math.max(0, Math.min(100, Math.round(canonicalScore))) : null;
  // Missing/low-confidence measurements must never turn into a fabricated
  // count-based score or the old hardcoded "70".
  const z = ecoScore == null ? { cls: "c-amber", band: "недостаточно достоверных данных" } : ecoZone(ecoScore);

  // v2.10.0 R6.1: canonical breakdown from stats.methodology.ecoScore.breakdown
  // (brakingPenalty / accelPenalty / jerkPenalty — already in 0..1 range from penalty formula).
  // Each component's "score cost" = penalty × weight (45 / 30 / 25 per §7.3).
  // v2.12.0 (D-3): fallback-формулы и canonical-значения ограничены весом
  // компонента (45/30/25) — раньше «манёвры×0.3» давали «−66,6 балла» при
  // шкале компонента в 25. Canonical clamp 0..1 — защита от битых ответов.
  const clampPenalty = (canonical: number | null | undefined, fallback: number, max: number): number => {
    const raw = canonical != null && Number.isFinite(canonical)
      ? Math.max(0, Math.min(1, canonical)) * max
      : Math.min(max, fallback);
    return Math.round(raw * 10) / 10;
  };
  const canonicalBrakingPenalty = ecoBreakdown?.brakingPenalty;
  const canonicalAccelPenalty = ecoBreakdown?.accelPenalty;
  const canonicalJerkPenalty = ecoBreakdown?.jerkPenalty;
  const brakingPenalty = clampPenalty(canonicalBrakingPenalty, hb * 4.8, 45);
  const accelPenalty = clampPenalty(canonicalAccelPenalty, ha * 2.8, 30);
  const jerkPenalty = clampPenalty(canonicalJerkPenalty, mn * 0.3, 25);

  // barPct: share of max weight (45 / 30 / 25 per methodology §7.3).
  const brakingBarPct = Math.min(100, (brakingPenalty / 45) * 100);
  const accelBarPct = Math.min(100, (accelPenalty / 30) * 100);
  const jerkBarPct = Math.min(100, (jerkPenalty / 25) * 100);

  // Efficiency (TimeSavingIndex) = (duration - planDurationSec) / 60 → min/trip.
  const planDurationSec = stats?.route?.planDurationSec;
  // FIX-C2: факт = ActiveDuration (§6.2) — подпись строки «активной поездки» теперь
  // соответствует расчёту; стоянка-хвост до старта не занижает экономию к плану.
  // v2.31.0 (MAJ-4): в период-режиме факт = Σ активных только записей с СОПОСТАВИМЫМ
  // планом (route.planActualDurationSec из агрегата) — числитель и знаменатель
  // одной популяции, записи без плана не завышают «+N мин/поездку».
  const activeTrip = stats?.methodology?.activeTrip;
  const actualDuration =
    aggregated && stats?.route?.planActualDurationSec != null && stats.route.planActualDurationSec > 0
      ? stats.route.planActualDurationSec
      : activeTrip?.hasActiveTrip && activeTrip.activeDuration > 0
        ? activeTrip.activeDuration
        : stats?.duration;
  // v2.13.0 (Ф4): §6.3 TimeSavingIndex — среднее НА ПОЕЗДКУ. В период-режиме делим
  // на число записей с планом (planTripCount из агрегата; нулевые планы 2ГИС не
  // считаются). Раньше подпись «мин/поездку» показывала НЕДЕЛЁННУЮ сумму (−39,7).
  // v2.25.0 (П.5): план не сопоставим с записью (покрытие < 50% дистанции) →
  // сравнение недоступно: «—» и «план не сопоставим», без «+558,7 мин/поездку».
  const planNotComparable = stats?.route?.planComparable === false;
  const routeRatio = stats?.route?.planDistanceM != null && stats.distance > 0 ? stats.route.planDistanceM / stats.distance : NaN;
  const hasPlan = qualitySufficient && stats?.route?.trafficFetched === true &&
    Number.isFinite(routeRatio) && routeRatio >= 0.8 && routeRatio <= 1.25 &&
    planDurationSec != null && planDurationSec > 0 && !planNotComparable;
  const planCoveragePct =
    stats?.route?.planCoverage != null ? Math.round(stats.route.planCoverage * 100) : null;
  const planTrips = aggregated && stats?.route?.planTripCount && stats.route.planTripCount > 0 ? stats.route.planTripCount : 1;
  const eff = React.useMemo(() => {
    if (hasPlan && actualDuration != null) {
      return (actualDuration - (planDurationSec as number)) / 60 / planTrips;
    }
    // No plan — neutral efficiency.
    return 0;
  }, [hasPlan, planDurationSec, actualDuration, planTrips]);
  // Суммарное отклонение за период — для строки «отклонение (всего)» в rows.
  const effTotalMin = hasPlan && actualDuration != null ? (actualDuration - (planDurationSec as number)) / 60 : null;

  const ez = effZone(eff);
  // v2.21.0: цвет полосы-меры bullet — CSS-переменные (авто-инверсия в тёмной теме)
  const effMeasureColor = !hasPlan
    ? "var(--amber)"
    : eff <= -1
      ? "var(--plum)"
      : eff >= 1
        ? "var(--red)"
        : "var(--amber)";
  // v2.12.0 (D-5): нет плана — «—» и нейтральная подпись (раньше «−0,0 мин/поездку»
  // при план/факт «—» выглядело как нулевая экономия)
  // v2.25.0 (П.5): не сопоставимый план — отдельная подпись с покрытием
  const effBigValue = hasPlan
    ? `${eff > 0 ? "+" : "−"}${fmtNum(Math.abs(eff))}`
    : "—";
  // v2.34.0 (ТЗ владельца, п.5): бейдж плашки — отклонение в % вместо словесной
  // зоны «экономия · ≤−1 мин» (минуты не читались). Источник — §6.3
  // DurationDeviation из API (период-агрегат — Σ/Σ сопоставимых записей),
  // локальный пересчёт — fallback. Стиль бейджа (score-band) не менялся.
  const effPct = React.useMemo(() => {
    if (!hasPlan) return null;
    if (stats?.route?.durationDeviationPct != null) return stats.route.durationDeviationPct;
    if (planDurationSec != null && planDurationSec > 0 && actualDuration != null) {
      return ((actualDuration - planDurationSec) / planDurationSec) * 100;
    }
    return null;
  }, [hasPlan, stats, planDurationSec, actualDuration]);
  const effBand = !qualitySufficient ? "низкая достоверность" : stats?.route?.trafficFetched !== true ? "нет прогноза с трафиком" : hasPlan
    ? effPct != null
      ? `${effPct > 0 ? "+" : "−"}${fmtNum(Math.abs(effPct))}%`
      : "нет данных о плане"
    : planNotComparable
      ? "план не сопоставим"
      : "нет данных о плане";
  const effCls = hasPlan ? ez.cls : "c-amber";
  // v2.25.0 (П.5): суффикс «мин/поездку» уместен только в период-агрегате;
  // на странице ОДНОЙ записи — просто «мин»
  const effUnit = hasPlan ? (aggregated ? "мин/поездку" : "мин") : "";

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">02</span>
        <span className="sec-title">Оценка вождения</span>
        <span className="sec-sub">
          {/* v2.12.0 (D-9): плюрализация «1 манёвр / 2 манёвра / 5 манёвров» */}
          {events ? `${fmtNumber(mn)} ${pluralRu(mn, ["манёвр", "манёвра", "манёвров"])} · ${fmtNumber(hb + ha)} ${pluralRu(hb + ha, ["резкий", "резких", "резких"])} · норма: ${baselineVersion}` : "загрузка событий…"}
        </span>
      </div>
      <div className="score-grid">
        {/* === Виджет 1: Плавность · EcoScore (v2.21.0: bullet chart; v2.34.0: значение
            в % «52%», зона «резко» разбита на две — «резко · 40–59» и
            «очень резко · ниже 40», ТЗ владельца) === */}
        <BulletChart
          title="Плавность · EcoScore"
          helpTip="Оценка плавности вождения: 0–100 | Балл снижается за резкие торможения (вес 45%), разгоны (30%) и рывки (25%) | Сравнение — с пригодными поездками этого пользователя | Зоны: 80+ плавно · 60–79 умеренно · 40–59 резко · ниже 40 очень резко"
          bigValue={ecoScore == null ? "—" : `${ecoScore}%`}
          bandText={z.band}
          bandCls={z.cls}
          min={0}
          max={100}
          ranges={[
            { from: 0, to: 40, color: "var(--danger-dim)", label: "очень резко · ниже 40" },
            { from: 40, to: 60, color: "var(--red-dim)", label: "резко · 40–59" },
            { from: 60, to: 80, color: "var(--amber-dim)", label: "умеренно · 60–79" },
            { from: 80, to: 100, color: "var(--plum-dim)", label: "плавно · 80+" },
          ]}
          measure={ecoScore == null ? null : {
            from: 0,
            to: ecoScore,
            color: z.cls === "c-plum" ? "var(--plum)" : z.cls === "c-amber" ? "var(--amber)" : "var(--red)",
            tip: `EcoScore: ${ecoScore}% · ориентир плавности 80%`,
          }}
          target={{ value: 80, tip: "Цель: 80% — порог «плавной» езды" }}
          ticks={[
            { value: 0, label: "0" },
            { value: 20, label: "20" },
            { value: 40, label: "40" },
            { value: 60, label: "60" },
            { value: 80, label: "80" },
            { value: 100, label: "100" },
          ]}
          note={
            <>
              {/* v2.34.0 (ТЗ владельца, п.3-4): дословный текст — «до 45/30/25 %»
                  (не «баллов») + пороги зон: «резко = ниже 60% · очень резко = ниже 40%»;
                  норма сравнения осталась в тултипе «?» заголовка */}
              Максимальный вклад категорий — 45 / 30 / 25 баллов (торможения / разгоны / рывки). Показатель описывает плавность, а не безопасность или расход топлива.
            </>
          }
          rows={ecoScore == null ? [] : [
            {
              label: "Торможения",
              tip: `Как энергично вы тормозите | Самый весомый вклад в оценку — 45%: резкое торможение опаснее всего (риск удара сзади) | Штраф: ${fmtPctRu(-brakingPenalty)}`,
              barPct: brakingBarPct,
              value: fmtPctRu(-brakingPenalty),
            },
            {
              label: "Разгоны",
              tip: `Как энергично вы разгоняетесь | Вклад в оценку — 30%: сильные разгоны повышают расход топлива | Штраф: ${fmtPctRu(-accelPenalty)}`,
              barPct: accelBarPct,
              value: fmtPctRu(-accelPenalty),
            },
            {
              label: "Рывки",
              tip: `Насколько «дёрганая» езда — как быстро меняется ускорение | Вклад в оценку — 25%: комфорт пассажиров | Штраф: ${fmtPctRu(-jerkPenalty)}`,
              barPct: jerkBarPct,
              value: fmtPctRu(-jerkPenalty),
            },
          ]}
        />

        {/* === Виджет 2: Эффективность · отклонение от плана (v2.21.0: bullet chart;
            v2.34.0: словесный бейдж «экономия · ≤−1 мин» заменён отклонением в %,
            большие минуты сохранены — шкала в минутах по ТЗ владельца, п.5-6) === */}
        <BulletChart
          title="Эффективность · отклонение от плана"
          helpTip="Насколько быстрее или медленнее плана вы проезжаете | Минус — приехали раньше плана, плюс — позже | Бейдж — отклонение в % (§6.3), большое число — в минутах | План — оценка 2ГИС того же маршрута с пробками на момент старта; берётся активная часть поездки без длительных стоянок"
          bigValue={effBigValue}
          bigValueSuffix={effUnit}
          bandText={effBand}
          bandCls={effCls}
          min={-5}
          max={5}
          ranges={[
            { from: -5, to: -1, color: "var(--plum-dim)", label: "раньше плана · ≤−1 мин" },
            { from: -1, to: 1, color: "var(--amber-dim)", label: "в пределах ±1 мин" },
            { from: 1, to: 5, color: "var(--red-dim)", label: "позже плана · ≥+1 мин" },
          ]}
          measure={
            hasPlan
              ? {
                  from: 0,
                  to: Math.max(-5, Math.min(5, eff)),
                  color: effMeasureColor,
                  tip: `Отклонение от плана: ${eff > 0 ? "+" : "−"}${fmtNum(Math.abs(eff))} мин/поездку`,
                }
              : null
          }
          target={{ value: 0, tip: "План: 0 мин отклонения — полное совпадение с планом маршрута" }}
          ticks={[
            { value: -5, label: "−5" },
            { value: -2.5, label: "−2,5" },
            { value: 0, label: "0" },
            { value: 2.5, label: "+2,5" },
            { value: 5, label: "+5" },
          ]}
          emptyHint={hasPlan ? undefined : planNotComparable ? `план не сопоставим с поездкой${planCoveragePct != null ? ` (покрытие ${planCoveragePct}%)` : ""}` : "план не рассчитан"}
          note={
            <>
              {/* v2.34.0 (ТЗ владельца, п.6): дословная подпись под графиком;
                  прежнее пояснение механики bullet и агрегата снято —
                  «экономия/перерасход» ушли из плашки вместе с бейджем минут */}
              Шкала: в минутах за выбранные поездки. Стоянки перед началом и после окончания движения НЕ учитываются.
            </>
          }
          rows={[
            {
              label: stats?.route?.provider ? `план (${stats.route.provider})` : "план",
              tip: `План маршрута: ${stats?.route?.provider ?? "—"} · ${planDurationSec ? fmtDurMin(planDurationSec / 60) : "—"}`,
              barPct: planDurationSec && actualDuration ? Math.min(100, (planDurationSec / actualDuration) * 100) : 0,
              barColor: "var(--plum)",
              value: planDurationSec ? fmtDurMin(planDurationSec / 60) : "—",
              valueColor: "var(--plum)",
            },
            {
              label: "факт",
              tip: `Фактическая длительность активной поездки: ${fmtDurMin(secToMin(actualDuration))}`,
              barPct: 100,
              barColor: eff > 0 ? "var(--red)" : "var(--plum)",
              value: actualDuration ? fmtDurMin(secToMin(actualDuration)) : "—",
              valueColor: eff > 0 ? "var(--red)" : "var(--plum)",
            },
            {
              label: aggregated ? "отклонение (всего)" : "отклонение",
              tip: hasPlan
                ? aggregated
                  ? `Суммарное отклонение факта от плана за период: ${effTotalMin != null ? (effTotalMin > 0 ? "перерасход" : "экономия") + " " + fmtNum(Math.abs(effTotalMin)) + " мин" : "—"}; в среднем ${fmtNum(Math.abs(eff))} мин/поездку (${stats?.route?.durationDeviationPct ?? 0}%)`
                  : `Отклонение факта от плана: ${eff > 0 ? "перерасход" : "экономия"} ${fmtNum(Math.abs(eff))} мин (${stats?.route?.durationDeviationPct ?? 0}%)`
                : "План маршрута не рассчитан — отклонение недоступно",
              barPct: hasPlan ? Math.min(100, Math.abs(effTotalMin ?? eff) * 20) : 0,
              barColor: eff > 0 ? "var(--red)" : "var(--plum)",
              value: hasPlan ? `${effTotalMin != null ? (effTotalMin > 0 ? "+" : "−") + fmtNum(Math.abs(effTotalMin)) : effBigValue} мин` : "—",
              valueColor: hasPlan ? (eff > 0 ? "var(--red)" : "var(--plum)") : "var(--faint)",
            },
          ]}
        />
      </div>
    </section>
  );
}

// === Блок 03: Скоростной профиль ===
function SpeedProfileBlock({
  stats,
  aggregated = false,
}: {
  stats: SessionStats | null | undefined;
  aggregated?: boolean;
}) {
  // v2.12.0 (D-7): пока статистика в полёте — скелетон вместо фейковой
  // «равномерной» гистограммы (раньше [16,16,16,16,16,16] выглядело как данные)
  const isLoading = stats == null;

  // Compute 6 buckets from speedProfile.v[] (km/h).
  // Buckets: 0-20 / 20-40 / 40-60 / 60-80 / 80-100 / 100+
  // If speedProfile missing — try methodology.speedDistribution (6-element array from /stats).
  const buckets = React.useMemo(() => {
    if (stats?.methodology?.speedDistribution && stats.methodology.speedDistribution.length === 6) {
      return stats.methodology.speedDistribution.map((v) =>
        Math.round((Number(v) || 0) * 10) / 10
      );
    }
    if (!stats?.speedProfile || stats.speedProfile.length === 0) {
      // v2.12.0 (D-7): нет данных — нули, а НЕ фейковая равномерная раскладка.
      return [0, 0, 0, 0, 0, 0];
    }
    const counts = [0, 0, 0, 0, 0, 0];
    let total = 0;
    for (const p of stats.speedProfile) {
      if (p.v == null || p.v < 0) continue;
      if (p.st === 0) continue; // skip idle points
      if (p.v < 20) counts[0]++;
      else if (p.v < 40) counts[1]++;
      else if (p.v < 60) counts[2]++;
      else if (p.v < 80) counts[3]++;
      else if (p.v < 100) counts[4]++;
      else counts[5]++;
      total++;
    }
    if (total === 0) return [0, 0, 0, 0, 0, 0];
    return counts.map((c) => Math.round((c / total) * 1000) / 10);
  }, [stats]);

  // v2.31.0 (MAJ-6): 5 скоростных статов — из methodology-конвейера (§5.1–§5.6:
  // state machine, гейтинг по активной части, все активные точки), как в блоке 07.
  // Раньше блок 03 пересчитывал их по ≤240/≤720 сэмплам спидограммы (только
  // «движущиеся» сэмплы, st-флаг 2 км/ч) — одноимённые метрики на одном экране
  // (блок 03 и блок 07) давали разные числа. speedP50/speedStdDev — м/с → км/ч;
  // speedVariation (§5.6) — СЧЁТНИК перепадов |Δv|>10 км/ч за ≤10 с, а не std/mean.
  // v2.34.0 (ТЗ владельца): плитка «Перепады скорости» показывает не счётчик, а
  // σ в % — стандартное отклонение скорости к медианной (оба поля уже в payload
  // и в период-агрегате — правка только отображения; база — медиана, а не средняя:
  // робастна и не зеркалит «Равномерность» §7.6). Счётчик сохранён в подсказке.
  const sp = React.useMemo(() => {
    const m = stats?.methodology;
    const p50Kmh = msToKmh(m?.speedP50 ?? null);
    const stdKmh = msToKmh(m?.speedStdDev ?? null);
    const vrCount = m?.speedVariation;
    const jamSec = m?.timeInTraffic;
    const cruiseSec = m?.timeAtCruise;
    const at = m?.activeTrip;
    const activeSec =
      at?.hasActiveTrip && at.activeDuration > 0 ? at.activeDuration : (stats?.duration ?? 0);
    const sharePct = (sec: number | null) =>
      activeSec > 0 && sec != null ? Math.round((sec / activeSec) * 100) : 0;
    const cvPct =
      m?.speedStdDev != null && m?.speedP50 != null && (m?.speedP50 ?? 0) > 0
        ? Math.round((m.speedStdDev / m.speedP50) * 100)
        : null;
    return {
      p50: p50Kmh != null ? fmtNum(p50Kmh, 0) : "—",
      std: stdKmh != null ? fmtNum(stdKmh, 0) : "—",
      vr: vrCount != null ? fmtNumber(vrCount) : "—",
      cv: cvPct,
      jam: jamSec != null ? `${fmtNumber(jamSec / 60)} мин · ${sharePct(jamSec)}%` : "—",
      cruise: cruiseSec != null ? `${fmtNumber(cruiseSec / 60)} мин · ${sharePct(cruiseSec)}%` : "—",
    };
  }, [stats]);

  // Bucket percentages sum normalized to 100
  const totalPct = buckets.reduce((s, v) => s + v, 0) || 100;
  const normalizedBuckets = buckets.map((v) => Math.round((v / totalPct) * 1000) / 10);

  return (
    <section
      style={HEAVY_SECTION_CV_STYLE} /* v2.39.0 (§A5): тяжёлая секция — пропуск рендера вне вьюпорта */
    >
      <div className="sec-head">
        <span className="sec-num">03</span>
        <span className="sec-title">Скоростной профиль{aggregated ? " · все поездки" : ""}</span>
        <span className="sec-sub">
          {stats?.speedProfile
            ? `${fmtNumber(stats.speedProfile.length)} ${pluralRu(stats.speedProfile.length, ["точка", "точки", "точек"])}${aggregated ? " (все поездки периода)" : " активной части"} · ${sp.p50} км/ч медиана`
            : isLoading
              ? "загрузка скоростного профиля…"
              : "нет данных о скоростном профиле"}
        </span>
      </div>
      <div className="card" style={isLoading ? { opacity: 0.6 } : undefined}>
        {isLoading ? (
          // v2.12.0 (D-7): скелетон на время загрузки — серые блоки вместо
          // вводящей в заблуждение «наполненной» гистограммы и «—» в метриках
          <div aria-busy="true" aria-label="Загрузка скоростного профиля">
            <div className="spwrap">
              <div className="sp-bar" style={{ minHeight: 22 }}>
                {BUCKETS.map((_, i) => (
                  <i
                    key={i}
                    className={`s${i + 1}`}
                    style={{ width: `${100 / 6}%`, opacity: 0.3, filter: "grayscale(1)" }}
                  />
                ))}
              </div>
            </div>
            <div className="stats-grid">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="stat">
                  <div className="v" style={{ color: "var(--faint)", fontSize: 16 }}>···</div>
                  <div className="l">&nbsp;</div>
                </div>
              ))}
            </div>
          </div>
        ) : (
        <>
        <div className="spwrap">
          <div className="sp-pcts">
            {normalizedBuckets.map((v, i) => (
              <span key={i} style={{ width: `${v}%` }}>
                {v}
                <i>%</i>
              </span>
            ))}
          </div>
          <div className="sp-bar">
            {normalizedBuckets.map((v, i) => (
              <i
                key={i}
                className={`s${i + 1}`}
                style={{ width: `${v}%` }}
                data-tip={`${BUCKETS[i][0]} км/ч: ${v}% точек в движении | ${BUCKETS[i][1]}`}
              />
            ))}
          </div>
          <div className="sp-ticks">
            {BUCKETS.map((b, i) => (
              <span key={i} style={{ width: `${normalizedBuckets[i]}%` }}>
                <b>{b[0]}</b>
              </span>
            ))}
          </div>
        </div>
        <div className="stats-grid">
          <Stat
            value={`${sp.p50} км/ч`}
            tip="Медианная скорость | Половину времени в поездке вы ехали быстрее этого значения | Не искажается редкими ошибками GPS, в отличие от среднего"
            label="Медиана скорости"
          />
          <Stat
            value={`${sp.std} км/ч`}
            tip="Разброс скорости | Насколько скорость «прыгает» вверх-вниз | Меньше — ровнее езда"
            label="Разброс скорости"
          />
          {/* v2.31.0 (MAJ-6): §5.6 — счётчик перепадов, а не std/mean;
              v2.34.0: плитка показывает σ в % (ТЗ владельца), счётчик — в подсказке */}
          <Stat
            value={sp.cv != null ? `${sp.cv}%` : "—"}
            cls={sp.cv == null ? "c-faint" : sp.cv < 30 ? "c-plum" : sp.cv < 60 ? "c-amber" : "c-red"}
            tip={`Перепады скорости | Стандартное отклонение скорости (σ) в % от медианной скорости поездки | Насколько скорость «прыгает» относительно типичного уровня | Меньше — ровнее ритм | Перепадов >10 км/ч за короткое время: ${sp.vr}`}
            label="Перепады скорости"
          />
          <Stat
            value={sp.jam}
            cls="c-red"
            tip="Время в пробках | Движение со скоростью ниже 10 км/ч в поездке | Стоянки не учитываются"
            label="Время в пробках"
          />
          <Stat
            value={sp.cruise}
            cls="c-plum"
            tip="Крейсерский ход | Доля времени поездки на скорости выше 60 км/ч — загородные и магистральные участки"
            label="Крейсерский ход"
          />
        </div>
        </>
        )}
      </div>
    </section>
  );
}

function Stat({
  value,
  tip,
  label,
  cls,
}: {
  value: string;
  tip: string;
  label: string;
  cls?: string;
}) {
  return (
    <div className="stat">
      {/* v2.29.0 (MI-9): value — текст, не HTML (XSS-мина рядом с CR-1) */}
      <div className={`v ${cls ?? ""}`}>{value}</div>
      <div className="l">
        <span data-tip={tip}>{label}</span>
      </div>
    </div>
  );
}

// === Блок 04: План и факт · время (LIVE v2.10.1) ===
// Источники:
//   - stats.route.* из /api/sessions/[id]/stats (computePlanFact — уже считает plan/fact
//     и deviations на основе TrafficJob от 2ГИС/OSRM и haversine/40 baseline).
//   - route-comparison.stats из /api/sessions/[id]/route-comparison — сравнение с
//     routeHash-группой: rank, percentile, avg/best/worst/stdDev, trend.
function PlanFactBlock({
  stats,
  comparison,
  aggregated = false,
}: {
  stats: SessionStats | null | undefined;
  comparison: RouteComparisonData | null | undefined;
  aggregated?: boolean;
}) {
  void aggregated; // план/факт в период-режиме — суммы по всем поездкам
  // v2.10.1: useMemo ДОЛЖЕН быть до любого early return (rules-of-hooks).
  // Поэтому все производные значения — через optional chaining, а useMemo хранит
  // пустой массив если stats ещё не загружен.
  const route = stats?.route;
  // v2.13.0 (Ф4): FIX-C2 доведён до блока 04 — «факт» = ActiveDuration (§4.11),
  // как в gauge «Эффективность», в API computePlanFact и в tooltip §6.3, который
  // и раньше обещал «факт — активная поездка». Раньше hero «+105 мин» (полная
  // запись со стоянками) противоречил «−39,7 мин» (активная) на одном экране.
  // v2.31.0 (MAJ-4): в период-режиме факт = Σ активных только записей с
  // сопоставимым планом (route.planActualDurationSec) — популяции числителя
  // и знаменателя план-факта совпадают (§6.3).
  const pfActiveTrip = stats?.methodology?.activeTrip;
  const actualDurSec =
    aggregated && route?.planActualDurationSec != null && route.planActualDurationSec > 0
      ? route.planActualDurationSec
      : pfActiveTrip?.hasActiveTrip && pfActiveTrip.activeDuration > 0
        ? pfActiveTrip.activeDuration
        : (stats?.duration ?? 0);
  const planDurSec = route?.planDurationSec ?? null;
  // v2.25.0 (П.5): план не сопоставим (покрытие < 50% фактической дистанции) —
  // отклонения по времени/дистанции не показываем: «план не сопоставим с поездкой».
  const planNotComparable = route?.planComparable === false;
  const planCoveragePct =
    route?.planCoverage != null ? Math.round(route.planCoverage * 100) : null;
  let dtMin: number | null = null;
  if (planDurSec != null && planDurSec > 0 && !planNotComparable) {
    dtMin = (actualDurSec - planDurSec) / 60;
  } else if (!planNotComparable && route?.durationDeviationPct != null) {
    dtMin = (route.durationDeviationPct * actualDurSec) / 100 / 60;
  }
  const heroCls = dtMin == null ? "c-amber" : dtMin <= 0 ? "c-plum" : dtMin <= 2 ? "c-amber" : "c-red";
  const heroSign = dtMin == null ? "" : dtMin > 0 ? "+" : "−";
  const heroVal = dtMin == null ? "—" : fmtNum(Math.abs(dtMin), 0);
  const dtPct = planNotComparable
    ? null
    : route?.durationDeviationPct != null
      ? route.durationDeviationPct
      : planDurSec && planDurSec > 0
        ? Math.round(((actualDurSec - planDurSec) / planDurSec) * 1000) / 10
        : null;
  const heroChip = planNotComparable ? "chip-amber" : dtMin == null ? "chip-amber" : Math.abs(dtMin) <= Math.max(2, (planDurSec ?? actualDurSec) / 60 * 0.05) ? "chip-amber" : dtMin <= 0 ? "chip-plum" : "chip-red";
  const heroLabel = planNotComparable
    ? planCoveragePct != null
      ? `план покрывает ${planCoveragePct}%`
      : "план не сопоставим"
    : dtMin == null ? "нет плана" : Math.abs(dtMin) <= (planDurSec ?? actualDurSec) / 60 * 0.05 ? "в пределах ±5%" : dtMin <= 0 ? "экономия" : "перерасход";

  const distDevPct = !planNotComparable ? (route?.distanceDeviationPct ?? null) : null;
  const spdDevPct = !planNotComparable ? (route?.speedDeviationPct ?? null) : null;
  const timeLostSec = route?.timeLostToTrafficSec ?? 0;
  const timeLostMin = timeLostSec / 60;
  const provider = route?.provider;
  const trafficFetched = !!route?.trafficFetched;

  const cmpStats = comparison?.stats;
  const cmpVsAvgPct = comparison?.vsAvgPct ?? null;
  const cmpRank = comparison?.rank ?? null;
  const cmpGroupSize = comparison?.groupSize ?? 0;
  const cmpPercentile = comparison?.percentile ?? null;
  const cmpTrend = comparison?.trend;
  const trendWord = cmpTrend?.rating === "improving" ? "улучшающийся" : cmpTrend?.rating === "degrading" ? "ухудшающийся" : cmpTrend?.rating === "stable" ? "стабильный" : "недостаточно данных";
  const trendSlopeWord = cmpTrend?.slope == null ? "—" : (cmpTrend.slope > 0 ? "+" : cmpTrend.slope < 0 ? "−" : "±") + fmtNum(Math.abs(cmpTrend.slope), 2);

  const planSpeedKmh = planDurSec != null && route?.planDistanceM != null && planDurSec > 0
    ? (route.planDistanceM / planDurSec) * 3.6
    : 40;
  const segs = React.useMemo(() => {
    if (!stats?.speedProfile || stats.speedProfile.length === 0) return [];
    const buckets = [
      { name: "Городской поток", range: [0, 30] as [number, number], type: "0–30 км/ч" },
      { name: "Магистраль", range: [30, 60] as [number, number], type: "30–60 км/ч" },
      { name: "Шоссе", range: [60, 90] as [number, number], type: "60–90 км/ч" },
      { name: "Трасса", range: [90, 1000] as [number, number], type: "90+ км/ч" },
    ];
    const totals = buckets.map(() => ({ durSec: 0, distM: 0, count: 0, vMax: 0, vSum: 0 }));
    for (let i = 1; i < stats.speedProfile.length; i++) {
      const prev = stats.speedProfile[i - 1];
      const curr = stats.speedProfile[i];
      const dt = curr.t - prev.t;
      if (dt <= 0 || dt > 30) continue;
      if (curr.st === 0) continue;
      const v = curr.v ?? 0;
      const bi = buckets.findIndex((b) => v >= b.range[0] && v < b.range[1]);
      if (bi < 0) continue;
      const avgVms = ((prev.v ?? 0) + v) / 2 / 3.6;
      totals[bi].durSec += dt;
      totals[bi].distM += avgVms * dt;
      totals[bi].count++;
      totals[bi].vMax = Math.max(totals[bi].vMax, v);
      totals[bi].vSum += v;
    }
    return buckets.map((b, i) => ({
      name: b.name,
      type: b.type,
      factDurSec: totals[i].durSec,
      factDistM: totals[i].distM,
      // v2.10.1 fix: planDurSec = (dist_km / planSpeed_kmh) * 3600 — секунды.
      // Раньше здесь было * 3600 дважды — давало 3600× завышение.
      planDurSec: totals[i].distM > 0 && planSpeedKmh > 0 ? (totals[i].distM / 1000) / planSpeedKmh * 3600 : 0,
      planSpeedKmh: planSpeedKmh,
      factSpeedKmh: totals[i].durSec > 0 ? (totals[i].distM / totals[i].durSec) * 3.6 : 0,
      count: totals[i].count,
    })).filter((s) => s.count > 0);
  }, [stats, planSpeedKmh]);

  const maxSegDur = Math.max(1, ...segs.map((s) => Math.max(s.factDurSec, s.planDurSec)));

  // v2.10.1: early return ПОСЛЕ всех hooks (rules-of-hooks).
  if (!stats) {
    return (
      <section>
        <div className="sec-head">
          <span className="sec-num">04</span>
          <span className="sec-title">План и факт · время</span>
          <span className="sec-sub">загрузка…</span>
        </div>
      </section>
    );
  }

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">04</span>
        <span className="sec-title">План и факт · время</span>
        <span className="sec-sub">
          {provider ? `план: ${provider}` : "плана нет"}
          {trafficFetched ? " · трафик 2ГИС учтён" : " · трафик не получен"}
          {cmpGroupSize > 0 ? ` · сравнение с ${fmtNumber(cmpGroupSize)} ${pluralRu(cmpGroupSize, ["ваша поездка", "вашими поездками", "вашими поездками"])} по этому же маршруту` : ""}
        </span>
      </div>
      <div className="card">
        <div className="pf-hero">
          <div>
            <div className="pf-label">
              <span
                data-tip="Отклонение по времени | Разница «факт минус план» в минутах и процентах | План — оценка 2ГИС на момент старта поездки (с учётом пробок) | Минус — приехали раньше, плюс — опоздали"
              >
                Отклонение по времени
              </span>
              <span
                className="help"
                data-tip="Главный показатель пунктуальности | −4 мин — приехали раньше, +4 мин — опоздали | В пределах ±5% — норма"
              >
                ?
              </span>
            </div>
            <div className={`pf-val ${heroCls}`}>
              {heroSign}
              {heroVal} <span className="unit">мин</span>
            </div>
            <div className="pf-sub">
              {/* v2.13.0 (Ф5): 2 знака у процентов */}
              {/* v2.25.0 (П.5): несопоставимый план — честная подпись вместо «+21910%» */}
              {planNotComparable
                ? `план не сопоставим с поездкой${planCoveragePct != null ? ` — покрытие ${planCoveragePct}%` : ""}`
                : dtPct != null
                  ? `${fmtNum(dtPct, 2)}% к плану`
                  : "нет данных о плане"}{" "}
              <span className={`chip ${heroChip}`}>{heroLabel}</span>
            </div>
          </div>
          <div className="pf-side">
            <div className="pf-mini">
              <span
                data-tip={`Отклонение по дистанции | Проехали ${fmtDistKm(stats.distance)} против ${route?.planDistanceM ? fmtDistKm(route.planDistanceM) : "—"} по плану | Короче плана — слива, длиннее — алый`}
              >
                Откл. по дистанции
              </span>
              <b className={distDevPct == null ? "c-faint" : Math.abs(distDevPct) <= 2 ? "c-amber" : distDevPct > 0 ? "c-red" : "c-plum"}>
                {/* v2.13.0 (Ф5): 2 знака после запятой (владелец) — раньше сырой toString давал «-5,987384005838807%» */}
                {distDevPct == null ? "—" : `${distDevPct > 0 ? "+" : ""}${fmtNum(distDevPct, 2)}%`}
              </b>
            </div>
            <div className="pf-mini">
              <span
                data-tip="Отклонение по скорости | Ваша средняя против плановой на этом маршруте | Быстрее плана — слива, медленнее — алый"
              >
                Откл. по скорости
              </span>
              <b className={spdDevPct == null ? "c-faint" : Math.abs(spdDevPct) <= 2 ? "c-amber" : spdDevPct > 0 ? "c-plum" : "c-red"}>
                {/* v2.13.0 (Ф5): 2 знака после запятой */}
                {spdDevPct == null ? "—" : `${spdDevPct > 0 ? "+" : ""}${fmtNum(spdDevPct, 2)}%`}
              </b>
            </div>
            <div className="pf-mini">
              <span
                data-tip="Потери в пробках | На сколько минут оценка 2ГИС с пробками дольше свободного потока (справочная базовая ~40 км/ч) | Не входит в план: план уже содержит пробки"
              >
                Потери в пробках
              </span>
              <b className={timeLostMin > 0 ? "c-red" : "c-plum"}>
                {fmtNumber(timeLostMin)} мин
              </b>
            </div>
          </div>
        </div>

        <div className="pf-segs-head">
          По скоростным сегментам поездки{" "}
          <span className="muted">│ — план · полоса — факт · цвет — знак отклонения</span>
        </div>

        {segs.length === 0 ? (
          <p className="pf-note">Нет данных о скоростных сегментах для текущей поездки.</p>
        ) : (
          segs.map((s, i) => {
            const sdt = s.factDurSec - s.planDurSec;
            const sdtMin = sdt / 60;
            const sCls = sdt <= 0 ? "save" : sdtMin <= 2 ? "warn" : "lost";
            const sCc = sdt <= 0 ? "c-plum" : sdtMin <= 2 ? "c-amber" : "c-red";
            const dv = Math.round(((s.factSpeedKmh - s.planSpeedKmh) / s.planSpeedKmh) * 100);
            const scc = dv >= 0 ? "chip-plum" : dv >= -10 ? "chip-amber" : "chip-red";
            const factMin = s.factDurSec / 60;
            const planMin = s.planDurSec / 60;
            return (
              <div className="seg-row" key={i}>
                <div className="seg-name">
                  {s.name}
                  <small>{s.type} · {fmtDistKm(s.factDistM)}</small>
                </div>
                <div className="bullet">
                  <div className={`fill ${sCls}`} style={{ width: `${(s.factDurSec / maxSegDur) * 100}%` }} />
                  <div className="tick" style={{ left: `${(s.planDurSec / maxSegDur) * 100}%` }} />
                </div>
                <div className="seg-delta">
                  <b className={sCc}>
                    {sdt > 0 ? "+" : "−"}
                    {fmtNum(Math.abs(sdtMin), 0)} мин
                  </b>
                  <span className="p">факт {fmtNumber(factMin)} · план {fmtNumber(planMin)}</span>
                  <span className="spd">
                    {fmtNum(s.factSpeedKmh)} км/ч{" "}
                    <span className={`chip ${scc}`}>
                      {dv > 0 ? "+" : ""}
                      {dv}%
                    </span>
                  </span>
                </div>
              </div>
            );
          })
        )}

        <div className="seg-total">
          <span>Итог:</span>
          <span>
            план <b>{planDurSec != null ? fmtNumber(planDurSec / 60) + " мин" : "—"}</b>
          </span>
          <span>
            факт <b>{fmtNumber(actualDurSec / 60)} мин</b>
          </span>
          <b className={heroCls}>
            {dtMin == null ? "—" : `${dtMin > 0 ? "+" : "−"}${fmtNum(Math.abs(dtMin), 0)} мин`}
          </b>
        </div>

        {/* v2.10.1: vs route-группа из route-comparison */}
        {comparison ? (
          <div className="pf-cmp">
            <div className="pf-segs-head">Ваши поездки по этому же маршруту ({fmtNumber(cmpGroupSize)} {pluralRu(cmpGroupSize, ["поездка", "поездки", "поездок"])})</div>
            <div className="stats-grid" style={{ marginTop: 0 }}>
              <Stat
                value={cmpRank != null ? `#${cmpRank}` : "—"}
                cls="c-plum"
                tip={`Место среди ваших поездок по этому маршруту | 1 — самая быстрая из ${cmpGroupSize}`}
                label="Ранг в группе"
              />
              <Stat
                value={cmpPercentile != null ? `${cmpPercentile}%` : "—"}
                tip="Позиция среди своих | 0% — лучшая, 100% — худшая поездка на этом маршруте"
                label="Перцентиль"
              />
              <Stat
                value={cmpVsAvgPct != null ? `${cmpVsAvgPct > 0 ? "+" : ""}${fmtNum(cmpVsAvgPct, 2)}%` : "—"}
                cls={cmpVsAvgPct == null ? "c-faint" : cmpVsAvgPct <= 0 ? "c-plum" : "c-red"}
                tip="Отклонение от среднего | Минус — быстрее вашей средней, плюс — медленнее"
                label="vs среднего"
              />
              <Stat
                value={cmpStats?.best != null ? `${fmtNumber(cmpStats.best / 60)} мин` : "—"}
                cls="c-plum"
                tip="Ваше лучшее время на этом маршруте | Самая быстрая из надёжно записанных поездок"
                label="Лучшее в группе"
              />
              <Stat
                value={cmpStats?.worst != null ? `${fmtNumber(cmpStats.worst / 60)} мин` : "—"}
                cls="c-red"
                tip="Самое медленное время на этом маршруте"
                label="Худшее в группе"
              />
              <Stat
                value={cmpTrend?.slope != null ? `${trendSlopeWord} сек/день` : "—"}
                cls={cmpTrend?.slope == null ? "c-faint" : cmpTrend.slope < 0 ? "c-plum" : cmpTrend.slope > 0 ? "c-red" : "c-amber"}
                tip={`Тренд времени | Изменение времени поездки по дням, в секундах в день | Минус — поездки становятся быстрее, плюс — медленнее | Точность (95%): ${cmpTrend?.ci95 ? `[${fmtNum(cmpTrend.ci95[0], 2)}, ${fmtNum(cmpTrend.ci95[1], 2)}]` : "—"} | ${trendWord}`}
                label="Тренд времени"
              />
            </div>
          </div>
        ) : null}

        <p className="pf-note">
          Сегменты — по фактической скорости (городской поток / магистраль / шоссе / трасса), план для каждого — {fmtNum(planSpeedKmh)} км/ч (средняя плановая скорость).
          {" "}Сравнение — со всеми вашими поездками по этому же маршруту ({cmpGroupSize > 0 ? `${fmtNumber(cmpGroupSize)} ${pluralRu(cmpGroupSize, ["поездка", "поездки", "поездок"])}` : "пока единственная поездка — сравнивать не с чем"}).
        </p>
      </div>
    </section>
  );
}

// === Блок 05: Карта поездки (LIVE Leaflet) ===
function MapBlock({
  track,
  isLoading,
  isError,
  aggregated = false,
}: {
  track: TrackResponse | null | undefined;
  isLoading: boolean;
  isError: boolean;
  aggregated?: boolean;
}) {
  return (
    <section
      style={HEAVY_SECTION_CV_STYLE} /* v2.39.0 (§A5): тяжёлая секция (карта+трек) — вне вьюпорта */
    >
      <div className="sec-head">
        <span className="sec-num">05</span>
        <span className="sec-title">{aggregated ? "Карта поездок за период" : "Карта поездки"}</span>
        <span className="sec-sub">
          {track
            ? `${fmtNumber(track.points.length)} ${pluralRu(track.points.length, ["точка", "точки", "точек"])} · ${fmtNumber(track.segments.length)} ${pluralRu(track.segments.length, ["сегмент", "сегмента", "сегментов"])} · слой ${track.defaultLayer}`
            : isLoading
              ? "загрузка трека…"
              : "сегменты по скорости"}
        </span>
      </div>
      <div className="card">
        <V4MapTrack
          track={track ?? null}
          isLoading={isLoading}
          isError={isError}
        />
        <p className="pf-note" style={{ marginTop: 10 }}>
          Цвет трека — средняя скорость сегмента (диапазоны те же, что в скоростном профиле).
          Маркеры старта и финиша — границы активной поездки (§4.11). Разрывы записи (&gt;30 сек)
          показаны пунктиром. Слой по умолчанию — «Street» (OpenStreetMap Standard tiles),
          доступны Satellite (Esri World Imagery), Terrain (OpenTopoMap), Dark (Esri Dark Gray).
        </p>
      </div>
    </section>
  );
}

// === Блок 06: Поведение и манёвры (LIVE /events) ===
function BehaviorBlock({
  events,
  stats,
  aggregated = false,
}: {
  events: EventsResponse | null | undefined;
  stats: SessionStats | null | undefined;
  aggregated?: boolean;
}) {
  void aggregated; // события в период-режиме — суммы по всем поездкам
  // v2.31.0 (MAJ-5): счётчики и RMS — из methodology-конвейера (§7.1–§7.5:
  // смежные интервалы, медиана-3, dt-взвешенный RMS) — тот же источник, что
  // бейдж EcoScore во вкладке «Поездки» и блок 02. Раньше блок 06 брал их из
  // events-конвейера (центральная разность ±2 точки, простой RMS) — счётчики
  // расходились между вкладками. G-G-диаграмма/карта остаются на events
  // (визуализация событий), числа — одной методологии.
  const mStats = stats?.methodology;
  const hb = mStats?.harshBrakingCount ?? events?.summary?.harshBraking ?? 0;
  const ha = mStats?.harshAccelCount ?? events?.summary?.harshAcceleration ?? 0;
  const hscCount = mStats?.highSpeedCornering ?? events?.summary?.hscCount ?? 0;
  const maneuversCount = events?.summary?.maneuvers ?? 0;
  const accelRMS = mStats?.accelerationRms ?? events?.summary?.accelerationRMS ?? 0;
  const jerkRMS = mStats?.jerkRms ?? events?.summary?.jerkRMS ?? 0;
  // v2.31.0 (MAJ-8): «Равномерность» = SpeedConsistencyIndex §7.6 из методологии
  // (1 − σ/μ скорости) — ровно то, что обещает подпись «насколько ровно держите
  // скорость». Раньше 1 − accelRMS/10 — самодельная формула не про ровность хода.
  const uniformity = mStats?.speedConsistencyIndex ?? null;
  // v2.34.0 (ТЗ владельца): метрики §7.4/§7.5 — в %, как «Равномерность» §7.6.
  // Резкость = AccelerationRMS / 2,5 м/с² × 100 (лимит 100%): 2,5 ≈ p90 корпуса
  // и уровень, где RMS ускорений догоняет порог резкого события 0,28g (§7.1);
  // пороги таблицы §7.4 ложатся на шкалу ровно: 0,5→20% · 1,0→40% · 1,5→60%.
  // Дёрганость = JerkRMS / 5 м/с³ × 100 (лимит 100%; утверждённая методика 2):
  // пороги §7.5: 0,5→10% · 2,0→40%. Физические единицы (км/ч·с, g) — в подсказках.
  const accelPct = accelRMS > 0 ? Math.min(100, Math.round((accelRMS / 2.5) * 100)) : 0;
  const jerkPct = jerkRMS > 0 ? Math.min(100, Math.round((jerkRMS / 5) * 100)) : 0;

  const ggPointsCount = events?.gg?.points?.length ?? 0;

  return (
    <section
      style={HEAVY_SECTION_CV_STYLE} /* v2.39.0 (§A5): тяжёлая секция (G-G/события) — вне вьюпорта */
    >
      <div className="sec-head">
        <span className="sec-num">06</span>
        <span className="sec-title">Поведение и манёвры</span>
        <span className="sec-sub">
          {/* v2.12.0 (D-9): плюрализация «1 манёвр / 2 манёвра / 5 манёвров» */}
          {events
            ? `${fmtNumber(maneuversCount)} ${pluralRu(maneuversCount, ["манёвр", "манёвра", "манёвров"])} · ${fmtNumber(ggPointsCount)} ${pluralRu(ggPointsCount, ["точка", "точки", "точек"])} G-G · accelerationRMS ${fmtNum(accelRMS, 2)} м/с²`
            : "загрузка событий…"}
        </span>
      </div>
      <div className="beh-grid">
        <div className="card">
          <div className="card-title">
            Диаграмма манёвров
            <span
              className="help"
              data-tip="Диаграмма манёвров | Каждая точка — один манёвр: по горизонтали боковое ускорение (повороты), по вертикали продольное (разгон — вверх, торможение — вниз) | Точки внутри сплошного круга 0,2g — плавная езда | Алые кольца — резкие события: сильнее 0,28g (10 км/ч за секунду) | Пунктир 0,4g — граница очень энергичных манёвров"
            >
              ?
            </span>
          </div>
          <GgDiagram events={events} />
          <div className="gg-legend">
            {/* v2.31.0 (MIN-18): честная легенда — резкий порог 0,28g, а не 0,4g;
                кольца на диаграмме — события events-конвейера (визуализация) */}
            {events
              ? `${fmtNumber(ggPointsCount)} ${pluralRu(ggPointsCount, ["манёвр", "манёвра", "манёвров"])} · ${fmtNumber(hb + ha)} ${pluralRu(hb + ha, ["резкий", "резких", "резких"])} (порог 0,28g) · пунктир — 0,4g`
              : "загрузка…"}
          </div>
        </div>
        <div className="stack-v">
          <div className="card">
            <div className="card-title">События вождения</div>
            <div className="ev-grid">
              <div className="ev hot">
                <b>{fmtNumber(hb)}</b>
                <span
                  data-tip="Резкие торможения | Замедление сильнее 10 км/ч за секунду | 0 — норма · 1 — внимание · 2+ — очень резко"
                >
                  {/* v2.12.0 (D-9): «1 резкое торможение» вместо «1 резких торможения» */}
                  {pluralRu(hb, ["резкое торможение", "резких торможения", "резких торможений"])}
                </span>
              </div>
              <div className="ev hot">
                <b>{fmtNumber(ha)}</b>
                <span
                  data-tip="Резкие разгоны | Ускорение сильнее 10 км/ч за секунду | Старт с места не считается"
                >
                  {pluralRu(ha, ["резкий разгон", "резких разгона", "резких разгонов"])}
                </span>
              </div>
              <div className="ev hot">
                <b>{fmtNumber(hscCount)}</b>
                <span
                  data-tip="Резкие манёвры на скорости | Смена направления больше 45° за 5 секунд на скорости выше 60 км/ч | Риск заноса"
                >
                  {pluralRu(hscCount, ["манёвр", "манёвра", "манёвров"])} &gt;60 км/ч
                </span>
              </div>
            </div>
          </div>
          <div className="card">
            <div className="card-title">Резкость</div>
            <div className="stats-grid" style={{ marginTop: 0 }}>
              {/* v2.34.0 (ТЗ): «Ср. ускорение» → «Резкость» в % (методика 1 — физика
                  км/ч·с и g — первой строкой в подсказке); «Ср. рывок» → «Дёрганость»
                  в % с лимитом 100%; «Равномерность» — в % от 100 */}
              <Stat
                value={`${accelPct}%`}
                cls={accelPct > 60 ? "c-red" : accelPct > 20 ? "c-amber" : "c-plum"}
                tip={`Резкость | Насколько энергичны разгоны и торможения | ${accelRMS > 0 ? `${fmtNum(accelRMS * 3.6)} км/ч за секунду · ${fmtNum(accelRMS / 9.81, 2)} g | ` : ""}До 20% — плавно · 20–40% — умеренно · 40–60% — рвано · выше 60% — резко | 100% — уровень резкого события (0,28g)`}
                label="Резкость"
              />
              <Stat
                value={`${jerkPct}%`}
                cls={jerkPct > 40 ? "c-red" : jerkPct > 10 ? "c-amber" : "c-plum"}
                tip={`Дёрганость | Как быстро меняется ускорение — дёрганая ли езда | ${jerkRMS > 0 ? `${fmtNum(jerkRMS, 2)} м/с³ | ` : ""}До 10% — плавно · 10–40% — умеренно · выше 40% — резко | 100% — рывок 5 м/с³`}
                label="Дёрганость"
              />
              <Stat
                value={uniformity == null ? "—" : `${Math.round(uniformity * 100)}%`}
                cls={uniformity == null ? "c-faint" : uniformity > 0.8 ? "c-plum" : uniformity > 0.4 ? "c-amber" : "c-red"}
                tip="Равномерность хода | Насколько ровно вы держите скорость (индекс §7.6) | Выше 80% — ровно · 40–80% — средне · ниже 40% — рвано"
                label="Равномерность"
              />
            </div>
          </div>
          <div className="card">
            <div className="card-title">Сложность маршрута</div>
            <div className="stats-grid" style={{ marginTop: 0 }}>
              <Stat
                value={stats?.methodology?.bearingConsistency != null ? `${Math.round((stats?.methodology?.bearingConsistency ?? 0) * 100)}%` : "—"}
                cls={
                  stats?.methodology?.bearingConsistency == null
                    ? "c-faint"
                    : stats.methodology.bearingConsistency >= 0.98
                      ? "c-plum"
                      : stats.methodology.bearingConsistency >= 0.94
                        ? "c-amber"
                        : "c-red"
                }
                tip="Прямолинейность маршрута | Насколько маршрут прямой (круговая статистика §7.7) | 98%+ — трасса · 94–98% — город · ниже 94% — манёвренный маршрут"
                label="Прямолинейность"
              />
              <Stat
                value={fmtNumber(stats?.methodology?.uTurnCount ?? 0)}
                cls="c-amber"
                tip="Развороты | Поворот на 150–210° с пересечением встречной полосы | 0 — норма · 1 — внимание · 2+ — очень резко"
                label="Развороты"
              />
              <Stat
                value={fmtNumber(stats?.methodology?.turnCount ?? 0)}
                tip="Повороты | Смены направления на 30–150° | Показывают сложность маршрута, а не стиль вождения"
                label="Повороты"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function GgDiagram({ events }: { events: EventsResponse | null | undefined }) {
  // v2.10.0 R1: G-G diagram from real events.gg.points[] (x=longA/g, y=latA/g).
  // Each point → SVG circle radius 2.3, fill rgba(plum, .45).
  // 3 harsh rings from events.gg.rings [0.2, 0.4, 0.6] as concentric circles.
  // 0.4g ring is highlighted (gold dashed) per existing convention.
  // Harsh events get red ring + inner red dot.
  const ref = React.useRef<SVGSVGElement>(null);
  const rings = events?.gg?.rings ?? [0.2, 0.4, 0.6];
  const points = events?.gg?.points ?? [];
  const harshEvents = events?.harshEvents ?? [];

  React.useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    svg.innerHTML = "";
    const NS = "http://www.w3.org/2000/svg";
    const C = 120, SC = 170; // центр 120,120; масштаб 170px per 1g
    const mk = (n: string, a: Record<string, string | number>) => {
      const e = document.createElementNS(NS, n);
      for (const k in a) e.setAttribute(k, String(a[k]));
      return e;
    };
    const txt = (x: number, y: number, s: string, fill: string, size = 9.5) => {
      const t = mk("text", { x, y, fill, "font-size": size, "font-family": "Arial Narrow,Arial,sans-serif", "letter-spacing": "1" });
      t.textContent = s;
      svg.appendChild(t);
    };

    // Rings (concentric circles, 0.2 / 0.4 / 0.6 g)
    rings.forEach((g, i) => {
      svg.appendChild(mk("circle", {
        cx: C, cy: C, r: g * SC, fill: "none", stroke: "var(--line)",
        "stroke-width": 1, "stroke-dasharray": i ? "3 4" : "none",
      }));
    });
    // Highlight 0.4g ring (gold dashed) — per existing convention.
    if (rings.includes(0.4)) {
      svg.appendChild(mk("circle", {
        cx: C, cy: C, r: 0.4 * SC, fill: "none", stroke: "#C99A2E",
        "stroke-width": 1, "stroke-dasharray": "4 4", opacity: 0.8,
      }));
    }

    // Axes
    svg.appendChild(mk("line", { x1: C, y1: 8, x2: C, y2: 232, stroke: "var(--line)", "stroke-width": 1 }));
    svg.appendChild(mk("line", { x1: 8, y1: C, x2: 232, y2: C, stroke: "var(--line)", "stroke-width": 1 }));

    // Labels
    txt(C + 4, 16, "РАЗГОН", "var(--faint)");
    txt(C + 4, 230, "ТОРМОЖЕНИЕ", "var(--faint)");
    txt(10, C - 6, "ВЛЕВО", "var(--faint)");
    txt(204, C - 6, "ВПРАВО", "var(--faint)");

    // Plot all G-G points (radius 2.3, plum color with transparency)
    // x = longA/g, y = latA/g — note: SVG y axis is inverted (top = higher y)
    // Existing convention: разгон вверх (positive longA), торможение вниз (negative longA).
    // So cx = C + x * SC, cy = C - y * SC  (since y is "up" in physics = down in SVG)
    // But the API returns latA (lateral) as y, and longA (longitudinal) as x.
    // The existing convention puts longA on the Y-axis (up=разгон, down=торможение).
    // Let's swap: in the G-G diagram, Y-axis is longA (разгон/торможение), X-axis is latA (lateral).
    // So: cx = C + latA * SC, cy = C - longA * SC.
    // But events.gg.points has x = longA/g, y = latA/g.
    // We need: cx = C + (latA/g) * SC = C + (gg.y) * SC
    //          cy = C - (longA/g) * SC = C - (gg.x) * SC
    for (const p of points) {
      // Clamp to avoid drawing outside the SVG
      const cx = Math.max(8, Math.min(232, C + (p.y ?? 0) * SC));
      const cy = Math.max(8, Math.min(232, C - (p.x ?? 0) * SC));
      svg.appendChild(mk("circle", {
        cx: cx.toFixed(1), cy: cy.toFixed(1), r: 2.3,
        fill: "rgba(142,45,78,.45)",
      }));
    }

    // Highlight harsh events with red ring + inner red dot
    // harshEvents have lat/lng/longA — match with gg.points by longA
    for (const he of harshEvents) {
      const xg = he.longA / 9.81;
      // For harsh events, latA is unknown — but we can place them along x=0 axis
      // since harsh events are typically straight-line braking/acceleration.
      const cx = C; // lateral = 0
      const cy = Math.max(8, Math.min(232, C - xg * SC));
      svg.appendChild(mk("circle", {
        cx: cx.toFixed(1), cy: cy.toFixed(1), r: 6,
        fill: "none", stroke: "#D93A3A", "stroke-width": 1.4, opacity: 0.9,
      }));
      svg.appendChild(mk("circle", {
        cx: cx.toFixed(1), cy: cy.toFixed(1), r: 2, fill: "#D93A3A",
      }));
    }
  }, [points, rings, harshEvents]);

  // v2.11.0 (U-29): sr-only текстовая сводка перед aria-hidden SVG —
  // скринридеры слышат состав диаграммы, а не «ничего».
  return (
    <div>
      <span className="sr-only">{`Диаграмма Г-Г: ${points.length} точек, ${harshEvents.length} резких событий`}</span>
      <svg ref={ref} className="gg-svg" viewBox="0 0 240 240" aria-hidden="true" />
    </div>
  );
}

// === Блок 07: Пробки и заторы (LIVE v2.10.1) ===
// Источники:
//   - stats.methodology.timeInTraffic (§5.4): сумма интервалов со скоростью <10 км/ч.
//   - stats.methodology.timeAtCruise (§5.5): сумма интервалов со скоростью >60 км/ч.
//   - stats.methodology.movingTime / idleTime (§4.6/§4.7).
//   - stats.route.timeLostToTrafficSec (§6.8): потери от 2ГИС (если трафик получен).
//   - stats.methodology.speedDistribution (§5.3): 6 бакетов [0-20,20-40,...].
function TrafficBlock({ stats, aggregated = false }: { stats: SessionStats | null | undefined; aggregated?: boolean }) {
  void aggregated; // пробки в период-режиме — суммы по всем поездкам
  if (!stats || !stats.methodology) {
    return (
      <section>
        <div className="sec-head">
          <span className="sec-num">07</span>
          <span className="sec-title">Пробки и заторы</span>
          <span className="sec-sub">загрузка…</span>
        </div>
      </section>
    );
  }
  const m = stats.methodology;
  const at = m.activeTrip;
  // v2.31.0 (NIT-4): jbar — разложение АКТИВНОЙ ЧАСТИ (§4.11: activeDuration =
  // Σ legs), а не всей записи: раньше знаменатель move+idle включал хвосты до
  // старта/после финиша, а тултип обещал «мин в поездке». Составляющие:
  // стоянки в поездке = activeIdleTime (светофоры/пробки), движение в поездке ≈
  // activeDuration − активные стоянки. Legacy-ответы без activeTrip — старая
  // семантика (move+idle), подпись «активная часть записи».
  const activeDurSec =
    at?.hasActiveTrip && at.activeDuration > 0 ? at.activeDuration : m.movingTime + m.idleTime;
  const idleSec = at?.hasActiveTrip ? (at.activeIdleTime ?? 0) : m.idleTime; // стоянки ВНУТРИ поездки
  const moveSec = Math.max(0, activeDurSec - idleSec); // движение в поездке (≈)
  const jamSec = m.timeInTraffic; // §5.4: <10 км/ч в состоянии moving — внутри legs
  const moveNoJamSec = Math.max(0, moveSec - jamSec);
  const totalActive = Math.max(1, activeDurSec);
  const movePct = (moveNoJamSec / totalActive) * 100;
  const jamPct = (jamSec / totalActive) * 100;
  const idlePct = (idleSec / totalActive) * 100;
  const jamMin = jamSec / 60;
  const moveNoJamMin = moveNoJamSec / 60;
  const idleMin = idleSec / 60;

  // §9.5 TimeInCongestion: при данных 2ГИС — их оценка потерь (в т.ч. 0 =
  // «пробок не было»); без 2ГИС — грубая оценка jamMin/2.
  // v2.31.0 (MIN-17): ветки значения и подписи — СИНХРОННЫЕ: раньше при
  // trafficFetched=true с timeLost≤0 значение показывало jamMin/2, а подпись
  // утверждала «на столько пробки удлинили поездку» (без 2ГИС — наоборот).
  const trafficFetched = !!stats.route?.trafficFetched;
  const timeLostSec = trafficFetched ? (stats.route?.timeLostToTrafficSec ?? 0) : null;
  const congMinVal = trafficFetched ? (timeLostSec ?? 0) / 60 : jamMin / 2;

  // §9.3 TrafficSeverity: фактическая/плановая скорость (1.0 = свободно, 0.5 = пробка)
  // v2.31.0 (MIN-5): факт = дистанция/активная длительность (конвенция FIX-C1),
  // а не вся длительность записи — хвосты-стоянки занижали индекс загруженности
  const planSpeedKmh = stats.route?.planDistanceM && stats.route?.planDurationSec && stats.route.planDurationSec > 0
    ? (stats.route.planDistanceM / stats.route.planDurationSec) * 3.6
    : 40;
  const actualAvgKmh = stats.distance > 0 && activeDurSec > 0
    ? (stats.distance / activeDurSec) * 3.6
    : 0;
  const trafficSeverity = planSpeedKmh > 0 ? Math.max(0, Math.min(1, actualAvgKmh / planSpeedKmh)) : null;

  // §9.2 AvgTrafficSpeed: средняя по сегментам с пробками — у нас p50 (медиана) ближе всего.
  // v2.31.0 (MAJ-2): speedP50 — м/с (§5.1) → ×3,6 в км/ч. Раньше м/с подписывались
  // «км/ч» — медиана занижалась в 3,6 раза (12 м/с показывались как «12,3 км/ч»)
  const avgTrafficSpeed = msToKmh(m.speedP50 ?? null) ?? actualAvgKmh;

  // §9.4 CongestedSegments: доля точек в бакетах 0-20 + 20-40 (медленные)
  const dist = m.speedDistribution ?? [];
  const congestedPct = ((dist[0] ?? 0) + (dist[1] ?? 0));

  // v2.31.0 (MIN-6): тайл «Покрытие данными N/6» удалён — фиктивная метрика
  // (знаменатель 6 — число скоростных бакетов, а не сегментов с трафиком,
  // §9.1 про другое). Наличие 2ГИС уже честно показывает sec-sub.

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">07</span>
        <span className="sec-title">Пробки и заторы</span>
        <span className="sec-sub">
          активная часть · {fmtNumber(activeDurSec / 60)} мин ·{" "}
          {trafficFetched ? `данные 2ГИС учтены` : "по скорости GPS"}
        </span>
      </div>
      <div className="card">
        <div className="jbar">
          <div
            className="jb jb-move"
            style={{ width: `${movePct}%` }}
            data-tip={`Движение вне пробок | ${fmtNumber(moveNoJamMin)} мин из ${fmtNumber(activeDurSec / 60)} мин в поездке`}
          />
          <div
            className="jb jb-jam"
            style={{ width: `${jamPct}%` }}
            data-tip={`В пробках | ${fmtNumber(jamMin)} мин — движение медленнее 10 км/ч`}
          />
          <div
            className="jb jb-idle"
            style={{ width: `${idlePct}%` }}
            data-tip={`Остановки в поездке | ${fmtNumber(idleMin)} мин — светофоры и ожидание внутри поездки, без пауз до старта и после финиша`}
          />
        </div>
        <div className="jbar-leg">
          <span>
            <i className="jb-move" />
            движение · {fmtNumber(moveNoJamMin)} мин
          </span>
          <span>
            <i className="jb-jam" />
            Время в пробках · {fmtNumber(jamMin)} мин
          </span>
          <span>
            <i className="jb-idle" />
            остановки · {fmtNumber(idleMin)} мин
          </span>
        </div>
        <div className="stats-grid">
          <Stat
            value={`${fmtNumber(congMinVal)} мин`}
            cls="c-red"
            tip={trafficFetched
              ? `Время в заторах | ${(timeLostSec ?? 0) / 60 >= 0.05 ? `${fmtNumber((timeLostSec ?? 0) / 60)} мин — на столько пробки удлинили поездку (по данным 2ГИС)` : "0 мин — по данным 2ГИС пробки поездку не удлинили"}`
              : `Время в заторах | примерно ${fmtNumber(jamMin / 2)} мин — оценка по медленным участкам GPS | Данных о пробках 2ГИС для маршрута нет`}
            label="Время в заторах"
          />
          <Stat
            value={trafficSeverity != null ? fmtNum(trafficSeverity, 2) : "—"}
            cls={trafficSeverity == null ? "c-faint" : trafficSeverity >= 0.8 ? "c-plum" : trafficSeverity >= 0.5 ? "c-amber" : "c-red"}
            tip="Индекс загруженности | Средняя скорость относительно свободной дороги | 1,0 — свободно · 0,5 — пробка · 0,0 — глухой затор"
            label="Индекс загруженности"
          />
          <Stat
            value={`${fmtNum(avgTrafficSpeed, 1)} км/ч`}
            tip={`Скорость с учётом пробок | Медианная скорость поездки — типичная, без учёта редких разгонов | План: ${fmtNum(planSpeedKmh, 1)} км/ч`}
            label="Скорость с пробками"
          />
          <Stat
            value={fmtNum(congestedPct, 1) + "%"}
            cls={congestedPct > 30 ? "c-red" : congestedPct > 15 ? "c-amber" : "c-plum"}
            tip="Доля медленных участков | Процент точек активной части на скорости 0–40 км/ч | Больше процент — больше медленного движения"
            label="Перегруж. сегменты"
          />
        </div>
      </div>
    </section>
  );
}

// === Блок 08: География и рельеф (LIVE v2.10.1) ===
// Источники:
//   - stats.methodology.routeEfficiency (§8.2): фактический путь / прямая.
//   - stats.methodology.avgAccuracy (§8.6): средняя точность GPS.
//   - stats.elevationGain/Loss (§8.4/§8.5): сумма подъёмов/спусков.
//   - bbox (stats.bbox): для heuristic городской зоны.
//   - speedProfile[].alt: для построения реального высотного профиля и расчёта AltitudeRange.
function GeoBlock({ stats, aggregated = false }: { stats: SessionStats | null | undefined; aggregated?: boolean }) {
  // v2.31.0 (MAJ-10): aggregated используется — подпись извилистости в период-режиме
  // честно описывает среднее по поездкам (вес = дистанция)
  // v2.10.1: useMemo вызываются ВНАЧАЛЕ (rules-of-hooks). early return — после.
  const elevGain = stats?.elevationGain ?? 0;
  const elevLoss = stats?.elevationLoss ?? 0;
  const avgAccuracy = stats?.methodology?.avgAccuracy ?? null;
  const routeEfficiency = stats?.methodology?.routeEfficiency ?? null;

  // v2.10.1: высотный профиль из speedProfile.alt[] (сглаженный на сервере)
  const altProfile = React.useMemo(() => {
    if (!stats?.speedProfile) return [];
    return stats.speedProfile
      .map((p) => p.alt)
      .filter((a): a is number => a != null && Number.isFinite(a));
  }, [stats]);

  // §8.3 AltitudeRange: max - min из реальных высот
  const altMin = altProfile.length > 0 ? Math.min(...altProfile) : null;
  const altMax = altProfile.length > 0 ? Math.max(...altProfile) : null;
  const altRange = altMin != null && altMax != null ? altMax - altMin : null;
  const altMid = altMin != null && altMax != null ? (altMin + altMax) / 2 : null;

  // v2.10.1: UrbanRatio heuristic — bbox площадь + доля низкоскоростных точек.
  const bbox = stats?.bbox;
  const bboxWidthKm = bbox ? (bbox.maxLon - bbox.minLon) * 111 * Math.cos((bbox.minLat + bbox.maxLat) / 2 * Math.PI / 180) : 0;
  const bboxHeightKm = bbox ? (bbox.maxLat - bbox.minLat) * 111 : 0;
  const bboxAreaKm2 = bboxWidthKm * bboxHeightKm;
  const speedDist = stats?.methodology?.speedDistribution ?? [];
  const lowSpeedPct = (speedDist[0] ?? 0) + (speedDist[1] ?? 0); // 0-20 + 20-40
  let urbanRatio: number;
  if (bboxAreaKm2 > 0 && bboxAreaKm2 < 25) {
    urbanRatio = 75 + Math.min(20, lowSpeedPct / 5); // 75-95%
  } else if (bboxAreaKm2 > 0 && bboxAreaKm2 < 100) {
    urbanRatio = 50 + Math.min(20, lowSpeedPct / 4); // 50-70%
  } else if (bboxAreaKm2 > 0) {
    urbanRatio = Math.max(15, 40 - Math.min(25, lowSpeedPct / 4)); // 15-40%
  } else {
    urbanRatio = 50 + Math.min(20, lowSpeedPct / 4); // fallback
  }
  urbanRatio = Math.max(0, Math.min(100, Math.round(urbanRatio)));

  // SVG path из реального высотного профиля
  const svgPath = React.useMemo(() => {
    if (altProfile.length < 2) {
      // Fallback на старый статичный профиль (если высот нет)
      return {
        area: "M0,50 L22,38 45,28 70,34 95,20 118,28 140,42 165,50 190,56 215,48 240,60 265,68 290,64 318,58 L318,92 0,92 Z",
        line: "0,50 22,38 45,28 70,34 95,20 118,28 140,42 165,50 190,56 215,48 240,60 265,68 290,64 318,58",
        hasReal: false,
      };
    }
    const W = 320, H = 92, pad = 4;
    const mn = Math.min(...altProfile);
    const mx = Math.max(...altProfile);
    const rg = Math.max(1, mx - mn);
    const step = (W - 2 * pad) / Math.max(1, altProfile.length - 1);
    const xy = altProfile.map((a, i) => {
      const x = pad + i * step;
      const y = H - pad - ((a - mn) / rg) * (H - 2 * pad);
      return [x, y] as [number, number];
    });
    const line = xy.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const area = `M${xy[0][0].toFixed(1)},${H} ` + xy.map((p) => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ") + ` L${xy[xy.length - 1][0].toFixed(1)},${H} Z`;
    return { area, line, hasReal: true };
  }, [altProfile]);

  if (!stats) {
    return (
      <section>
        <div className="sec-head">
          <span className="sec-num">08</span>
          <span className="sec-title">География и рельеф</span>
          <span className="sec-sub">загрузка…</span>
        </div>
      </section>
    );
  }

  const elevRangeVal = altRange != null ? `${fmtNum(altRange, 0)} м` : `${Math.abs(elevGain - elevLoss)} м`;

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">08</span>
        <span className="sec-title">География и рельеф</span>
        <span className="sec-sub">
          {stats ? `набор +${elevGain} м / спуск −${elevLoss} м` : "поездка"}
          {altRange != null ? ` · перепад ${fmtNum(altRange, 0)} м` : ""}
        </span>
      </div>
      <div className="card">
        <div className="stats-grid" style={{ marginTop: 0 }}>
          <Stat
            value={routeEfficiency != null ? fmtNum(routeEfficiency, 2) : "—"}
            cls={routeEfficiency == null ? "c-faint" : routeEfficiency <= 1.15 ? "c-plum" : routeEfficiency <= 1.4 ? "c-amber" : "c-red"}
            tip={aggregated
              ? "Извилистость маршрута | Медиана по поездкам периода: путь каждой поездки против её прямой «от старта до финиша» | 1,0 — почти по прямой · больше — больше крюк · круговые поездки дают большие значения"
              : "Извилистость маршрута | Путь против прямой «от старта до финиша» | 1,0 — почти по прямой · больше — больше крюк · значения выше 5 — признак возврата к точке старта"}
            label="Извилистость маршрута"
          />
          <Stat
            value={`${urbanRatio}%`}
            cls={urbanRatio > 60 ? "c-amber" : "c-plum"}
            tip={`Доля города | Оценка по площади маршрута (${fmtNum(bboxAreaKm2, 1)} км²) и доле медленных точек (${fmtNum(lowSpeedPct, 0)}% ниже 40 км/ч) | Остальные ${100 - urbanRatio}% — загород`}
            label="Городская зона"
          />
          <Stat
            value={`+${elevGain} м`}
            cls="c-plum"
            tip="Набор высоты | Суммарный подъём в гору | Спуски в зачёт не идут"
            label="Набор высоты"
          />
          <Stat
            value={elevRangeVal}
            tip={`Перепад высот | Разница минимальной и максимальной высот маршрута | ${altRange != null ? `от ${fmtNum(altMin!, 0)} м до ${fmtNum(altMax!, 0)} м` : "данных о высоте нет — оценка по подъёмам и спускам"}`}
            label="Перепад высот"
          />
          <Stat
            value={avgAccuracy != null ? `${fmtNum(avgAccuracy, 1)} м` : "—"}
            cls={avgAccuracy == null ? "c-faint" : avgAccuracy <= 5 ? "c-plum" : avgAccuracy <= 15 ? "c-amber" : "c-red"}
            tip="Точность GPS | Средний радиус погрешности сигнала | До 5 м — точно · 5–15 м — приемлемо · выше — осторожнее с выводами"
            label="Точность GPS"
          />
        </div>
        <div className="elev">
          <svg viewBox="0 0 320 92" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="egrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#8E2D4E" />
                <stop offset=".5" stopColor="#A85D8A" />
                <stop offset="1" stopColor="#7B4B9E" />
              </linearGradient>
            </defs>
            {altMid != null ? (
              <line x1="0" y1={(92 - 4 - ((altMid - (altMin ?? 0)) / Math.max(1, altRange ?? 1)) * (92 - 8)).toFixed(1)} x2="320" y2={(92 - 4 - ((altMid - (altMin ?? 0)) / Math.max(1, altRange ?? 1)) * (92 - 8)).toFixed(1)} stroke="var(--line)" strokeDasharray="3 4" />
            ) : (
              <line x1="0" y1="50" x2="320" y2="50" stroke="var(--line)" strokeDasharray="3 4" />
            )}
            <path d={svgPath.area} fill="var(--plum-dim)" />
            <polyline points={svgPath.line} fill="none" stroke="url(#egrad)" strokeWidth="2.2" />
          </svg>
          <div className="elev-l">
            <span className="c-plum">набор +{elevGain} м</span>
            <span className="c-faint">{svgPath.hasReal ? `высоты ${fmtNum(altMin ?? 0, 0)}–${fmtNum(altMax ?? 0, 0)} м · пунктир — средняя` : "пунктир — средняя высота"}</span>
            <span className="c-violet">спуск −{elevLoss} м</span>
          </div>
        </div>
      </div>
    </section>
  );
}

// === Блок 09: Тяжёлые участки (аккордеон, LIVE v2.10.1) ===
// Источник: GET /api/routes/heavy-segments — агрегат P75-хотспотов по всем routeHash-группам.
// Каждая группа: routeHash, sessionCount, totalSegments, hotspotCount, worstHotspots[].
// Цвет точки = severity (P75): <0.25 — красный (тяжёлый), 0.25-0.4 — оранжевый, >0.4 — слива.
function HeavySegmentsBlock({
  data,
  isLoading,
}: {
  data: HeavySegmentsData | null | undefined;
  // v2.11.0 (U-26): true, пока /api/routes/heavy-segments в полёте —
  // бейдж «загрузка…» вместо вводящего в заблуждение «нет данных».
  isLoading?: boolean;
}) {
  const groups = data?.groups ?? [];
  const totalHotspots = data?.totalHotspotSegments ?? 0;
  const worstP75 = data?.worstP75 ?? null;
  const groupCount = data?.groupCount ?? 0;

  // v2.10.1: helper — цвет dot по severity (P75)
  const dotColor = (p75: number): string => {
    if (p75 < 0.25) return "#D93A3A"; // red — тяжёлый
    if (p75 < 0.4) return "#DB6B5B"; // orange-red — средний
    return "#A85D8A"; // plum — лёгкий
  };
  const dotCls = (p75: number): string => {
    if (p75 < 0.25) return "c-red";
    if (p75 < 0.4) return "c-amber";
    return "c-plum";
  };
  const dotChip = (p75: number): string => {
    if (p75 < 0.25) return "chip-red";
    if (p75 < 0.4) return "chip-amber";
    return "chip-plum";
  };
  const dotLabel = (p75: number): string => {
    if (p75 < 0.25) return "тяжёлый";
    if (p75 < 0.4) return "средний";
    return "лёгкий";
  };

  if (isLoading && data === undefined) {
    return (
      <details className="acc" open>
        <summary>
          <span className="sec-num">09</span>Тяжёлые участки
          <span className="acc-badge">загрузка…</span>
          <i className="chev">›</i>
        </summary>
        <div className="acc-body">
          <p className="acc-note">
            Загружаем хронически медленные участки ваших маршрутов…
          </p>
        </div>
      </details>
    );
  }

  if (groupCount === 0) {
    return (
      <details className="acc" open>
        <summary>
          <span className="sec-num">09</span>Тяжёлые участки
          <span className="acc-badge">нет данных</span>
          <i className="chev">›</i>
        </summary>
        <div className="acc-body">
          <p className="acc-note">
            Пока нет повторяющихся маршрутов за выбранный период. Сделайте минимум
            2 поездки по одному маршруту — система рассчитает хронически медленные
            участки (§10.6).
          </p>
        </div>
      </details>
    );
  }

  return (
    <details className="acc" open>
      <summary>
        <span className="sec-num">09</span>Тяжёлые участки
        <span className="acc-badge">
          {/* v2.12.0 (D-9): «1 участок» вместо «1 участков»; «маршрут/маршрута/маршрутов» */}
          {fmtNumber(totalHotspots)} {pluralRu(totalHotspots, ["участок", "участка", "участков"])} · {fmtNumber(groupCount)} {pluralRu(groupCount, ["маршрут", "маршрута", "маршрутов"])}
          {worstP75 != null ? ` · худший P75=${fmtNum(worstP75, 2)}` : ""}
        </span>
        <i className="chev">›</i>
      </summary>
      <div className="acc-body">
        <p className="acc-note">
          <span
            data-tip="Скорость участка | Насколько медленнее обычного для этого маршрута | 0,25 и ниже — тяжёлый · 0,25–0,4 — средний · выше 0,4 — лёгкий | Одна аномальная поездка (снег, ДТП) оценку не портит"
          >
            Скорость участка
          </span>{" "}
          — насколько медленнее обычного для этого маршрута (0,25 и ниже — тяжёлый, выше 0,4 — лёгкий).
        </p>
        {groups.map((g) => {
          const dots = g.worstHotspots.map((h) => h.p75);
          // Сводный P75 группы = min из worst (тяжелейший сегмент)
          const groupP75 = dots.length > 0 ? Math.min(...dots) : null;
          const groupLab = groupP75 != null ? dotLabel(groupP75) : "—";
          const groupCls = groupP75 != null ? dotCls(groupP75) : "c-faint";
          const groupChip = groupP75 != null ? dotChip(groupP75) : "";
          const avgDistKm = g.avgDistanceM != null ? fmtNum(g.avgDistanceM / 1000) : "—";
          return (
            // v2.12.0 (Q3): заголовок группы — адрес финиша (идентификация по
            // конечной точке), routeHash уходит в подстроку/тип
            <HeavyGroupRow key={g.routeHash} g={g} dotColor={dotColor} dotLabel={dotLabel} dotCls={dotCls} dotChip={dotChip} avgDistKm={avgDistKm} dots={dots} groupP75={groupP75} groupLab={groupLab} groupCls={groupCls} groupChip={groupChip} />
          );
        })}
      </div>
    </details>
  );
}

// v2.12.0 (Q3): строка группы тяжёлых участков — заголовок «→ адрес финиша»
// (идентификация маршрута по конечной точке), routeHash — вторичной подписью.
function HeavyGroupRow({
  g,
  dotColor,
  dotLabel,
  dotCls,
  dotChip,
  avgDistKm,
  dots,
  groupP75,
  groupLab,
  groupCls,
  groupChip,
}: {
  g: HeavySegmentGroup;
  dotColor: (p75: number) => string;
  dotLabel: (p75: number) => string;
  dotCls: (p75: number) => string;
  dotChip: (p75: number) => string;
  avgDistKm: string;
  dots: number[];
  groupP75: number | null;
  groupLab: string;
  groupCls: string;
  groupChip: string;
}) {
  const dest = useReverseGeocode(g.endCoord?.lat ?? null, g.endCoord?.lon ?? null);
  const destShort = dest.data?.short ?? null;
  return (
    <div className="hs-row">
      <div>
        <div className="r-name" title={dest.data?.address ?? undefined}>
          {destShort != null ? (
            <>
              <span aria-hidden="true" style={{ color: "var(--plum)", fontWeight: 800 }}>→ </span>
              {destShort}
            </>
          ) : dest.isLoading ? (
            <span style={{ color: "var(--muted)" }}>→ адрес финиша…</span>
          ) : (
            <>Маршрут {g.routeHash.slice(0, 8)}…</>
          )}
          {" · "}
          {fmtNumber(g.sessionCount)} {pluralRu(g.sessionCount, ["поездка", "поездки", "поездок"])}
        </div>
        <div className="r-sub">
          {/* v2.12.0 (D-9): плюрализация «1 участок из 12» */}
          {fmtNumber(g.hotspotCount)} {pluralRu(g.hotspotCount, ["участок", "участка", "участков"])} из {fmtNumber(g.totalSegments)} · ср. дистанция {avgDistKm} км
          {destShort == null && !dest.isLoading ? ` · #${g.routeHash.slice(0, 8)}` : ""}
        </div>
        <div className="dots">
          {dots.map((p, i) => (
            <i
              key={i}
              style={{ background: dotColor(p) }}
              data-tip={`Участок №${g.worstHotspots[i].segmentId} | Скорость ${fmtNum(p, 2)} от обычной · ${dotLabel(p)}`}
            />
          ))}
          {dots.length === 0 ? (
            <>
              <i style={{ background: "#A85D8A" }} />
              <i style={{ background: "#A85D8A" }} />
              <i style={{ background: "#A85D8A" }} />
              <i style={{ background: "#C77B8E" }} />
            </>
          ) : null}
        </div>
      </div>
      <div className="hs-val">
        <span className="hs-lab">скорость участка</span>
        <b className={groupCls}>{groupP75 != null ? fmtNum(groupP75, 2) : "—"}</b>
        <span className={`chip ${groupChip}`}>{groupLab}</span>
      </div>
    </div>
  );
}

// === Блок 10: Частые маршруты (LIVE v2.10.1) ===
// Источник: GET /api/routes/grouped → listRouteGroups() — avg/best/worst/stdDev per routeHash.
// Per-row trend: useRouteTrend(routeHash) — теперь включает trafficPattern + dayOfWeekPattern.
function RoutesBlock({ groups }: { groups: { groups: RouteGroupInfo[]; total: number } | null | undefined }) {
  const groupsList = groups?.groups ?? [];
  const total = groups?.total ?? 0;
  const firstSeen = groupsList.length > 0
    ? groupsList.reduce((min, g) => g.firstSeen < min ? g.firstSeen : min, groupsList[0].firstSeen)
    : null;
  const totalTrips = groupsList.reduce((s, g) => s + g.sessionCount, 0);

  const firstDate = firstSeen ? new Date(firstSeen) : null;
  const firstDateStr = firstDate
    ? `с ${firstDate.toLocaleDateString("ru-RU", { day: "2-digit", month: "short" })}`
    : "нет поездок";

  return (
    <section>
      <div className="sec-head">
        <span className="sec-num">10</span>
        <span className="sec-title">Частые маршруты</span>
        <span className="sec-sub">
          {/* v2.12.0 (D-9): плюрализация «1 поездка / 2 поездки / 5 поездок» и «1 маршрут» */}
          {firstDateStr} · {fmtNumber(totalTrips)} {pluralRu(totalTrips, ["поездка", "поездки", "поездок"])} · {fmtNumber(total)} {pluralRu(total, ["маршрут", "маршрута", "маршрутов"])} · нажмите для сравнения
        </span>
      </div>
      {groupsList.length === 0 ? (
        <div className="card" style={{ padding: "20px", color: "var(--muted)", fontSize: 12 }}>
          Пока нет повторяющихся маршрутов за выбранный период. Сделайте минимум
          2 поездки по одному маршруту — они сгруппируются автоматически (§10.0).
        </div>
      ) : (
        <RouteList groups={groupsList} />
      )}
    </section>
  );
}

function RouteList({ groups }: { groups: RouteGroupInfo[] }) {
  const [openIdx, setOpenIdx] = React.useState<number | null>(0);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (ref.current) bindTips(ref.current);
  }, [openIdx]);

  const maxSessionCount = Math.max(...groups.map((g) => g.sessionCount), 1);

  return (
    <div ref={ref}>
      {groups.map((g, i) => (
        <RouteRow key={g.routeHash} g={g} maxSessionCount={maxSessionCount} isOpen={openIdx === i} onToggle={() => setOpenIdx(openIdx === i ? null : i)} />
      ))}
    </div>
  );
}

// v2.12.0 (Q3): строка частого маршрута — заголовок «→ адрес финиша»
// (идентификация по конечной точке), координаты и routeHash — вторичной строкой.
function RouteRow({
  g,
  maxSessionCount,
  isOpen,
  onToggle,
}: {
  g: RouteGroupInfo;
  maxSessionCount: number;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const dest = useReverseGeocode(g.endCoord?.lat ?? null, g.endCoord?.lon ?? null);
  const destShort = dest.data?.short ?? null;
  return (
    <div className={`route-row ${isOpen ? "open" : ""}`}>
      <div className="route-head" onClick={onToggle}>
        <div className={`route-count rc-1`}>{g.sessionCount}</div>
        <div className="route-mid">
          <div className="r-name" title={dest.data?.address ?? undefined}>
            {destShort != null ? (
              <>
                <span aria-hidden="true" style={{ color: "var(--plum)", fontWeight: 800 }}>→ </span>
                {destShort}
                {" · "}
                <span className="mono" style={{ fontSize: 10, fontWeight: 400, color: "var(--muted)" }}>
                  #{g.routeHash.slice(0, 8)}
                </span>
              </>
            ) : dest.isLoading ? (
              <span style={{ color: "var(--muted)", fontWeight: 600 }}>→ адрес финиша…</span>
            ) : (
              <>Маршрут {g.routeHash.slice(0, 8)}…</>
            )}
            {g.topologyHash ? ` · топология ${g.topologyHash}` : ""}
          </div>
          <div className="r-sub">
            {g.startCoord && g.endCoord
              ? `${g.startCoord.lat.toFixed(3)},${g.startCoord.lon.toFixed(3)} → ${g.endCoord.lat.toFixed(3)},${g.endCoord.lon.toFixed(3)}`
              : "координаты недоступны"}
            {g.avgDistanceM != null ? ` · ср. ${fmtDistKm(g.avgDistanceM)}` : ""}
          </div>
          <div className="rbar">
            <div style={{ width: `${Math.round((g.sessionCount / maxSessionCount) * 100)}%` }} />
          </div>
        </div>
        <div className="r-last">
          последняя: {new Date(g.lastSeen).toLocaleDateString("ru-RU", { day: "2-digit", month: "short" })}
        </div>
        <i className="chev">›</i>
      </div>
      {isOpen ? (
        <div className="route-body">
          <RouteComparison routeGroup={g} />
        </div>
      ) : null}
    </div>
  );
}

function RouteComparison({ routeGroup }: { routeGroup: RouteGroupInfo }) {
  // v2.10.1: fetch per-group trend (включая trafficPattern + dayOfWeekPattern после расширения endpoint)
  const trend = useRouteTrend(routeGroup.routeHash);
  const data: RouteTrendData | undefined = trend.data ?? undefined;
  const stats = data?.stats;
  const avgMin = stats?.avg != null ? stats.avg / 60 : null;
  const bestMin = stats?.best != null ? stats.best / 60 : null;
  const worstMin = stats?.worst != null ? stats.worst / 60 : null;
  const stdDevMin = stats?.stdDev != null ? stats.stdDev / 60 : null;

  // v2.10.1: 4 часа ночи/утро/день/вечер из 8 бакетов по 3 часа
  const trafficPattern = data?.trafficPattern ?? [];
  const hours4: (number | null)[] = [
    trafficPattern[0] && trafficPattern[0].avgActiveDurationSec != null ? trafficPattern[0].avgActiveDurationSec / 60 : null, // 0-3 night
    trafficPattern[1] && trafficPattern[1].avgActiveDurationSec != null ? trafficPattern[1].avgActiveDurationSec / 60 : null, // 3-6 morning
    trafficPattern[2] && trafficPattern[2].avgActiveDurationSec != null ? trafficPattern[2].avgActiveDurationSec / 60 : null, // 6-9 morning peak
    trafficPattern[3] && trafficPattern[3].avgActiveDurationSec != null ? trafficPattern[3].avgActiveDurationSec / 60 : null, // 9-12 day
    trafficPattern[4] && trafficPattern[4].avgActiveDurationSec != null ? trafficPattern[4].avgActiveDurationSec / 60 : null, // 12-15 day
    trafficPattern[5] && trafficPattern[5].avgActiveDurationSec != null ? trafficPattern[5].avgActiveDurationSec / 60 : null, // 15-18 evening peak
    trafficPattern[6] && trafficPattern[6].avgActiveDurationSec != null ? trafficPattern[6].avgActiveDurationSec / 60 : null, // 18-21 evening
    trafficPattern[7] && trafficPattern[7].avgActiveDurationSec != null ? trafficPattern[7].avgActiveDurationSec / 60 : null, // 21-24 night
  ];
  // 4 bucketed periods: ночь (0-6), утро (6-12), день (12-18), вечер (18-24)
  const periodLabels = ["ночь", "утро", "день", "вечер"];
  const hours4Agg: (number | null)[] = [
    avgOrNull([hours4[0], hours4[1]]),
    avgOrNull([hours4[2], hours4[3]]),
    avgOrNull([hours4[4], hours4[5]]),
    avgOrNull([hours4[6], hours4[7]]),
  ];

  const dowPattern = data?.dayOfWeekPattern ?? [];
  const days = dowPattern.map((d) => d.avgActiveDurationSec != null ? d.avgActiveDurationSec / 60 : null);
  const dlab = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

  const tr = data?.trend;
  const slope = tr?.slope ?? null;
  const ci = tr?.ci95;
  const ciText = ci ? `[${fmtNum(ci[0], 2)}, ${fmtNum(ci[1], 2)}]` : null;
  const trendWord = tr?.rating === "improving" ? "улучшающийся" : tr?.rating === "degrading" ? "ухудшающийся" : tr?.rating === "stable" ? "стабильный" : "недостаточно данных";
  const history = data?.history ?? [];

  if (!data) {
    return (
      <div style={{ padding: "12px", color: "var(--muted)", fontSize: 12 }}>
        Загрузка тренда маршрута…
      </div>
    );
  }

  return (
    <>
      <div className="cmp-grid">
        <div className="cmp-cell">
          <b>{avgMin != null ? fmtNumber(avgMin) : "—"} мин</b>
          <span>среднее время</span>
        </div>
        <div className="cmp-cell">
          <b className="c-plum">{bestMin != null ? fmtNumber(bestMin) : "—"} мин</b>
          <span>лучшее</span>
        </div>
        <div className="cmp-cell">
          <b className="c-red">{worstMin != null ? fmtNumber(worstMin) : "—"} мин</b>
          <span>худшее</span>
        </div>
      </div>
      <p className="acc-note" style={{ margin: "0 0 4px" }}>
        Стабильность времени: <b>±{stdDevMin != null ? fmtNumber(stdDevMin) : "—"} мин</b> —{" "}
        {stdDevMin == null ? "—" : stdDevMin <= 5 ? "высокопредсказуемый" : stdDevMin <= 10 ? "предсказуемый" : "непостоянный"} маршрут ({routeGroup.sessionCount} поездок).
      </p>
      <div className="heat-title">Зависимость от времени суток</div>
      <div className="heat heat-4c">
        {hours4Agg.map((v, k) => {
          const col = heatColor(v, avgMin ?? 0);
          const val = v == null ? "—" : `${fmtNumber(v)} мин`;
          const tip = `${periodLabels[k]}: ${v == null ? "нет поездок" : `${fmtNumber(v)} мин в среднем`}`;
          return (
            <i key={k} style={{ background: col }} data-tip={tip}>
              {val}
              <small>{periodLabels[k]}</small>
            </i>
          );
        })}
      </div>
      <div className="heat-title">Зависимость от дня недели</div>
      <div className="heat heat-7c">
        {days.map((v, k) => {
          const col = heatColor(v, avgMin ?? 0);
          return (
            <i
              key={k}
              style={{ background: col }}
              data-tip={`${dlab[k]}: ${v == null ? "нет поездок" : `${fmtNumber(v)} мин в среднем (среднее по маршруту ${avgMin != null ? fmtNumber(avgMin) : "—"} мин)`}`}
            >
              {v == null ? "—" : fmtNumber(v)}
              <small>{dlab[k]}</small>
            </i>
          );
        })}
      </div>
      {slope == null ? (
        <>
          <div className="heat-title">Тренд времени</div>
          <p className="acc-note" style={{ margin: 0 }}>
            Недостаточно поездок для тренда (минимум 8, сейчас {history.length}).
          </p>
        </>
      ) : (
        <>
          <div className="heat-title">Тренд времени</div>
          <RouteTrendSvg trend={data} />
          <p className="trend-cap">
            Наклон <b>{slope > 0 ? "+" : slope < 0 ? "−" : "±"}{fmtNum(Math.abs(slope), 1)} сек/день</b> · доверительный интервал 95%: <b>{ciText ?? "—"}</b> — {trendWord} тренд. Пунктир — линия тренда, точки — ваши поездки.
          </p>
        </>
      )}
    </>
  );
}

function avgOrNull(values: (number | null)[]): number | null {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((s, v) => s + v, 0) / valid.length;
}

function RouteTrendSvg({ trend }: { trend: RouteTrendData }) {
  const history = trend.history ?? [];
  const pts = history.map((h) => h.activeDurationSec / 60); // мин
  if (pts.length < 2) {
    return <div style={{ color: "var(--muted)", fontSize: 12, padding: 8 }}>Недостаточно точек ({pts.length})</div>;
  }
  const mn = Math.min(...pts);
  const mx = Math.max(...pts);
  const rg = Math.max(1, mx - mn + 4);
  const W = 320, H = 84, pad = 6;
  const npts = pts.length;
  const xy = pts.map((p, i) => [
    pad + (i * (W - 2 * pad)) / Math.max(1, npts - 1),
    H - pad - ((p - mn + 2) / rg) * (H - 2 * pad),
  ] as [number, number]);
  const poly = xy.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  // Линия тренда — соединяет первую и последнюю точку регрессии Theil-Sen
  const tr = trend.trend;
  const y1 = xy[0][1];
  const y2 = xy[xy.length - 1][1];
  return (
    <svg className="trend-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={poly} fill="none" stroke="#A85D8A" strokeWidth="1.6" />
      {tr?.slope != null && (
        <line x1={pad} y1={y1.toFixed(1)} x2={W - pad} y2={y2.toFixed(1)} stroke="#8E2D4E" strokeWidth="1.6" strokeDasharray="5 4" />
      )}
      {xy.map((p, i) => (
        <circle key={i} cx={p[0].toFixed(1)} cy={p[1].toFixed(1)} r="2" fill="#8E2D4E" />
      ))}
    </svg>
  );
}

// === Блок 11: Качество данных (LIVE v2.10.1) ===
// Источник: stats.methodology.* — все 4 метрики качества (§11.1–§11.6).
// v2.31.0: подписи рейтинга надёжности — русские (high→«высокая» и т.д.);
// в период-режиме рейтинг считается от среднего value по порогам §11.6
// (раньше туда попадал eco-рейтинг «плавно/умеренно»).
const REL_RATING_RU: Record<string, string> = {
  high: "высокая",
  medium: "средняя",
  low: "низкая",
  unreliable: "ненадёжная",
  insufficient_data: "недостаточно данных",
};
function DataQualityBlock({ stats, aggregated = false }: { stats: SessionStats | null | undefined; aggregated?: boolean }) {
  void aggregated; // качество данных в период-режиме — средние по поездкам
  // v2.41.0 (P1, m-21): дневной бюджет D1 — из АВТОРИТЕТНОГО метра шлюза
  // (/health → d1Quota.rowsReadToday, KV-ключ quota:day: шлюза). Счётчик
  // ПРИЛОЖЕНИЯ d1_rows_read_total умирает с ресайклами Render и не видит
  // чтений других изолейтов (4,49 млн vs 510 тыс. — m-21) — больше НЕ показываем.
  // useHealth уже опрашивается лейаутом каждые 30 с — тот же запрос, ноль лишних.
  const health = useHealth();
  const d1 = health.data?.d1Quota;
  const d1Pct = d1?.readPct ?? null;
  // v2.10.1: Все значения из live API; fallback только при отсутствии stats (загрузка).
  const completeness = stats?.methodology?.completenessScore ?? null;
  const reliability = stats?.methodology?.sessionReliability;
  const reliabilityLabel = reliability?.rating ? (REL_RATING_RU[reliability.rating] ?? reliability.rating) : "—";
  const reliabilityCls = (reliability?.value ?? 0) >= 0.85 ? "c-plum" : (reliability?.value ?? 0) >= 0.5 ? "c-amber" : "c-red";
  // v2.31.0 (MAJ-3): единая единица — точек/СЕК. Методология (§11.1) считает
  // точек/МИН (60 при 1 Гц) — в одиночном режиме делим на 60; период-агрегат
  // (v4-hooks) уже считает точек/сек. Раньше одиночная запись показывала
  // «60,0/с» (завышение в 60 раз) при той же подписи, что и период.
  const pointDensityRaw = stats?.methodology?.pointDensity ?? null;
  const pointDensityPerSec = aggregated ? pointDensityRaw : pointDensityRaw != null ? pointDensityRaw / 60 : null;
  const gapCount = stats?.methodology?.gapCount ?? 0;
  const gapTotalSec = (stats?.methodology?.gapTotalDurationMs ?? 0) / 1000;
  const accuracyP90 = stats?.methodology?.accuracyP90 ?? null;
  // v2.10.1: доп метрики — driftScore (компонент надёжности), plausibilityScore, activeIdleTime
  const driftScore = reliability?.driftScore ?? null;
  const plausibility = reliability?.plausibilityScore ?? null;
  const activeIdleTime = stats?.methodology?.activeTrip?.activeIdleTime ?? null;
  // v2.40.7 (N-3): фантомная дистанция, срезанная фильтром GPS-телепортов
  const teleportM = stats?.teleportDistanceM ?? 0;

  if (!stats || !stats.methodology) {
    return (
      <details className="acc">
        <summary>
          <span className="sec-num">11</span>Качество данных
          <span className="acc-badge">загрузка…</span>
          <i className="chev">›</i>
        </summary>
      </details>
    );
  }

  return (
    <details className="acc">
      <summary>
        <span className="sec-num">11</span>Качество данных
        <span className="acc-badge">
          надёжность: {reliability ? (REL_RATING_RU[reliability.rating] ?? reliability.rating) : "—"}
        </span>
        <i className="chev">›</i>
      </summary>
      <div className="acc-body">
        <div className="prog-row">
          <div className="prog-head">
            <span>
              <span data-tip="Полнота данных | Доля времени, за которую есть точки GPS | Выше 85% — данным можно доверять">
                Полнота данных
              </span>
            </span>
            <b>{completeness != null ? `${Math.round(completeness)}%` : "—"}</b>
          </div>
          <div className="prog">
            <div style={{ width: `${completeness != null ? Math.round(completeness) : 0}%` }} />
          </div>
        </div>
        <div className="stats-grid" style={{ marginTop: 0 }}>
          <Stat
            value={reliability ? reliabilityLabel : "—"}
            cls={reliabilityCls}
            tip="Надёжность записи | Сводная оценка качества GPS: дрейф и правдоподобие скорости | Выше 0,85 — высокая · 0,5–0,85 — средняя · ниже 0,5 — низкая"
            label="Надёжность записи"
          />
          <Stat
            value={pointDensityPerSec != null ? `${fmtNum(pointDensityPerSec, 1)}/с` : "—"}
            cls={pointDensityPerSec == null ? "c-faint" : pointDensityPerSec >= 1 ? "c-plum" : pointDensityPerSec >= 0.5 ? "c-amber" : "c-red"}
            tip="Плотность точек | Сколько точек GPS приходится на секунду записи | Выше 1/с — достаточно для анализа манёвров (1 Гц — норма для телефона)"
            label="Плотность точек"
          />
          <Stat
            value={`${gapCount} · ${fmtNumber(gapTotalSec)} сек`}
            cls={gapCount === 0 ? "c-plum" : gapCount <= 3 ? "c-amber" : "c-red"}
            tip="Пропуски сигнала | Количество пауз в данных GPS и их суммарная длина | Пауза — интервал длиннее 30 секунд"
            label="Пропуски сигнала"
          />
          {teleportM > 0 ? (
            <Stat
              value={`${fmtNumber(teleportM / 1000)} км`}
              cls={teleportM < 1000 ? "c-amber" : "c-red"}
              tip="GPS-телепорты | Дистанция, выброшенная фильтром правдоподобия: интервалы, где перемещение требует скорости выше 200 км/ч (физически невозможно) | Появляется только у записей с глитчами позиционирования — основные KPI (дистанция/средняя) уже очищены"
              label="Срезано телепортов"
            />
          ) : null}
          <Stat
            value={accuracyP90 != null ? `${fmtNum(accuracyP90, 1)} м` : "—"}
            cls={accuracyP90 == null ? "c-faint" : accuracyP90 <= 10 ? "c-plum" : accuracyP90 <= 25 ? "c-amber" : "c-red"}
            tip="Точность GPS (P90) | 9 из 10 точек точнее этого значения | До 10 м — хорошо для города"
            label="Точность P90"
          />
          {driftScore != null ? (
            <Stat
              value={fmtNum(driftScore, 2)}
              cls={driftScore <= 0.15 ? "c-plum" : driftScore <= 0.3 ? "c-amber" : "c-red"}
              tip="Дрейф GPS | Насколько точки «расползаются» вокруг реального положения при стоянке | 0 — идеально · до 0,15 — норма · выше — проблема"
              label="Дрейф GPS"
            />
          ) : null}
          {plausibility != null ? (
            <Stat
              value={fmtNum(plausibility, 2)}
              cls={plausibility >= 0.85 ? "c-plum" : plausibility >= 0.5 ? "c-amber" : "c-red"}
              tip="Правдоподобие скорости | Насколько реалистичны рассчитанные скорости | 1,0 — все возможны · ниже — есть нереалистичные"
              label="Правдоподобие скор."
            />
          ) : null}
          {activeIdleTime != null ? (
            <Stat
              value={`${fmtNumber(activeIdleTime / 60)} мин`}
              tip="Остановки в поездке | Светофоры, ожидание, парковка — без пауз до старта и после финиша | Меньше — лучше"
              label="Активные стоянки"
            />
          ) : null}
          {d1?.meter === "gateway-kv" && d1.rowsReadToday != null ? (
            <Stat
              value={d1Pct != null ? `${fmtNum(d1Pct, 1)}%` : "—"}
              cls={d1Pct == null ? "c-faint" : d1Pct < 50 ? "c-plum" : d1Pct <= 80 ? "c-amber" : "c-red"}
              tip={`Дневной бюджет D1 | ${fmtNumber(d1.rowsReadToday)} из ${fmtNumber(d1.readLimit ?? 5_000_000)} строк чтения за UTC-сутки по метру шлюза (учитывает ВСЕ изоляты: приложение, cron, бэкапы) | Сброс 00:00 UTC`}
              label="Бюджет D1 (день)"
            />
          ) : null}
        </div>
      </div>
    </details>
  );
}
