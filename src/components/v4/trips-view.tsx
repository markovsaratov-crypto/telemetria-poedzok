// src/components/v4/trips-view.tsx — вкладка Поездки v4.
// LIVE: /api/sessions (useSessions) + /api/sessions/[id]/stats (useSessionStats per row).
// NO mock data — shows real sessions from the database only.
//
// v2.14.0 (Ф1): соседние записи ОДНОГО устройства с паузой < 10 минут
// склеиваются в одну карточку-поездку. iOS при блокировке экрана сворачивает
// SensorLogger → сервер режет одну поездку на сессии (разрыв пуша >60с =
// новая сессия); кейс 02.09: вечерняя поездка = 5 кусков, «где поездка?».
// Аналитика и API НЕ меняются — склейка только на экране списка.
//
// v2.14.0 (Ф2): живое обновление — useSessions опрашивает сервер каждые 30с
// при активной вкладке; у идущей записи статы обновляются каждые 15с
// (useSessionStats {live}); чип «идёт запись» пульсирует (chip-live).
//
// v2.15.0 (sync): параметры склеенной поездки синхронизированы с «Аналитикой» —
// те же формулы, что в период-агрегате (v4-hooks.ts):
//   длительность = Σ длительностей записей (§4.1) — как KPI «Длительность»/«всего»;
//   «в поездке» = Σ активных частей (§4.11) — как «в поездках» в шапке;
//   ср. скорость = Σ дистанций / Σ активных (§4.3 + §4.11, FIX-C1);
//   EcoScore = взвешенное среднее по активной длительности (wavg).
// Раньше карточка показывала span «от старта первой до конца последней» (паузы
// между записями раздували «2 ч» до «4 ч 51 мин») и ср. = Σдист/Σдвижения —
// цифры расходились с «Аналитикой» за тот же день. Span остался отдельной
// строкой «От старта до финиша».

"use client";

import * as React from "react";
import { savedTrip } from "@/lib/saved-trip";
import { ZipImport } from "@/components/zip-import";
import { useSessions, useSessionStats, useSessionsStatsBatch, isStatsBatchCovered, useReverseGeocode, SESSION_STATUS_RU, type SessionStats } from "@/lib/hooks";
import { useQuery } from "@tanstack/react-query";
import { api, type TripStats, type SessionListItem } from "@/lib/api-client"; // v2.39.0 (§A5): api — prefetch trip-stats
import { useTrips, useDeleteTrip } from "@/lib/trip-hooks"; // v2.26.0: ПОЕЗДКИ сервера; v2.30.0: удаление
import { ShareButton } from "@/components/v4/share-button"; // v2.38.1 (ревью F22): вход в share-фичу
import { ecoCls, ecoBandLabel, ecoBadgeTip } from "@/lib/v4-utils";
import { fmtSecFull, fmtDurMin, fmtNumber, pluralRu } from "@/lib/format";
import { bindTips } from "./use-v4-tipbox";

// v2.14.0 (Ф1): пауза между записями одного устройства, при которой записи
// считаются ОДНОЙ поездкой. 10 минут — консервативно: реальные паузы
// «заглянул в магазин / постоял в пробке без точек» короче, а отдельные
// поездки (утром и вечером) разделены часами.
// v2.31.0 (MIN-11): 10 → 15 минут — порог легаси-склейки выровнен с серверными
// Trip (TRIP_SPLIT_SEC = 900 с): до этого фолбэк-режим «Поездок» склеивал строже
// сервера, а подписи обещали одно и то же «одну поездку».
const TRIP_MERGE_GAP_MS = 15 * 60_000;

// v2.28.0: подсказка бейджа при ОТСУТСТВИИ оценки (мало данных) — раньше
// висел общий текст про шкалу, не объясняя, почему «—». Пороги защиты — §7.3.
const ECO_NO_DATA_TIP =
  "Оценка плавности не рассчитана | Нужно: движение не меньше 500 м, 60 сек активной поездки и 60 точек GPS | Запись-«хвост» без активной поездки оценку не получает";

// v2.28.0: подсказка ПОКА статы грузятся — data-tip на бейдже есть ВСЕГДА:
// bindTips() биндит только элементы с [data-tip] на момент вызова, а его
// эффекты не зависят от загрузки статов — с undefined-атрибутом тултип
// на бейдже не появился бы вовсе. Значение атрибута обновится на лету,
// обработчик читает его в момент ховера.
const ECO_LOADING_TIP =
  "Плавность вождения (EcoScore) | Статы этой поездки ещё загружаются — подождите пару секунд | Зоны: 80+ плавно · 60–79 умеренно · 40–59 резко · ниже 40 очень резко";

// v2.28.0: «улица, город» для строки «откуда» (запрос владельца). Город
// дописывается, только если его ещё нет в короткой подписи — fallback-подписи
// shortAddress бывают «район» или сам город, дубликат «Энгельс, Энгельс»
// не нужен. Сравнение по ЦЕЛЫМ токенам (не подстрокам): «улица
// Энгельсская» не должна глотать город «Энгельс» (иначе город не
// дописывалсяся бы ровно в кросс-городских кейсах — Саратов/Энгельс).
function withCity(short: string, city: string | null | undefined): string {
  if (!city) return short;
  const tokens = short
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const cityNorm = city.toLowerCase().trim();
  if (tokens.includes(cityNorm)) return short;
  return `${short}, ${city}`;
}

interface SessionGroup {
  device: string;
  /** asc по startTime — хронологический порядок показа */
  sessions: SessionListItem[];
}

// Список от API отсортирован по startTime desc (сначала новые). Идём от новых
// к старым: сессия присоединяется к последней группе, если она того же
// устройства и «стык» (начало старшей записи группы − конец текущей сессии)
// меньше TRIP_MERGE_GAP_MS. Внутри группы порядок разворачиваем в asc.
function groupIntoTrips(list: SessionListItem[]): SessionGroup[] {
  const groups: Array<{ device: string; sessions: SessionListItem[] }> = [];
  for (const s of list) {
    const cur = groups[groups.length - 1];
    if (cur && cur.device === s.deviceId) {
      // cur.sessions в desc-порядке: последняя — самая старая запись группы.
      const boundary = cur.sessions[cur.sessions.length - 1];
      const boundaryStart = new Date(boundary.startTime).getTime();
      const sEnd = new Date(s.endTime ?? s.startTime).getTime();
      if (
        Number.isFinite(boundaryStart) &&
        Number.isFinite(sEnd) &&
        boundaryStart - sEnd < TRIP_MERGE_GAP_MS
      ) {
        cur.sessions.push(s);
        continue;
      }
    }
    groups.push({ device: s.deviceId, sessions: [s] });
  }
  return groups.map((g) => ({ device: g.device, sessions: [...g.sessions].reverse() }));
}

/** v2.23.0: данные зарегистрированного пользователя — для карточки «Подключение телефона» */
export interface TripsUserInfo {
  email: string;
  ingestToken: string;
}

export function TripsView({
  onGoAdmin,
  userInfo,
}: {
  onGoAdmin?: () => void;
  userInfo?: TripsUserInfo;
}) {
  // v2.26.0 (ТЗ §11): ПОЕЗДКИ СЕРВЕРА — канонический список /api/trips.
  // Склейка больше не клиентская эвристика: поездка назначается сервером
  // (trip-grouping, каноническое правило §4 ТЗ). Легаси-рендер записей остаётся
  // фолбэком на expand-фазе (TRIP_ENABLED=false / поездок ещё нет) — регрессионно
  // безопасный переход (§13 ТЗ).
  const tripsQ = useTrips({ limit: 50 });
  const serverTrips = tripsQ.data?.trips ?? [];
  const serverTripsActive =
    tripsQ.isSuccess && tripsQ.data?.disabled !== true && serverTrips.length > 0;

  const ref = React.useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const sessions = useSessions({ limit: 50 }, { enabled: !tripsQ.isPending && !serverTripsActive });
  // v2.28.0: биндим тултипы ПОСЛЕ КАЖДОГО рендера (как в telematika-layout):
  // bindTips идемпотентен (__v4TipBound), а тело карточки дорисовывается
  // после прихода per-trip статов — которых нет в deps. Со старыми deps
  // [openId, sessions.data, tripsQ.data] новые [data-tip]-элементы
  // («откуда», Stat-лейблы) оставались без тултипов до сворачивания карточки.
  React.useEffect(() => {
    if (ref.current) bindTips(ref.current);
  });

  const list: SessionListItem[] = sessions.data?.sessions ?? [];
  const isLoading = sessions.isLoading && !sessions.data;
  const isError = sessions.isError;
  // v2.14.0 (Ф1): группы-поездки — мемо, чтобы не пересчитывать на каждый рендер
  const groups = React.useMemo(() => groupIntoTrips(list), [list]);
  // v2.39.0 (§A5): окно рендера легаси-списка групп
  const [visibleGroups, showMoreGroups] = useWindowedCount(groups.length, TRIPS_WINDOW_INITIAL, TRIPS_WINDOW_STEP);

  // v2.17.0 (батч-статс): статы ВСЕХ записей вкладки — одним GET /api/stats/batch
  // (вместо N× /api/sessions/[id]/stats, что на проде давало 40–60 с полной
  // загрузки). Ответ просеивается в кэш ["session-stats", id] (хук внутри),
  // карточки/агрегаторы читают его без собственных запросов (coverage в
  // useSessionStats). Пока первый батч в полёте — держим скелетон; сбой или
  // 25-секундный watchdog → рендерим карточки как раньше (поштучная загрузка).
  // v2.17.2: если все id уже покрыты свежим батчем (префетч лейаута /
  // период-агрегат «Аналитики» уже просеяли кэш) — карточки рендерятся
  // мгновенно, не дожидаясь своего запроса.
  const ids = React.useMemo(() => list.map((s) => s.id), [list]);
  const statsBatch = useSessionsStatsBatch(ids);
  const [batchWatchdog, setBatchWatchdog] = React.useState(false);
  React.useEffect(() => {
    setBatchWatchdog(false);
    if (statsBatch.data != null || statsBatch.isError) return;
    const t = window.setTimeout(() => setBatchWatchdog(true), 25_000);
    return () => window.clearTimeout(t);
  }, [statsBatch.data, statsBatch.isError]);
  const allCovered = ids.length > 0 && ids.every((id) => isStatsBatchCovered(id));
  const waitingForStats =
    ids.length > 0 &&
    statsBatch.data == null &&
    !statsBatch.isError &&
    !batchWatchdog &&
    !allCovered;
  // Рефреш показателя «свежести» раз в минуту (чтобы часы без перезагрузки обновлялись)
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div ref={ref}>
      {userInfo && <PersonalIngestCard user={userInfo} />}
      {/* v2.26.0: СЕРВЕРНЫЕ ПОЕЗДКИ — приоритетный рендер (ТЗ §11) */}
      {serverTripsActive ? (
        <TripsServerView
          trips={serverTrips}
          isLoading={tripsQ.isLoading}
          isError={tripsQ.isError}
          onGoAdmin={onGoAdmin}
          openId={openId}
          setOpenId={setOpenId}
        />
      ) : isError ? (
        <div className="card" style={{ padding: "20px", color: "var(--red)", fontSize: 13 }}>
          Не удалось загрузить список поездок. Попробуйте обновить страницу.
        </div>
      ) : isLoading || waitingForStats ? (
        // v2.17.0: waitingForStats — статы едут одним батч-запросом; скелетон
        // держим до его завершения (или watchdog 15с → карточки грузятся сами)
        <TripsSkeleton />
      ) : list.length === 0 ? (
        <div
          className="card"
          style={{
            padding: "32px 20px",
            textAlign: "center",
            color: "var(--muted)",
          }}
        >
          <div
            style={{
              fontSize: 14,
              fontWeight: 600,
              color: "var(--text)",
              marginBottom: 8,
            }}
          >
            Поездок пока нет
          </div>
          <div style={{ fontSize: 12, lineHeight: 1.6 }}>
            {/* v2.24.0: подсказка зависит от роли — для зарегистрированного
                пользователя вкладки «Админ» нет: карточка «Подключение телефона»
                вверху, «Импорт из ZIP» — в конце списка; владельцу/админу
                остаётся старый путь. */}
            {userInfo ? (
              <>
                Скопируйте адрес из карточки «Подключение телефона» выше и
                вставьте его в SensorLogger (HTTP Push) — поездки будут
                появляться здесь автоматически. Пропущенные поездки можно
                вернуть: экспортируйте логи из SensorLogger в ZIP и загрузите
                в карточку «Импорт из ZIP архива».
              </>
            ) : (
              <>
                Импортируйте CSV/ZIP через вкладку «Админ» → раздел «Импорт
                данных» или подключите SensorLogger к{" "}
                <code>/api/ingest/sensorlogger</code> — поездки появятся здесь
                автоматически.
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <StaleDataBanner list={list} onGoAdmin={onGoAdmin} />
          <TripsSummary list={list} groups={groups} />
          {/* v2.39.0 (§A5): окно рендера легаси-списка (группы записей) —
              серверный список выше приоритетен, фолбэк-режим тоже не должен
              рендерить всё сразу при росте лимита */}
          {groups.slice(0, visibleGroups).map((g) =>
            g.sessions.length === 1 ? (
              <TripCard
                key={g.sessions[0].id}
                session={g.sessions[0]}
                isOpen={openId === g.sessions[0].id}
                onToggle={() =>
                  setOpenId(openId === g.sessions[0].id ? null : g.sessions[0].id)
                }
              />
            ) : (
              <GroupedTripCard
                key={`g:${g.sessions[0].id}`}
                group={g}
                isOpen={openId === `g:${g.sessions[0].id}`}
                onToggle={() =>
                  setOpenId(openId === `g:${g.sessions[0].id}` ? null : `g:${g.sessions[0].id}`)
                }
              />
            )
          )}
          {visibleGroups < groups.length ? (
            <LoadMore onMore={showMoreGroups} remaining={groups.length - visibleGroups} />
          ) : null}
        </>
      )}
      {/* v2.26.2: импорт ZIP для зарегистрированных пользователей — восстановление
          поездок, не дошедших по push (SensorLogger хранит логи локально; архив
          экспортируется из приложения и загружается здесь; сессии привязываются
          к аккаунту импортёра — тот же скоуп, что у инжеста по личному токену).
          Перенесён ПОД список поездок по требованию владельца (12.09, скрин):
          раньше карточка закрывала собой список поездок. */}
      {userInfo && (
        <div style={{ marginTop: 12 }}>
          <ZipImport />
        </div>
      )}
    </div>
  );
}

// Баннер «данные не обновлялись»: появляется, если последняя сессия старше 24 ч.
// Отвечает на вопрос «почему не подтягиваются новые поездки» прямо в UI:
// поездки попадают сюда только через ingest-канал (SensorLogger → /api/ingest/sensorlogger).
function StaleDataBanner({
  list,
  onGoAdmin,
}: {
  list: SessionListItem[];
  onGoAdmin?: () => void;
}) {
  if (list.length === 0) return null;
  const latest = Math.max(
    ...list.map((s) => new Date(s.endTime ?? s.startTime).getTime())
  );
  const hours = (Date.now() - latest) / 3_600_000;
  if (hours < 24) return null;

  const days = Math.floor(hours / 24);
  const label =
    days >= 1
      ? `${days} ${days === 1 ? "день" : days < 5 ? "дня" : "дней"}`
      : `${Math.floor(hours)} ч`;
  const latestStr = new Date(latest).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div className="stale-banner" role="status">
      <div className="stale-banner-main">
        <b>Новых загрузок нет уже {label}</b>
        <span>
          Последняя поездка — {latestStr}. Список обновляется только когда
          SensorLogger на iPhone отправляет данные на сервер. Если вы
          записывали поездки, но их здесь нет — канал загрузки нужно
          проверить.
        </span>
      </div>
      {onGoAdmin ? (
        <button
          type="button"
          className="stale-banner-btn"
          onClick={onGoAdmin}
        >
          Диагностика канала →
        </button>
      ) : null}
    </div>
  );
}

function TripsSkeleton() {
  return (
    <>
      <div className="card tsum" aria-busy="true" aria-label="Загрузка сводки поездок">
        <div className="tsum-main">
          <b>— поездок</b>
          <span>загрузка списка…</span>
        </div>
        <div className="tsum-stats">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i}>
              <b style={{ color: "var(--faint)" }}>—</b>
              <span>—</span>
            </div>
          ))}
        </div>
      </div>
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="trip"
          style={{ opacity: 0.5 }}
          aria-hidden="true"
        >
          <div className="trip-head">
            <div className="trip-date">
              <b>—</b>
              <span>—</span>
              <small>—</small>
            </div>
            <div className="trip-info">
              <div className="t-route">загрузка…</div>
              <div className="t-sub">—</div>
            </div>
            <div className="t-eco">
              <b>—</b>
              <small>—</small>
            </div>
            <i className="chev">›</i>
          </div>
        </div>
      ))}
    </>
  );
}

function TripsSummary({
  list,
  groups,
}: {
  list: SessionListItem[];
  groups: SessionGroup[];
}) {
  // Per-session stats are fetched in hidden <SummaryAggregator> child which
  // accumulates totals in a ref map and pushes the aggregate up via onAgg.
  const [agg, setAgg] = React.useState<{
    totalDurMin: number;
    // v2.15.0 (sync): Σ активных частей (§4.11) — «в поездках», как в шапке Аналитики
    totalActiveMin: number;
    totalDistKm: number;
    // v2.15.0 (sync): EcoScore wavg по активной длительности (как период-агрегат)
    ecoWSum: number;
    ecoW: number;
    // v2.12.0 (D-4): сколько сессий уже посчитано — пока не все, сводка помечена
    // «считаем…» (раньше частичные суммы выглядели как финальные и «росли» на глазах)
    loadedCount: number;
  }>({ totalDurMin: 0, totalActiveMin: 0, totalDistKm: 0, ecoWSum: 0, ecoW: 0, loadedCount: 0 });

  const avgEco = agg.ecoW > 0 ? Math.max(0, Math.min(100, Math.round(agg.ecoWSum / agg.ecoW))) : null;
  const computing = agg.loadedCount < list.length;

  return (
    <>
      <SummaryAggregator list={list} onAgg={setAgg} />
      <div className="card tsum">
        <div className="tsum-main">
          {/* v2.14.0 (Ф1): считаем ПОЕЗДКИ (склеенные группы), рядом — сколько
              в них записей. Раньше «12 поездок» при 5 кусках одной поездки. */}
          <b
            data-tip="Что считается одной поездкой | Записи с паузами короче 15 минут объединяются в одну поездку | Телефон иногда приостанавливает приложение, и запись делится на части — здесь они показаны вместе"
          >
            {fmtNumber(groups.length)} {pluralRu(groups.length, ["поездка", "поездки", "поездок"])}
            {groups.length < list.length ? (
              <span style={{ color: "var(--muted)", fontWeight: 500 }}>
                {" "}· {fmtNumber(list.length)} {pluralRu(list.length, ["запись", "записи", "записей"])}
              </span>
            ) : null}
          </b>
          <span>
            последняя:{" "}
            {list[0]
              ? new Date(list[0].startTime).toLocaleDateString("ru-RU", {
                  day: "2-digit",
                  month: "short",
                })
              : "—"}
            {computing ? " · считаем сводку…" : ""}
          </span>
        </div>
        <div className="tsum-stats">
          <div>
            <b>{agg.totalDistKm > 0 ? agg.totalDistKm.toFixed(1).replace(".", ",") : "—"}</b>
            <span>км всего</span>
          </div>
          <div>
            {/* v2.15.0 (sync): «в поездках» = Σ активных частей записей (§4.11) —
                та же метрика, что «в поездках» в шапке Аналитики. Раньше здесь
                была Σ полных длительностей (§4.1): подпись обещала активное
                время, а число содержало стоянки-хвосты. Fallback на Σ записей —
                когда активной части нет ни у одной записи. */}
            <b>
              {agg.totalActiveMin > 0
                ? fmtDurMin(agg.totalActiveMin)
                : agg.totalDurMin > 0
                  ? fmtDurMin(agg.totalDurMin)
                  : "—"}
            </b>
            <span>в поездках</span>
          </div>
          <div>
            <b>{avgEco ?? "—"}</b>
            <span>средняя плавность</span>
          </div>
          <div>
            {/* v2.12.0 (D-1): фактические строки GpsPoint (не денормализованный
                pointCount — он расходился: Σ 15 266 vs факт 15 148) + разделители */}
            <b>{fmtNumber(list.reduce((s, x) => s + (x.pointCountActual ?? x.pointCount ?? 0), 0))}</b>
            <span>GPS-точек</span>
          </div>
        </div>
      </div>
    </>
  );
}

// Hidden helper — fetches per-session stats and aggregates totals.
// ——— v2.39.0 (§A5, docs/OPTIMIZATION-PROPOSAL.md): фронтенд-скорость ———
// Длинные списки рендерятся ОКНОМ (первые N карточек, автодозагрузка
// IntersectionObserver'ом + кнопкой-фолбэком) без новых npm-пакетов; строки
// получают CSS content-visibility:auto + contain-intrinsic-size — браузер
// пропускает layout/paint карточек вне вьюпорта (INP/LCP на мобильных).
// Константы §A5 (окно/шаг/запас прогрева скролла):
const TRIPS_WINDOW_INITIAL = 8; // первые N карточек списка
const TRIPS_WINDOW_STEP = 8; // дозагрузка порциями
const FRAGMENTS_WINDOW_INITIAL = 40; // строки-фрагменты раскрытой группы
const FRAGMENTS_WINDOW_STEP = 40;
const LOAD_MORE_ROOT_MARGIN = "600px"; // предзагрузка до появления в вьюпорте

/** Общий style-объект карточки: content-visibility + стабильный скроллбар. */
const TRIP_CARD_CV_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 96px",
};
/** Строка-фрагмент (легче карточки — меньше intrinsic). */
const FRAG_ROW_CV_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 36px",
};

/** Окно рендера: [visibleCount, showMore]; реакция на рост/смену источника. */
function useWindowedCount(total: number, initial: number, step: number): [number, () => void] {
  const [count, setCount] = React.useState(Math.min(initial, Math.max(total, 1)));
  React.useEffect(() => {
    setCount((c) => (total < initial ? Math.max(c, total) : Math.min(Math.max(c, initial), Math.max(total, initial))));
  }, [total, initial]);
  return [Math.min(count, total), () => setCount((c) => Math.min(c + step, total))];
}

/** Автодозагрузка: IntersectionObserver на сентинеле + кнопка-фолбэк. */
function LoadMore({ onMore, remaining }: { onMore: () => void; remaining: number }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onMore();
      },
      { rootMargin: LOAD_MORE_ROOT_MARGIN }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [onMore]);
  return (
    <div style={{ display: "flex", justifyContent: "center", padding: "14px 0" }}>
      <button
        type="button"
        className="stale-banner-btn"
        onClick={onMore}
        aria-label={`Показать ещё ${remaining} ${pluralRu(remaining, ["запись", "записи", "записей"])}`}
      >
        Показать ещё {remaining}
      </button>
      <div ref={ref} aria-hidden="true" style={{ width: 1, height: 1 }} />
    </div>
  );
}

function SummaryAggregator({
  list,
  onAgg,
}: {
  list: SessionListItem[];
  onAgg: (a: {
    totalDurMin: number;
    // v2.15.0 (sync): Σ активных частей (§4.11) — «в поездках» как в Аналитике
    totalActiveMin: number;
    totalDistKm: number;
    // v2.15.0 (sync): EcoScore wavg по активной длительности (как период-агрегат)
    ecoWSum: number;
    ecoW: number;
    loadedCount: number;
  }) => void;
}) {
  // Track all loaded stats in a ref map to accumulate without losing prior values.
  const loadedRef = React.useRef<Map<string, SessionStats>>(new Map());

  // Стабильный колбэк: без useCallback inline-стрелка в render создаёт новую
  // ссылку → useEffect в AggregatorRow срабатывает на каждый рендер →
  // setState-цикл («Maximum update depth exceeded»).
  const handleLoaded = React.useCallback(
    (id: string, stats: SessionStats) => {
      loadedRef.current.set(id, stats);
      let totalDurMin = 0;
      // v2.15.0 (sync): Σ активных частей (§4.11)
      let totalActiveMin = 0;
      let totalDistKm = 0;
      // v2.15.0 (sync): EcoScore — взвешенное среднее по активной длительности
      let ecoWSum = 0;
      let ecoW = 0;
      for (const v of loadedRef.current.values()) {
        totalDurMin += (v.duration ?? 0) / 60;
        const at = v.methodology?.activeTrip;
        if (at?.hasActiveTrip) totalActiveMin += at.activeDuration / 60;
        totalDistKm += (v.distance ?? 0) / 1000;
        const ecoVal = v.methodology?.ecoScore?.value;
        if (ecoVal != null && Number.isFinite(ecoVal)) {
          const w = at?.hasActiveTrip ? Math.max(0, at.activeDuration) : 0;
          ecoWSum += ecoVal * w;
          ecoW += w;
        }
      }
      // v2.12.0 (D-4): передаём и число посчитанных сессий — сводка честно
      // помечает незавершённый расчёт
      onAgg({ totalDurMin, totalActiveMin, totalDistKm, ecoWSum, ecoW, loadedCount: loadedRef.current.size });
    },
    [onAgg]
  );

  return (
    <div style={{ display: "none" }} aria-hidden="true">
      {list.map((s) => (
        <AggregatorRow key={s.id} id={s.id} onLoaded={handleLoaded} />
      ))}
    </div>
  );
}

function AggregatorRow({
  id,
  live,
  onLoaded,
}: {
  id: string;
  // v2.14.0 (Ф2): live=true → статистика обновляется каждые 15с (идущая запись)
  live?: boolean;
  onLoaded: (id: string, stats: SessionStats) => void;
}) {
  const stats = useSessionStats(id, { live });
  React.useEffect(() => {
    if (stats.data) {
      onLoaded(id, stats.data);
    }
  }, [id, stats.data, onLoaded]);
  return null;
}

function TripCard({
  session,
  isOpen,
  onToggle,
}: {
  session: SessionListItem;
  isOpen: boolean;
  onToggle: () => void;
}) {
  // v2.14.0 (Ф2): у идущей записи статистика живая (15с)
  const stats = useSessionStats(session.id, { live: session.status === "recording" });
  // v2.12.0 (Q3): идентификация поездки по адресу конечной точки (требование
  // владельца). endLat/endLon — последняя точка записи из /api/sessions;
  // адрес резолвится через /api/geocode/reverse (кэш 30 дней на сервере).
  const dest = useReverseGeocode(session.endLat ?? null, session.endLon ?? null);
  const destShort = dest.data?.short ?? null;

  const start = new Date(session.startTime);
  const dd = String(start.getDate()).padStart(2, "0");
  const months = ["ЯНВ", "ФЕВ", "МАР", "АПР", "МАЙ", "ИЮН", "ИЮЛ", "АВГ", "СЕН", "ОКТ", "НОЯ", "ДЕК"];
  const mo = months[start.getMonth()];
  const hh = String(start.getHours()).padStart(2, "0");
  const mm = String(start.getMinutes()).padStart(2, "0");

  const durationMin = stats.data ? stats.data.duration / 60 : null;
  const distanceKm = stats.data ? stats.data.distance / 1000 : null;
  const ecoValue = stats.data?.methodology?.ecoScore?.value ?? null;
  const eco =
    ecoValue != null
      ? Math.max(0, Math.min(100, Math.round(ecoValue)))
      : null;

  // v2.12.0 (D-2): «0,0 км · 68 мин» при нулевой дистанции и avgSpeed=null —
  // это «нет данных о движении» (GPS-джиттер без активной поездки), не «0 км».
  const noMovement =
    stats.data != null && distanceKm != null && durationMin != null &&
    distanceKm <= 0 && stats.data.avgSpeed == null;
  const sub =
    noMovement
      ? `${fmtNumber(session.pointCountActual ?? session.pointCount)} ${pluralRu(session.pointCountActual ?? session.pointCount, ["точка", "точки", "точек"])} · нет данных о движении · ${fmtDurMin(durationMin)}`
      : durationMin != null && distanceKm != null
        ? `${distanceKm.toFixed(1).replace(".", ",")} км · ${fmtDurMin(durationMin)}`
        : session.pointCount
          ? `${fmtNumber(session.pointCountActual ?? session.pointCount)} ${pluralRu(session.pointCountActual ?? session.pointCount, ["точка", "точки", "точек"])}`
          : "загрузка…";

  // Заголовок: адрес финиша → fallback имя устройства → deviceId
  const title =
    destShort != null ? (
      <span title={dest.data?.address ?? undefined}>
        <span aria-hidden="true" style={{ color: "var(--plum)", fontWeight: 800 }}>→ </span>
        {destShort}
      </span>
    ) : dest.isLoading ? (
      <span style={{ color: "var(--muted)", fontWeight: 600 }}>→ адрес финиша…</span>
    ) : (
      <span>{session.deviceName || session.deviceId}</span>
    );

  return (
    <div
      className={`trip ${isOpen ? "open" : ""}`}
      style={TRIP_CARD_CV_STYLE} /* v2.39.0 (§A5): пропуск рендера вне вьюпорта */
    >
      <div
        className="trip-head"
        onClick={onToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="trip-date">
          <b>{dd}</b>
          <span>{mo}</span>
          <small>
            {hh}:{mm}
          </small>
        </div>
        <div className="trip-info">
          <div className="t-route">
            {title}
            {/* v2.11.0 (U-15): RU-подпись статуса вместо сырого enum;
                v2.14.0 (Ф2): пульс на живой записи */}
            <span
              className={`chip chip-amber${session.status === "recording" ? " chip-live" : ""}`}
              style={{ marginLeft: 6, fontSize: 10 }}
              data-tip={`Статус: ${SESSION_STATUS_RU[session.status] ?? session.status} | ${fmtNumber(session.pointCountActual ?? session.pointCount)} ${pluralRu(session.pointCountActual ?? session.pointCount, ["точка", "точки", "точек"])} GPS`}
            >
              {SESSION_STATUS_RU[session.status] ?? session.status}
            </span>
          </div>
          <div className="t-sub">{sub}</div>
        </div>
        <div
          className={`t-eco ${eco != null ? ecoCls(eco) : ""}`}
          data-tip={
            eco != null
              ? ecoBadgeTip(eco, {
                  harshBraking: stats.data?.methodology?.harshBrakingCount ?? null,
                  harshAccel: stats.data?.methodology?.harshAccelCount ?? null,
                })
              : stats.data != null
                ? ECO_NO_DATA_TIP
                : ECO_LOADING_TIP
          }
        >
          {/* v2.28.0: подпись зоны с числовой границей (как в bullet-чарте
              Аналитики) + подсказка с событиями этой записи; было
              «резко · из 100» — без границы зоны. «—» = статы ещё
              грузятся, «нет данных» = оценка не считается (§7.3-пороги).
              v2.34.0: значение с единицей — «52%» (запрос владельца: единообразие
              с плашкой «Плавность» на вкладке Аналитики). */}
          <b>{eco != null ? `${eco}%` : "—"}</b>
          <small>{eco != null ? ecoBandLabel(eco) : stats.data != null ? "нет данных" : "—"}</small>
        </div>
        <i className="chev">›</i>
      </div>
      {isOpen ? (
        <TripBody session={session} stats={stats.data ?? null} />
      ) : null}
    </div>
  );
}

// ===== v2.14.0 (Ф1): склеенная поездка (несколько записей одного устройства) =====

interface GroupAgg {
  loadedCount: number;
  totalPoints: number;
  totalDistanceM: number;
  spanSec: number;
  sumMovingSec: number;
  sumIdleSec: number;
  sumDurSec: number;
  // v2.15.0 (sync): Σ активных частей записей (§4.11) — «в поездке», как в Аналитике
  sumActiveSec: number;
  maxSpeedMs: number | null;
  ecoAvg: number | null;
  // v2.28.0: Σ резких событий записей группы — в подсказку бейджа EcoScore
  sumHarshBraking: number;
  sumHarshAccel: number;
}

function GroupedTripCard({
  group,
  isOpen,
  onToggle,
}: {
  group: SessionGroup;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const sessions = group.sessions; // asc
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  const anyRecording = sessions.some((s) => s.status === "recording");
  const [agg, setAgg] = React.useState<GroupAgg | null>(null);

  // v2.12.0 (Q3) + Ф1: поездка идентифицируется адресом КОНЕЧНОЙ точки
  // последней записи (куда приехали), не первой
  const dest = useReverseGeocode(last.endLat ?? null, last.endLon ?? null);
  const destShort = dest.data?.short ?? null;

  const start = new Date(first.startTime);
  const dd = String(start.getDate()).padStart(2, "0");
  const months = ["ЯНВ", "ФЕВ", "МАР", "АПР", "МАЙ", "ИЮН", "ИЮЛ", "АВГ", "СЕН", "ОКТ", "НОЯ", "ДЕК"];
  const mo = months[start.getMonth()];
  const hh = String(start.getHours()).padStart(2, "0");
  const mm = String(start.getMinutes()).padStart(2, "0");

  const computing = agg == null || agg.loadedCount < sessions.length;
  const totalPoints =
    sessions.reduce((s, x) => s + (x.pointCountActual ?? x.pointCount ?? 0), 0);
  // v2.15.0 (sync): длительность в подзаголовке = Σ длительностей записей (§4.1) —
  // тот же показатель, что KPI «Длительность» и «всего» в шапке Аналитики.
  // Раньше показывался span (от старта первой записи до конца последней) —
  // паузы между записями раздували «2 ч» до «4 ч 51 мин».
  const sub = computing
    ? `${sessions.length} ${pluralRu(sessions.length, ["запись", "записи", "записей"])} · считаем…`
    : agg && (agg.totalDistanceM > 0 || agg.sumMovingSec > 0)
      ? `${(agg.totalDistanceM / 1000).toFixed(1).replace(".", ",")} км · ${fmtDurMin(agg.sumDurSec / 60)} · ${fmtNumber(totalPoints)} ${pluralRu(totalPoints, ["точка", "точки", "точек"])}`
      : `${fmtNumber(totalPoints)} ${pluralRu(totalPoints, ["точка", "точки", "точек"])} · нет данных о движении · ${agg ? fmtDurMin(agg.sumDurSec / 60) : "—"}`;

  const title =
    destShort != null ? (
      <span title={dest.data?.address ?? undefined}>
        <span aria-hidden="true" style={{ color: "var(--plum)", fontWeight: 800 }}>→ </span>
        {destShort}
      </span>
    ) : dest.isLoading ? (
      <span style={{ color: "var(--muted)", fontWeight: 600 }}>→ адрес финиша…</span>
    ) : (
      <span>{first.deviceName || first.deviceId}</span>
    );

  return (
    <div
      className={`trip ${isOpen ? "open" : ""}`}
      style={TRIP_CARD_CV_STYLE} /* v2.39.0 (§A5): пропуск рендера вне вьюпорта */
    >
      <GroupStatsAggregator sessions={sessions} onAgg={setAgg} />
      <div
        className="trip-head"
        onClick={onToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="trip-date">
          <b>{dd}</b>
          <span>{mo}</span>
          <small>
            {hh}:{mm}
          </small>
        </div>
        <div className="trip-info">
          <div className="t-route">
            {title}
            {/* Ф1: сколько записей склеено в эту поездку */}
            <span
              className="chip chip-plum"
              style={{ marginLeft: 6, fontSize: 10 }}
              data-tip={`Одна поездка из ${sessions.length} ${pluralRu(sessions.length, ["записи", "записей", "записей"])} | Паузы между ними короче 10 минут — записи объединены в одну поездку`}
            >
              {sessions.length} {pluralRu(sessions.length, ["запись", "записи", "записей"])}
            </span>
            {/* Ф2: живая запись внутри поездки — пульс */}
            {anyRecording ? (
              <span
                className="chip chip-amber chip-live"
                style={{ marginLeft: 4, fontSize: 10 }}
                data-tip="Идёт запись | Показатели поездки обновляются каждые 15 секунд"
              >
                идёт запись
              </span>
            ) : null}
          </div>
          <div className="t-sub">{sub}</div>
        </div>
        <div
          className={`t-eco ${agg?.ecoAvg != null ? ecoCls(agg.ecoAvg) : ""}`}
          data-tip={
            agg?.ecoAvg != null
              ? ecoBadgeTip(agg.ecoAvg, {
                  harshBraking: agg.sumHarshBraking,
                  harshAccel: agg.sumHarshAccel,
                })
              : agg != null && agg.loadedCount >= sessions.length
                ? ECO_NO_DATA_TIP
                : ECO_LOADING_TIP
          }
        >
          <b>{agg?.ecoAvg != null ? `${agg.ecoAvg}%` : "—"}</b>
          <small>
            {agg?.ecoAvg != null
              ? ecoBandLabel(agg.ecoAvg)
              : agg != null && agg.loadedCount >= sessions.length
                ? "нет данных"
                : "—"}
          </small>
        </div>
        <i className="chev">›</i>
      </div>
      {isOpen ? <GroupedTripBody group={group} agg={agg} /> : null}
    </div>
  );
}

// Скрытый агрегатор: тянет статы каждой записи (live для идущей) и сворачивает
// в GroupAgg. Тот же queryKey, что у сводки и одиночных карточек — запросы
// дедуплицируются TanStack Query, лишнего трафика нет.
function GroupStatsAggregator({
  sessions,
  onAgg,
}: {
  sessions: SessionListItem[];
  onAgg: (a: GroupAgg) => void;
}) {
  const statsRef = React.useRef<Map<string, SessionStats>>(new Map());
  const handleLoaded = React.useCallback(
    (id: string, stats: SessionStats) => {
      statsRef.current.set(id, stats);
      const first = sessions[0];
      const last = sessions[sessions.length - 1];
      const spanSec = Math.max(
        0,
        ((new Date(last.endTime ?? Date.now()).getTime() - new Date(first.startTime).getTime()) / 1000)
      );
      let totalPoints = 0;
      let totalDistanceM = 0;
      let sumMovingSec = 0;
      let sumIdleSec = 0;
      let sumDurSec = 0;
      // v2.15.0 (sync): Σ активных частей (§4.11)
      let sumActiveSec = 0;
      let maxSpeedMs: number | null = null;
      // v2.15.0 (sync): EcoScore — взвешенное среднее по активной длительности,
      // как период-агрегат Аналитики (wavg); записи без активной части не весят
      let ecoWSum = 0;
      let ecoW = 0;
      // v2.28.0: Σ резких событий — для подсказки бейджа EcoScore группы
      let sumHarshBraking = 0;
      let sumHarshAccel = 0;
      for (const v of statsRef.current.values()) {
        totalPoints += v.pointCount ?? 0;
        totalDistanceM += v.distance ?? 0;
        sumMovingSec += v.movingTime ?? 0;
        sumIdleSec += v.idleTime ?? 0;
        sumDurSec += v.duration ?? 0;
        sumHarshBraking += v.methodology?.harshBrakingCount ?? 0;
        sumHarshAccel += v.methodology?.harshAccelCount ?? 0;
        const at = v.methodology?.activeTrip;
        if (at?.hasActiveTrip) sumActiveSec += at.activeDuration;
        if (v.maxSpeed != null) {
          maxSpeedMs = Math.max(maxSpeedMs ?? 0, v.maxSpeed);
        }
        const ecoVal = v.methodology?.ecoScore?.value;
        if (ecoVal != null && Number.isFinite(ecoVal)) {
          const w = at?.hasActiveTrip ? Math.max(0, at.activeDuration) : 0;
          ecoWSum += ecoVal * w;
          ecoW += w;
        }
      }
      onAgg({
        loadedCount: statsRef.current.size,
        totalPoints,
        totalDistanceM,
        spanSec,
        sumMovingSec,
        sumIdleSec,
        sumDurSec,
        sumActiveSec,
        maxSpeedMs,
        ecoAvg: ecoW > 0 ? Math.max(0, Math.min(100, Math.round(ecoWSum / ecoW))) : null,
        sumHarshBraking,
        sumHarshAccel,
      });
    },
    [sessions, onAgg]
  );

  return (
    <div style={{ display: "none" }} aria-hidden="true">
      {sessions.map((s) => (
        <AggregatorRow key={s.id} id={s.id} live={s.status === "recording"} onLoaded={handleLoaded} />
      ))}
    </div>
  );
}

function GroupedTripBody({
  group,
  agg,
}: {
  group: SessionGroup;
  agg: GroupAgg | null;
}) {
  const sessions = group.sessions; // asc
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  const anyRecording = sessions.some((s) => s.status === "recording");
  // v2.12.0 (Q3) + Ф1: адрес финиша последней записи
  const dest = useReverseGeocode(last.endLat ?? null, last.endLon ?? null);

  if (!agg) {
    return (
      <div className="trip-body">
        <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>
          Загрузка детальной статистики ({sessions.length}{" "}
          {pluralRu(sessions.length, ["запись", "записи", "записей"])})…
        </p>
      </div>
    );
  }

  const startStr = new Date(first.startTime).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  const endStr = last.endTime
    ? new Date(last.endTime).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "long",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  // v2.15.0 (sync): ср. скорость = Σ дистанций / Σ активных длительностей (§4.3 + §4.11,
  // FIX-C1) — ровно как период-агрегат Аналитики (fallback на Σ длительностей для legacy).
  // Раньше делилось на Σ времени в движении — расходилось с Аналитикой.
  const avgBaseSec = agg.sumActiveSec > 0 ? agg.sumActiveSec : agg.sumDurSec;
  const avgKmh = agg.totalDistanceM > 0 && avgBaseSec > 0 ? (agg.totalDistanceM / avgBaseSec) * 3.6 : null;
  const maxKmh = agg.maxSpeedMs != null ? agg.maxSpeedMs * 3.6 : null;
  // Паузы МЕЖДУ записями (стоянки внутри записей уже в idleTime)
  const pausesSec = Math.max(0, agg.spanSec - agg.sumDurSec);
  const computing = agg.loadedCount < sessions.length;

  return (
    <div className="trip-body">
      <div className="seg-total" style={{ marginBottom: 10 }}>
        <span>старт:</span>
        <b>{startStr}</b>
        <span>финиш:</span>
        <b>{endStr ?? (anyRecording ? "идёт запись" : "—")}</b>
      </div>
      {dest.data ? (
        <div className="seg-total" style={{ marginBottom: 10 }}>
          <span>куда:</span>
          <b
            style={{ fontWeight: 600 }}
            data-tip={`Адрес финиша поездки | Определён по координатам GPS${dest.data.cached ? " · взят из кэша" : ""}`}
          >
            → {dest.data.short}
          </b>
        </div>
      ) : null}
      <div className="stats-grid" style={{ marginTop: 0, marginBottom: 10 }}>
        <Stat
          value={computing ? "…" : `${fmtNumber(agg.totalPoints)}`}
          tip="Сколько точек GPS записано | Повторяющиеся и ошибочные точки отброшены"
          label="GPS-точек"
        />
        <Stat
          value={computing ? "…" : `${(agg.totalDistanceM / 1000).toFixed(1).replace(".", ",")} км`}
          tip="Пройденный путь | Считается только во время движения — стоянки не учитываются"
          label="Дистанция"
        />
        <Stat
          value={computing ? "…" : fmtDurMin(agg.sumDurSec / 60)}
          tip="Суммарная длительность записей | От первой до последней точки, включая остановки | Совпадает с цифрой «всего» на вкладке «Аналитика»"
          label="Длительность"
        />
        <Stat
          value={computing ? "…" : fmtDurMin(agg.sumActiveSec / 60)}
          tip="Время в поездке | От начала до конца движения, включая светофоры и пробки | Совпадает с цифрой «в поездках» на вкладке «Аналитика»"
          label="В поездке"
        />
        <Stat
          value={avgKmh != null ? `${avgKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Средняя скорость | Путь делится на время в поездке: светофоры и пробки учтены, длительные стоянки — нет"
          label="Ср. скорость"
        />
        <Stat
          value={maxKmh != null ? `${maxKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Максимальная скорость | Самый высокий момент скорости за поездку; ошибки GPS отфильтрованы"
          label="Макс. скорость"
        />
        <Stat
          value={computing ? "…" : fmtSecFull(agg.sumMovingSec)}
          tip="Время в движении | Всё время в движении: старт — от 5 км/ч, остановка — ниже 2 км/ч"
          label="В движении"
        />
        <Stat
          value={computing ? "…" : fmtSecFull(agg.sumIdleSec)}
          tip="Время стоянок | Скорость ниже 2 км/ч: светофоры, ожидание, парковка"
          label="Стоянки"
        />
        <Stat
          value={computing ? "…" : fmtSecFull(pausesSec)}
          tip="Паузы между записями | Телефон приостанавливал отправку данных — записи объединены в одну поездку, паузы внутри неё показаны здесь"
          label="Паузы между записями"
        />
        <Stat
          value={computing ? "…" : fmtDurMin(agg.spanSec / 60)}
          tip="От старта до финиша | Время от начала первой записи до конца последней, включая паузы между ними"
          label="От старта до финиша"
        />
      </div>
      {/* Ф1: раскладка поездки на записи */}
      <div className="frag-head">
        <span>записи этой поездки</span>
        <span>{pluralRu(sessions.length, ["фрагмент", "фрагмента", "фрагментов"])}</span>
      </div>
      <div className="frag-list">
        <FragmentRows sessions={sessions} />
      </div>
      <div className="t-ev">
        Записи объединены автоматически: паузы между ними короче 15 минут.
        Приложение на телефоне иногда приостанавливается (например, при
        блокировке экрана), и запись делится на части — здесь они показаны одной
        поездкой. Путь, длительность, скорость и оценка плавности считаются так
        же, как на вкладке «Аналитика», поэтому цифры совпадают.
      </div>
      {/* v2.38.1 (ревью F22): вход в share-фичу. Share-эндпоинт сессионный —
          для склеенной поездки ссылка открывает ПЕРВУЮ запись (диалог честно
          предупреждает об этом) */}
      <div style={{ marginTop: 10 }}>
        <ShareButton sessionId={first.id} fragmentCount={sessions.length} />
      </div>
    </div>
  );
}

// Строки-фрагменты: время · дистанция · точки · статус. Дистанция подтягивается
// теми же stats-запросами (queryKey session-stats), точки — из списка сессий.
// v2.39.0 (§A5): окно рендера (раскрытая группа рабочего дня — десятки строк)
// + content-visibility на строках.
function FragmentRows({ sessions }: { sessions: SessionListItem[] }) {
  const [visible, showMore] = useWindowedCount(sessions.length, FRAGMENTS_WINDOW_INITIAL, FRAGMENTS_WINDOW_STEP);
  return (
    <>
      {sessions.slice(0, visible).map((s) => (
        <FragmentRow key={s.id} session={s} />
      ))}
      {visible < sessions.length ? (
        <LoadMore onMore={showMore} remaining={sessions.length - visible} />
      ) : null}
    </>
  );
}

function FragmentRow({ session }: { session: SessionListItem }) {
  const stats = useSessionStats(session.id, { live: session.status === "recording" });
  const st = new Date(session.startTime);
  const en = session.endTime ? new Date(session.endTime) : null;
  const t = (d: Date) =>
    `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const distKm = stats.data ? stats.data.distance / 1000 : null;
  const pts = session.pointCountActual ?? session.pointCount;
  return (
    <div
      className="frag-row"
      style={FRAG_ROW_CV_STYLE} /* v2.39.0 (§A5): пропуск рендера вне вьюпорта */
      data-tip={`Запись ${session.id.slice(0, 8)} | ${fmtNumber(pts)} ${pluralRu(pts, ["точка", "точки", "точек"])} GPS · ${SESSION_STATUS_RU[session.status] ?? session.status}`}
    >
      <b className="mono">
        {t(st)}–{en ? t(en) : "…"}
      </b>
      <span>{distKm != null ? `${distKm.toFixed(1).replace(".", ",")} км` : "…"}</span>
      <span>
        {fmtNumber(pts)} {pluralRu(pts, ["т.", "т.", "т."])}
      </span>
      <span
        className={`chip chip-${session.status === "recording" ? "amber chip-live" : "gray"}`}
        style={{ fontSize: 9 }}
      >
        {SESSION_STATUS_RU[session.status] ?? session.status}
      </span>
    </div>
  );
}

function TripBody({
  session,
  stats,
}: {
  session: SessionListItem;
  stats: SessionStats | null;
}) {
  // v2.12.0 (Q3): полный адрес финиша — в детальной карточке
  const dest = useReverseGeocode(session.endLat ?? null, session.endLon ?? null);
  if (!stats) {
    return (
      <div className="trip-body">
        <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>
          Загрузка детальной статистики…
        </p>
      </div>
    );
  }
  const bbox = stats.bbox;
  const routeHash = stats.routeHash ?? session.routeId ?? null;
  const startStr = new Date(stats.startTime).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  const endStr = stats.endTime
    ? new Date(stats.endTime).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "long",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  // v2.12.0 (округления): «0 мин» для записей < 60 сек → секунды (fmtSecFull);
  // минуты — только когда они минуты (68 мин), часы — от 60 минут (1 ч 32 мин)
  const moveStr = fmtSecFull(stats.movingTime);
  const idleStr = fmtSecFull(stats.idleTime);
  const gapSec = stats.gapTime ?? 0;
  // FIX-C1: средняя — из API (§4.3: активная дистанция / активная длительность).
  // Раньше пересчитывалась локально как «вся дистанция / вся длительность» —
  // расходилась с подписью «активной части» и занижалась хвостами.
  const avgKmh = stats.avgSpeed != null ? stats.avgSpeed * 3.6 : null;
  const maxKmh = stats.maxSpeed != null ? stats.maxSpeed * 3.6 : null;
  // v2.12.0 (D-2): дистанция 0 без активной поездки — «нет данных», не «0 км»
  const hasMovement = stats.distance > 0 || stats.avgSpeed != null;

  return (
    <div className="trip-body">
      <div className="seg-total" style={{ marginBottom: 10 }}>
        <span>старт:</span>
        <b>{startStr}</b>
        <span>финиш:</span>
        <b>{endStr ?? "—"}</b>
      </div>
      {dest.data ? (
        <div className="seg-total" style={{ marginBottom: 10 }}>
          <span>куда:</span>
          <b
            style={{ fontWeight: 600 }}
            data-tip={`Адрес финиша записи | Определён по координатам GPS${dest.data.cached ? " · взят из кэша" : ""}`}
          >
            → {dest.data.short}
          </b>
        </div>
      ) : null}
      <div className="stats-grid" style={{ marginTop: 0, marginBottom: 10 }}>
        <Stat
          value={`${fmtNumber(stats.pointCount)}`}
          tip="Сколько точек GPS записано | Повторяющиеся и ошибочные точки отброшены"
          label="GPS-точек"
        />
        <Stat
          // v2.12.0 (округления): 1 знак после запятой (Math.round давал «1 км»
          // и «1,3 км» на одном экране; .replace после round был мёртвым кодом)
          value={hasMovement ? `${(stats.distance / 1000).toFixed(1).replace(".", ",")} км` : "нет данных"}
          tip="Пройденный путь | Считается только во время движения | «Нет данных» — запись без движения: телефон лежал на месте"
          label="Дистанция"
        />
        <Stat
          value={fmtDurMin(stats.duration / 60)}
          tip="Длительность записи | От первой до последней точки, включая остановки | Путь и скорость считаются только по времени движения"
          label="Длительность"
        />
        <Stat
          value={avgKmh != null ? `${avgKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Средняя скорость | Путь, поделённый на время в поездке"
          label="Ср. скорость"
        />
        <Stat
          value={maxKmh != null ? `${maxKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Максимальная скорость | Пик за запись; ошибки GPS отфильтрованы"
          label="Макс. скорость"
        />
        <Stat
          value={moveStr}
          tip="Время в движении | Всё время со скоростью выше 2 км/ч"
          label="В движении"
        />
        <Stat
          value={idleStr}
          tip="Время стоянок | Скорость ниже 2 км/ч: светофоры, ожидание, парковка"
          label="Стоянки"
        />
        <Stat
          value={fmtSecFull(gapSec)}
          tip="Разрывы сигнала | Паузы в данных GPS длиннее 30 секунд — в это время данных не было"
          label="Разрывы"
        />
      </div>
      <div className="seg-total" style={{ marginBottom: 6 }}>
        <span>bbox:</span>
        <b
          className="mono"
          style={{ fontSize: 10, fontWeight: 400 }}
        >
          {bbox
            ? `${bbox.minLat.toFixed(4)}..${bbox.maxLat.toFixed(4)} Lat · ${bbox.minLon.toFixed(4)}..${bbox.maxLon.toFixed(4)} Lon`
            : "—"}
        </b>
      </div>
      {routeHash ? (
        <div className="seg-total" style={{ marginBottom: 6 }}>
          <span>routeHash:</span>
          <b
            className="mono"
            style={{ fontSize: 10, fontWeight: 400 }}
            data-tip={`Код маршрута | Один и тот же у поездок «откуда → куда» одним маршрутом | Нужен для сравнения ваших похожих поездок между собой`}
          >
            {routeHash}
          </b>
        </div>
      ) : null}
      <div className="seg-total">
        <span>статус:</span>
        <b>{stats.endTime ? "завершена" : "активна"}</b>
      </div>
      {/* v2.38.1 (ревью F22): вход в share-фичу — хук useCreateShareLink был
          мёртвым кодом с P1-9; кнопка в раскрытой карточке записи */}
      <div style={{ marginTop: 10 }}>
        <ShareButton sessionId={session.id} />
      </div>
    </div>
  );
}

function Stat({
  value,
  tip,
  label,
}: {
  value: string;
  tip: string;
  label: string;
}) {
  return (
    <div className="stat">
      {/* v2.29.0 (MI-9): value — текст, не HTML (XSS-мина рядом с CR-1) */}
      <div className="v">{value}</div>
      <div className="l">
        <span data-tip={tip}>{label}</span>
      </div>
    </div>
  );
}

// v2.23.0: карточка «Подключение телефона» для зарегистрированных пользователей.
// Показывает ЛИЧНЫЙ SensorLogger Push URL (ingestToken = User.apiKey): поездки
// с этого URL привязываются к аккаунту и видны только ему (изоляция данных).
// v2.24.0: URL по умолчанию выдаётся через push.<домен> — стабильный канал
// (единый edge-IP, без round-robin между edge и их редкими 504). Phone-клиент
// SensorLogger не ретраит сбойные отправки — надёжность канала критична.
function PersonalIngestCard({ user }: { user: TripsUserInfo }) {
  const [origin, setOrigin] = React.useState("");
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    const host = window.location.hostname;
    const pushHost =
      host === "poedzok.fun" || host === "www.poedzok.fun"
        ? "push.poedzok.fun"
        : host;
    setOrigin(`${window.location.protocol}//${pushHost}`);
  }, []);
  const pushUrl =
    origin && user.ingestToken
      ? `${origin}/api/ingest/sensorlogger?token=${user.ingestToken}&deviceId=phone`
      : "";

  async function copy() {
    if (!pushUrl) return;
    try {
      await navigator.clipboard.writeText(pushUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard недоступен — URL можно выделить вручную */
    }
  }

  return (
    <div className="card" style={{ padding: "16px", marginBottom: 4 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 600 }}>Подключение телефона</span>
        <span
          className="chip"
          style={{ fontSize: 10, fontWeight: 600 }}
          data-tip={`Личный канал | Поездки с этого адреса привязаны к аккаунту ${user.email} и видны только вам`}
        >
          личный канал
        </span>
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.6, color: "var(--muted)", marginBottom: 8 }}>
        В приложении SensorLogger (iOS: Настройки → HTTP Push) вставьте адрес ниже —
        поездки будут появляться на этом экране. Адрес начинается с
        <code>https://</code> — iOS блокирует незащищённые <code>http://</code>-ссылки
        («App Transport Security»); канал <code>push.</code> — стабильный. В поле deviceId
        укажите имя своего устройства (например, <code>iphone-15</code>).
      </div>
      {pushUrl ? (
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "stretch",
            flexWrap: "wrap",
          }}
        >
          <code
            style={{
              flex: "1 1 260px",
              fontSize: 11,
              lineHeight: 1.5,
              padding: "8px 10px",
              background: "var(--panel)", border: "1px solid var(--line2)",
              borderRadius: 8,
              wordBreak: "break-all",
              userSelect: "all",
            }}
          >
            {pushUrl}
          </code>
          <button
            type="button"
            className="stale-banner-btn"
            onClick={copy}
            style={{ flex: "0 0 auto", fontSize: 12 }}
            aria-label="Скопировать адрес для SensorLogger"
          >
            {copied ? "Скопировано" : "Копировать"}
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "var(--muted)" }}>
          Адрес появится после перезагрузки страницы.
        </div>
      )}
    </div>
  );
}

// ===== v2.26.0 (ТЗ «Поездка не рвётся», §11): СЕРВЕРНЫЕ ПОЕЗДКИ =====
// Карточки рендерятся из /api/trips + /api/trips/batch: поездка назначена
// СЕРВЕРОМ (каноническое правило trip-grouping §4 ТЗ), клиентская эвристика
// groupIntoTrips выше остаётся фолбэком expand-фазы и удаляется в contract-фазе.

function TripsServerView({
  trips,
  isLoading,
  isError,
  onGoAdmin,
  openId,
  setOpenId,
}: {
  trips: import("@/lib/api-client").TripListItem[];
  isLoading: boolean;
  isError: boolean;
  onGoAdmin?: () => void;
  openId: string | null;
  setOpenId: (id: string | null) => void;
}) {
  // v2.39.0 (§A5): окно рендера — до условных return'ов (правила хуков);
  // первые TRIPS_WINDOW_INITIAL карточек, автодозагрузка сентинелом + кнопка
  // (список обычно ≤50 с сервера — окно страховка роста лимита/легаси-групп:
  // рендер не должен быть O(всего))
  const [visibleTrips, showMoreTrips] = useWindowedCount(trips.length, TRIPS_WINDOW_INITIAL, TRIPS_WINDOW_STEP);
  if (isError) {
    return (
      <div className="card" style={{ padding: "20px", color: "var(--red)", fontSize: 13 }}>
        Не удалось загрузить список поездок. Попробуйте обновить страницу.
      </div>
    );
  }
  if (isLoading) return <TripsSkeleton />;
  return (
    <>
      <StaleTripsBanner trips={trips} onGoAdmin={onGoAdmin} />
      <TripSummaryServer trips={trips} />
      {trips.slice(0, visibleTrips).map((t) => (
        <TripEntryCard
          key={t.id}
          trip={t}
          isOpen={openId === t.id}
          onToggle={() => setOpenId(openId === t.id ? null : t.id)}
        />
      ))}
      {visibleTrips < trips.length ? (
        <LoadMore onMore={showMoreTrips} remaining={trips.length - visibleTrips} />
      ) : null}
    </>
  );
}

// Баннер «данных нет >24 ч» — по последней поездке (аналог StaleDataBanner)
function StaleTripsBanner({
  trips,
  onGoAdmin,
}: {
  trips: import("@/lib/api-client").TripListItem[];
  onGoAdmin?: () => void;
}) {
  if (trips.length === 0) return null;
  const latest = Math.max(...trips.map((t) => new Date(t.spanEnd ?? t.spanStart).getTime()));
  const hours = (Date.now() - latest) / 3_600_000;
  if (hours < 24) return null;
  const days = Math.floor(hours / 24);
  const label =
    days >= 1 ? `${days} ${days === 1 ? "день" : days < 5 ? "дня" : "дней"}` : `${Math.floor(hours)} ч`;
  return (
    <div className="stale-banner" role="status">
      <div className="stale-banner-main">
        <b>Новых загрузок нет уже {label}</b>
        <span>
          Поездки попадают сюда только когда SensorLogger отправляет данные на
          сервер. Если вы записывали поездки, но их нет — канал загрузки нужно
          проверить.
        </span>
      </div>
      {onGoAdmin ? (
        <button type="button" className="stale-banner-btn" onClick={onGoAdmin}>
          Диагностика канала →
        </button>
      ) : null}
    </div>
  );
}

// Сводка вкладки: ПОЕЗДКИ (сервер) · записи · км · «в поездках» · EcoScore · точки.
function TripSummaryServer({ trips }: { trips: import("@/lib/api-client").TripListItem[] }) {
  const stats = trips.flatMap(savedTrip);
  const totalSessions = trips.reduce((s, t) => s + (t.sessionCount ?? 0), 0);
  const totalDistKm = stats.reduce((s, x) => s + (x.distance ?? 0), 0) / 1000;
  const totalActiveMin = stats.reduce((s, x) => s + (x.activeDurationSec ?? 0), 0) / 60;
  const totalPoints = stats.reduce((s, x) => s + (x.pointCount ?? 0), 0);
  // EcoScore — взвешенное среднее по активной длительности (как период-агрегат)
  let ecoWSum = 0;
  let ecoW = 0;
  for (const x of stats) {
    const v = x.ecoScore;
    const w = x.activeDurationSec ?? 0;
    if (v != null && Number.isFinite(v) && w > 0) {
      ecoWSum += v * w;
      ecoW += w;
    }
  }
  const avgEco = ecoW > 0 ? Math.max(0, Math.min(100, Math.round(ecoWSum / ecoW))) : null;
  const pending = trips.length - stats.length;
  return (
    <div className="card tsum">
      <div className="tsum-main">
        <b
          data-tip="Что считается одной поездкой | Паузы и остановки короче 15 минут не разрывают поездку — сервер сам объединяет записи | Стоянка 15 минут и дольше — начинается новая поездка"
        >
          {fmtNumber(trips.length)} {pluralRu(trips.length, ["поездка", "поездки", "поездок"])}
          {totalSessions > trips.length ? (
            <span style={{ color: "var(--muted)", fontWeight: 500 }}>
              {" "}· {fmtNumber(totalSessions)} {pluralRu(totalSessions, ["запись", "записи", "записей"])}
            </span>
          ) : null}
        </b>
        <span>
          последняя:{" "}
          {trips[0]
            ? new Date(trips[0].spanStart).toLocaleDateString("ru-RU", {
                day: "2-digit",
                month: "short",
              })
            : "—"}
          {pending ? ` · итоги по ${stats.length} из ${trips.length}, ожидают расчёта: ${pending}` : ""}
        </span>
      </div>
      <div className="tsum-stats">
        <div>
          <b>{totalDistKm > 0 ? totalDistKm.toFixed(1).replace(".", ",") : "—"}</b>
          <span>км всего</span>
        </div>
        <div>
          <b>{totalActiveMin > 0 ? fmtDurMin(totalActiveMin) : "—"}</b>
          <span>в поездках</span>
        </div>
        <div>
          <b>{avgEco ?? "—"}</b>
          <span>средняя плавность</span>
        </div>
        <div>
          <b>{fmtNumber(totalPoints)}</b>
          <span>GPS-точек</span>
        </div>
      </div>
    </div>
  );
}

// Карточка ОДНОЙ поездки (серверной): адреса старта/финиша, N записей, план.
type CardStats = Pick<TripStats, "pointCount" | "distance" | "duration" | "activeDurationSec" |
  "movingTime" | "idleTime" | "gapTime" | "interFragmentGapSec" | "avgSpeed" |
  "maxSpeed" | "route" | "fragments" | "drivingAssessment" | "methodology"> & { snapshot?: boolean };

function TripEntryCard({
  trip,
  isOpen,
  onToggle,
}: {
  trip: import("@/lib/api-client").TripListItem;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const live = trip.status === "recording";
  const stats = useQuery({
    queryKey: ["trip-stats", trip.id, "card", trip.statsComputedAt, trip.status],
    queryFn: () => api.get<CardStats>(`/api/trips/${trip.id}?view=card`),
    enabled: isOpen || live,
    staleTime: live ? 15000 : 300000,
    refetchInterval: live ? 15000 : false,
    retry: false,
  });
  const assessment = useQuery({
    queryKey: ["trip-stats", trip.id],
    queryFn: () => api.get<TripStats>(`/api/trips/${trip.id}`),
    enabled: false,
    retry: false,
  });
  const st = stats.data ?? null;
  const card = React.useRef<HTMLDivElement>(null);
  const [visible, setVisible] = React.useState(false);
  React.useEffect(() => {
    const node = card.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const addressEnabled = visible || isOpen;
  const dest = useReverseGeocode(addressEnabled ? trip.endLat : null, addressEnabled ? trip.endLon : null);
  const destShort = dest.data?.short ?? null;
  const start = new Date(trip.spanStart);
  const dd = String(start.getDate()).padStart(2, "0");
  const months = ["ЯНВ", "ФЕВ", "МАР", "АПР", "МАЙ", "ИЮН", "ИЮЛ", "АВГ", "СЕН", "ОКТ", "НОЯ", "ДЕК"];
  const mo = months[start.getMonth()];
  const hh = String(start.getHours()).padStart(2, "0");
  const mm = String(start.getMinutes()).padStart(2, "0");

  const summary = st ?? savedTrip(trip)[0];
  const distKm = summary ? summary.distance / 1000 : null;
  const points = st?.pointCount ?? trip.pointCountActual ?? 0;
  const noMovement = summary != null && distKm != null && distKm <= 0;
  const sub =
    summary == null
      ? `${trip.sessionCount} ${pluralRu(trip.sessionCount, ["запись", "записи", "записей"])} · считаем…`
      : noMovement
        ? `${fmtNumber(points)} ${pluralRu(points, ["точка", "точки", "точек"])} · нет данных о движении`
        : `${(distKm ?? 0).toFixed(1).replace(".", ",")} км · ${fmtDurMin((summary.activeDurationSec ?? 0) / 60)} в поездке · ${fmtNumber(points)} ${pluralRu(points, ["точка", "точки", "точек"])}`;

  const title =
    destShort != null ? (
      <span title={dest.data?.address ?? undefined}>
        <span aria-hidden="true" style={{ color: "var(--plum)", fontWeight: 800 }}>→ </span>
        {destShort}
      </span>
    ) : dest.isLoading ? (
      <span style={{ color: "var(--muted)", fontWeight: 600 }}>→ адрес финиша…</span>
    ) : (
      <span>{trip.deviceId}</span>
    );

  const extra = st?.snapshot && assessment.dataUpdatedAt >= Date.parse(trip.statsComputedAt ?? "") ? assessment.data : st;
  const eco = extra?.drivingAssessment?.smoothnessScore ?? null;
  // v2.28.0: события этой поездки — в измеримую подсказку бейджа EcoScore
  const ecoCounts =
    extra?.methodology != null
      ? {
          harshBraking: extra.methodology.harshBrakingCount ?? null,
          harshAccel: extra.methodology.harshAccelCount ?? null,
        }
      : undefined;

  return (
    <div
      ref={card}
      className={`trip ${isOpen ? "open" : ""}`}
      style={TRIP_CARD_CV_STYLE} /* v2.39.0 (§A5): пропуск рендера вне вьюпорта */
    >
      <div
        className="trip-head"
        onClick={onToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="trip-date">
          <b>{dd}</b>
          <span>{mo}</span>
          <small>
            {hh}:{mm}
          </small>
        </div>
        <div className="trip-info">
          <div className="t-route">
            {title}
            {trip.sessionCount > 1 ? (
              <span
                className="chip chip-plum"
                style={{ marginLeft: 6, fontSize: 10 }}
                data-tip={`Одна поездка из ${trip.sessionCount} ${pluralRu(trip.sessionCount, ["записи", "записей", "записей"])} | Паузы между ними короче 15 минут — записи объединены в одну поездку`}
              >
                {trip.sessionCount} {pluralRu(trip.sessionCount, ["запись", "записи", "записей"])}
              </span>
            ) : null}
            {trip.status === "recording" ? (
              <span
                className="chip chip-amber chip-live"
                style={{ marginLeft: 4, fontSize: 10 }}
                data-tip="Идёт запись | Показатели поездки обновляются каждые 15 секунд"
              >
                идёт запись
              </span>
            ) : null}
          </div>
          <div className="t-sub">{sub}</div>
          {extra?.drivingAssessment?.quality === "low_reliability" ? (
            <div className="t-sub" role="status">Низкая достоверность GPS · данные сохранены, оценки не выставлены</div>
          ) : extra?.drivingAssessment?.trafficEfficiency ? (
            <div className="t-sub" title="Сравнение с оценкой времени с учётом пробок. Не оценка расхода топлива или безопасности.">
              К дорожной обстановке: {extra.drivingAssessment.trafficEfficiency.actualToExpected.toFixed(2)}× времени прогноза
            </div>
          ) : null}
        </div>
        <div
          className={`t-eco ${eco != null ? ecoCls(eco) : ""}`}
          data-tip={
            eco != null
              ? ecoBadgeTip(eco, ecoCounts)
              : st != null
                ? ECO_NO_DATA_TIP
                : ECO_LOADING_TIP
          }
        >
          {/* v2.28.0: зона с числовой границей (как в bullet-чарте Аналитики);
              «—» — статы грузятся, «нет данных» — §7.3-пороги не пройдены.
              v2.34.0: значение с единицей — «52%» (единообразие с Аналитикой). */}
          <b>{eco != null ? `${eco}%` : "—"}</b>
          <small>{eco != null ? ecoBandLabel(eco) : st != null ? "нет данных" : "—"}</small>
        </div>
        <i className="chev">›</i>
      </div>
      {isOpen && st?.snapshot && !extra?.drivingAssessment && (
        <button type="button" disabled={assessment.isFetching} onClick={() => void assessment.refetch()}>
          {assessment.isFetching ? "Загрузка оценки…" : assessment.isError ? "Повторить загрузку оценки" : assessment.data ? "Обновить оценку плавности" : "Рассчитать плавность по GPS"}
        </button>
      )}
      {isOpen && (st ? <TripEntryBody trip={trip} st={st} /> : (
        <div className="trip-body">
          <div className="seg-total">
            <span>Старт</span><b>{start.toLocaleString("ru-RU")}</b>
            <span>Финиш</span><b>{trip.spanEnd ? new Date(trip.spanEnd).toLocaleString("ru-RU") : trip.status === "recording" ? "идёт запись" : "—"}</b>
          </div>
          {trip.durationSec != null && <p>Всего с остановками · {fmtDurMin(trip.durationSec / 60)}</p>}
          {stats.isFetching ? <p role="status">Загрузка детальной статистики…</p> : (
            <div role="status">
              <p>Детальная статистика недоступна. Показаны данные из списка поездок.</p>
              <button type="button" onClick={() => void stats.refetch()}>Повторить загрузку поездки</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function TripEntryBody({
  trip,
  st,
}: {
  trip: import("@/lib/api-client").TripListItem;
  st: CardStats;
}) {
  // «откуда → куда»: адреса первой/последней активной точки поездки (ТЗ §11 —
  // адрес старта теперь показывается, раньше — только финиш)
  const from = useReverseGeocode(trip.startLat ?? null, trip.startLon ?? null);
  const to = useReverseGeocode(trip.endLat ?? null, trip.endLon ?? null);

  const startStr = new Date(trip.spanStart).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  const endStr = trip.spanEnd
    ? new Date(trip.spanEnd).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "long",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  const avgKmh = st.avgSpeed != null ? st.avgSpeed * 3.6 : null;
  const maxKmh = st.maxSpeed != null ? st.maxSpeed * 3.6 : null;
  const spanSec = st.duration;
  const pausesSec = st.interFragmentGapSec ?? 0;
  const r = st.route;
  const source = r?.provider === "2gis" ? "2ГИС" : r?.provider === "haversine" ? "По прямой" : r?.provider?.toUpperCase();
  const traffic = r?.provider === "2gis" && (r.trafficDurationSec ?? 0) > 0;
  // v2.38.1 (ревью F22): share-эндпоинт сессионный — для серверной Trip
  // (N записей) берём первую запись состава
  const shareSessionId = trip.sessionIds[0] ?? st.fragments?.[0]?.id ?? null;

  return (
    <div className="trip-body">
      <div className="seg-total" style={{ marginBottom: 10 }}>
        <span>старт:</span>
        <b>{startStr}</b>
        <span>финиш:</span>
        <b>{endStr ?? (trip.status === "recording" ? "идёт запись" : "—")}</b>
      </div>
      <div className="seg-total" style={{ marginBottom: 10 }}>
        <span>откуда:</span>
        <b
          style={{ fontWeight: 600 }}
          data-tip={`Адрес старта поездки | Определён по координатам GPS — первая активная точка${from.data?.city ? ` · ${from.data.city}` : ""}${from.data?.address ? ` | Полный адрес: ${from.data.address}` : ""}`}
        >
          {/* v2.28.0: улица + город (запрос владельца: улицы повторяются
              между Саратовом и Энгельсом — без города старт не читается);
              город не дублируем, если он уже в подписи (fallback-варианты
              «район/город», legacy-кэш без city — как было).
              Полный адрес — в data-tip (нативный title убран: с ним на
              desktop всплывали два тултипа друг поверх друга) */}
          {from.data
            ? `← ${withCity(from.data.short, from.data.city ?? null)}`
            : from.isLoading
              ? "адрес старта…"
              : "—"}
        </b>
      </div>
      {to.data ? (
        <div className="seg-total" style={{ marginBottom: 10 }}>
          <span>куда:</span>
          <b
            style={{ fontWeight: 600 }}
            data-tip={`Адрес финиша поездки | Определён по координатам GPS${to.data.cached ? " · взят из кэша" : ""}`}
          >
            → {to.data.short}
          </b>
        </div>
      ) : null}
      <div className="stats-grid" style={{ marginTop: 0, marginBottom: 10 }}>
        <Stat
          value={`${fmtNumber(st.pointCount)}`}
          tip="Сколько точек GPS записано | Повторяющиеся и ошибочные точки отброшены"
          label="GPS-точек"
        />
        <Stat
          value={`${(st.distance / 1000).toFixed(1).replace(".", ",")} км`}
          tip="Пройденный путь | Считается только во время движения — стоянки и парковка не учитываются"
          label="Дистанция"
        />
        <Stat
          value={fmtDurMin(spanSec / 60)}
          tip="От старта до финиша | Включая паузы между записями и остановки короче 15 минут"
          label="Длительность"
        />
        <Stat
          value={fmtDurMin(st.activeDurationSec / 60)}
          tip="Время в поездке | Движение, светофоры и пробки — без длительных стоянок"
          label="В поездке"
        />
        <Stat
          value={avgKmh != null ? `${avgKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Средняя скорость | Путь делится на время в поездке: светофоры и пробки учтены, стоянки — нет"
          label="Ср. скорость"
        />
        <Stat
          value={maxKmh != null ? `${maxKmh.toFixed(1).replace(".", ",")} км/ч` : "—"}
          tip="Максимальная скорость | Пик за всю поездку; ошибки GPS отфильтрованы"
          label="Макс. скорость"
        />
        <Stat
          value={fmtSecFull(st.movingTime)}
          tip="Время в движении | Всё время в движении: старт — от 5 км/ч, остановка — ниже 2 км/ч"
          label="В движении"
        />
        <Stat
          value={fmtSecFull(st.idleTime)}
          tip="Время стоянок | Скорость ниже 2 км/ч: светофоры, ожидание, парковка"
          label="Стоянки"
        />
        <Stat
          value={fmtSecFull(pausesSec)}
          tip="Паузы между записями | Телефон приостанавливал отправку данных — записи объединены в одну поездку"
          label="Паузы между записями"
        />
        <Stat
          value={fmtSecFull(st.gapTime)}
          tip="Разрывы сигнала | Паузы в данных GPS длиннее 30 секунд"
          label="Разрывы"
        />
      </div>
      <div className="seg-total" style={{ marginBottom: 10 }}>
        <span>{source ?? "Маршрут"} · {traffic ? "с учётом пробок по статистике" : "пробки не подтверждены"}</span>
        <b>
          {r?.planComparable === false ? (
            <>План недоступен · совпадение пути {r.planCoverage == null ? "не проверено" : Math.round(r.planCoverage * 100) + "%"}
              {r.planDistanceM != null && ` (${(r.planDistanceM / 1000).toFixed(1)} из ${(st.distance / 1000).toFixed(1)} км)`}</>
          ) : r?.planDurationSec && r.planDistanceM && r.provider !== "haversine" ? (
            <>План {fmtDurMin(r.planDurationSec / 60)} · факт {fmtDurMin(st.activeDurationSec / 60)}
              {st.activeDurationSec > 0 && ` · ${st.activeDurationSec >= r.planDurationSec ? "+" : "−"}${fmtDurMin(Math.abs(st.activeDurationSec - r.planDurationSec) / 60)}`}</>
          ) : "Нет дорожного прогноза"}
        </b>
      </div>
      {trip.sessionCount > 1 || (st.fragments ?? []).length > 1 ? (
        <>
          <div className="frag-head">
            <span>записи этой поездки</span>
            <span>{pluralRu((st.fragments ?? trip.sessionIds).length, ["фрагмент", "фрагмента", "фрагментов"])}</span>
          </div>
          <div className="frag-list">
            {(st.fragments ?? []).map((f) => (
              <TripFragmentRow key={f.id} sessionId={f.id} startTime={f.startTime} endTime={f.endTime} pointCount={f.pointCount} status={f.status} />
            ))}
          </div>
        </>
      ) : null}
      <div className="t-ev">
        Поездка собрана автоматически: записи одного устройства с паузами
        короче 15 минут объединены в одну. Путь, скорость и оценка плавности
        считаются по всей поездке целиком — цифры совпадают с вкладкой
        «Аналитика».
      </div>
      {/* v2.38.1 (ревью F22): вход в share-фичу — кнопка «Поделиться» в
          раскрытой карточке (до деструктивного «Удалить») */}
      {shareSessionId != null ? (
        <div style={{ marginTop: 10 }}>
          <ShareButton sessionId={shareSessionId} fragmentCount={trip.sessionCount} />
        </div>
      ) : null}
      {/* v2.30.0: удаление поездки пользователем (запрос владельца) — в
          раскрытой карточке, двухшаговое подтверждение без модалки */}
      <DeleteTripControl tripId={trip.id} sessionCount={trip.sessionCount} />
    </div>
  );
}

// v2.30.0: управление удалением поездки. Шаг 1 — subdued-кнопка «Удалить
// поездку»; шаг 2 — инлайн-подтверждение с честным текстом (без отмены —
// undelete в UI нет, admin/restore восстанавливает только всю БД). 409 от
// сервера («ещё записывается») показывается инлайн. Кнопки — 44px touch.
function DeleteTripControl({ tripId, sessionCount }: { tripId: string; sessionCount: number }) {
  const del = useDeleteTrip();
  const [confirming, setConfirming] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  if (del.isPending) {
    return (
      <div className="t-del">
        <span className="t-del-hint">Удаляем поездку…</span>
      </div>
    );
  }

  if (!confirming) {
    return (
      <div className="t-del">
        <button type="button" className="t-del-btn" onClick={() => { setErr(null); setConfirming(true); }}>
          Удалить поездку
        </button>
        {err ? <span className="t-del-err">{err}</span> : null}
      </div>
    );
  }

  return (
    <div
      className="t-del t-del-confirm"
      role="alertdialog"
      aria-label="Подтверждение удаления поездки"
    >
      {/* v2.30.0 (QA-фикс): НЕТ data-tip на контейнере — bindTips вешает на
          [data-tip] click-обработчик с stopPropagation(), который ГЛОТАЕТ
          клики по кнопкам внутри (React-корень не получает событие). Конвенция
          кодовой базы: data-tip — только на листьях без интерактивных детей. */}
      <span className="t-del-hint">
        Поездка будет удалена
        {sessionCount > 1 ? ` вместе с ${sessionCount} ${pluralRu(sessionCount, ["записью", "записями", "записями"])}` : ""}
        , включая GPS-точки. Отменить будет нельзя.
      </span>
      <span className="t-del-actions">
        <button
          type="button"
          className="t-del-btn t-del-go"
          onClick={() => {
            setErr(null);
            del.mutate(tripId, {
              onSuccess: () => {
                // карточка исчезнет после инвалидации списков (useDeleteTrip)
                setConfirming(false);
              },
              onError: (e) => {
                setErr(e instanceof Error ? e.message : "Не удалось удалить поездку — попробуйте ещё раз");
                setConfirming(false);
              },
            });
          }}
        >
          Да, удалить
        </button>
        <button type="button" className="t-del-cancel" onClick={() => setConfirming(false)}>
          Отмена
        </button>
      </span>
    </div>
  );
}

// Строка-фрагмент поездки: время · дистанция (из кэша session-stats) · статус
function TripFragmentRow({
  sessionId,
  startTime,
  endTime,
  pointCount,
  status,
}: {
  sessionId: string;
  startTime: string;
  endTime: string | null;
  pointCount: number;
  status: string;
}) {
  const stats = useSessionStats(sessionId, { live: status === "recording" });
  const st = new Date(startTime);
  const en = endTime ? new Date(endTime) : null;
  const t = (d: Date) =>
    `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const distKm = stats.data ? stats.data.distance / 1000 : null;
  return (
    <div
      className="frag-row"
      data-tip={`Запись ${sessionId.slice(0, 8)} | ${fmtNumber(pointCount)} ${pluralRu(pointCount, ["точка", "точки", "точек"])} GPS · ${SESSION_STATUS_RU[status] ?? status}`}
    >
      <b className="mono">
        {t(st)}–{en ? t(en) : "…"}
      </b>
      <span>{distKm != null ? `${distKm.toFixed(1).replace(".", ",")} км` : "…"}</span>
      <span>
        {fmtNumber(pointCount)} {pluralRu(pointCount, ["т.", "т.", "т."])}
      </span>
      <span className={`chip chip-${status === "recording" ? "amber chip-live" : "gray"}`} style={{ fontSize: 9 }}>
        {SESSION_STATUS_RU[status] ?? status}
      </span>
    </div>
  );
}
