# Спецификация администратора — «Телемат»

> **Актуальность:** исторические сведения о проде и старом контуре не являются инструкцией к текущему выпуску. Действующие правила, архитектура и ограничения — [CURRENT.md](CURRENT.md). Состояние инфраструктуры требует отдельной проверки.


> **Сервис:** Телемат («Телеметрия поездок») · **Актуально на:** 2026-09-17 (прод — v2.38.2, деплой 21:06 UTC; fix-паки ревью v2.38.1+v2.38.2, откат — ветка `backup/pre-fixpacks-2026-09-17`)
> **Расположение:** https://github.com/markovsaratov-crypto/telemetria-poedzok/blob/main/docs/ADMIN_SPEC.md
> **Объём:** 21 раздел · архитектура, деплой, токены, API, бэкапы, STRIDE, наблюдаемость
> Формат: Markdown (только MD, без DOCX-издания)
> Источник истины по метрикам: `docs/METHODOLOGY.md` (62 метрики в 8 группах + служебный идентификатор `routeHash`).

## Содержание

- [1. Введение](#1-введение)
- [2. Обзор системы](#2-обзор-системы)
  - [2.1. Архитектура](#21-архитектура)
  - [2.2. Технологический стек](#22-технологический-стек)
  - [2.3. Производственные гарантии](#23-производственные-гарантии)
- [3. Установка и развёртывание](#3-установка-и-развёртывание)
  - [3.1. Требования к окружению](#31-требования-к-окружению)
  - [3.2. Установка зависимостей](#32-установка-зависимостей)
  - [3.3. Запуск в режиме разработки](#33-запуск-в-режиме-разработки)
  - [3.4. Сборка для продакшена](#34-сборка-для-продакшена)
  - [3.5. Конфигурация render.yaml](#35-конфигурация-renderyaml)
- [4. Переменные окружения](#4-переменные-окружения)
  - [4.1. Авторизация и секреты](#41-авторизация-и-секреты)
  - [4.2. База данных и хранилище](#42-база-данных-и-хранилище)
  - [4.3. Лимиты запросов](#43-лимиты-запросов)
  - [4.4. Ворчер](#44-ворчер)
  - [4.5. Маршрутизация](#45-маршрутизация)
  - [4.6. MovingTime (state machine)](#46-movingtime-state-machine)
  - [4.7. EcoScore (CAP-методика)](#47-ecoscore-cap-методика)
  - [4.8. HMM map matching (Viterbi)](#48-hmm-map-matching-viterbi)
  - [4.9. Сравнительные метрики (Theil-Sen, P75, routeHash)](#49-сравнительные-метрики-theil-sen-p75-routehash)
  - [4.10. Retention и удаление](#410-retention-и-удаление)
- [5. Авторизация и токены](#5-авторизация-и-токены)
  - [5.1. Механизмы авторизации](#51-механизмы-авторизации)
  - [5.2. Cookie с HMAC-подписью](#52-cookie-с-hmac-подписью)
  - [5.3. Ротация токенов](#53-ротация-токенов)
  - [5.4. Endpoint'ы авторизации](#54-endpointы-авторизации)
- [6. Управление данными](#6-управление-данными)
  - [6.1. Схема базы данных](#61-схема-базы-данных)
  - [6.2. Идемпотентность ingest](#62-идемпотентность-ingest)
  - [6.3. Soft-delete и grace period](#63-soft-delete-и-grace-period)
  - [6.4. Retention policy (10 лет)](#64-retention-policy-10-лет)
  - [6.5. Миграции БД](#65-миграции-бд)
- [7. API администратора](#7-api-администратора)
  - [7.1. POST /api/admin/backup](#71-post-apiadminbackup)
  - [7.2. POST /api/admin/restore](#72-post-apiadminrestore)
  - [7.3. POST /api/admin/requeue](#73-post-apiadminrequeue)
  - [7.4. GET /api/admin/jobs](#74-get-apiadminjobs)
  - [7.5. POST /api/admin/settings](#75-post-apiadminsettings)
  - [7.6. GET /api/audit](#76-get-apiaudit)
  - [7.7. POST /api/admin/backup/github](#77-post-apiadminbackupgithub)
- [8. Резервное копирование и восстановление](#8-резервное-копирование-и-восстановление)
  - [8.1. Уровень 1: Turso managed snapshots](#81-уровень-1-turso-managed-snapshots)
  - [8.2. Уровень 2: Logical dump (JSON)](#82-уровень-2-logical-dump-json)
  - [8.3. Уровень 3: GitHub backup](#83-уровень-3-github-backup)
  - [8.4. BackupJob lifecycle](#84-backupjob-lifecycle)
  - [8.5. Процедура ручного бэкапа](#85-процедура-ручного-бэкапа)
- [9. Журнал аудита](#9-журнал-аудита)
  - [9.1. Логируемые действия](#91-логируемые-действия)
  - [9.2. Структура записи AuditLog](#92-структура-записи-auditlog)
- [10. Лимиты запросов (Rate Limiting)](#10-лимиты-запросов-rate-limiting)
- [11. Безопасность](#11-безопасность)
  - [11.1. STRIDE threat model (кратко)](#111-stride-threat-model-кратко)
  - [11.2. Security headers](#112-security-headers)
  - [11.3. CORS](#113-cors)
  - [11.4. Payload-лимиты](#114-payload-лимиты)
- [12. Маршрутизация и цепочка провайдеров](#12-маршрутизация-и-цепочка-провайдеров)
  - [12.1. 2ГИС carrouting 6.0.0](#121-2гис-carrouting-600)
  - [12.2. OSRM Demo Server](#122-osrm-demo-server)
  - [12.3. Гаверсинус (40 км/ч)](#123-гаверсинус-40-кмч)
  - [12.4. Circuit breaker](#124-circuit-breaker)
  - [12.5. Snap-to-grid кэш](#125-snap-to-grid-кэш)
  - [12.6. HMM map matching (Viterbi)](#126-hmm-map-matching-viterbi)
  - [12.7. Theil-Sen для RouteTrend](#127-theil-sen-для-routetrend)
  - [12.8. Перцентиль P75 для HotspotSegments](#128-перцентиль-p75-для-hotspotsegments)
- [13. Ворчер (Worker)](#13-ворчер-worker)
  - [13.1. Архитектура](#131-архитектура)
  - [13.2. Атомарный захват задач](#132-атомарный-захват-задач)
  - [13.3. Обработка задачи (пайплайн)](#133-обработка-задачи-пайплайн)
  - [13.4. Health endpoint](#134-health-endpoint)
  - [13.5. Graceful shutdown](#135-graceful-shutdown)
- [14. Наблюдаемость](#14-наблюдаемость)
  - [14.1. Prometheus-метрики](#141-prometheus-метрики)
  - [14.2. Health-check](#142-health-check)
  - [14.3. Структурированное логирование](#143-структурированное-логирование)
  - [14.4. AlertManager правила](#144-alertmanager-правила)
- [15. Управление настройками](#15-управление-настройками)
  - [15.1. TWO_GIS_API_KEY](#151-two_gis_api_key)
  - [15.2. TWO_GIS_PROXY_URL](#152-two_gis_proxy_url)
  - [15.3. OSRM_BASE_URL](#153-osrm_base_url)
  - [15.4. RETENTION_DAYS и GRACE_PERIOD_DAYS](#154-retention_days-и-grace_period_days)
- [16. Процедуры эксплуатации](#16-процедуры-эксплуатации)
  - [16.1. Создание резервной копии](#161-создание-резервной-копии)
  - [16.2. Восстановление из бэкапа](#162-восстановление-из-бэкапа)
  - [16.3. Повторная постановка зависшей задачи](#163-повторная-постановка-зависшей-задачи)
  - [16.4. Просмотр журнала аудита](#164-просмотр-журнала-аудита)
  - [16.5. Просмотр метрик](#165-просмотр-метрик)
  - [16.6. Проверка здоровья](#166-проверка-здоровья)
  - [16.7. Обновление API-ключа 2ГИС](#167-обновление-api-ключа-2гис)
  - [16.8. Резервное копирование в GitHub](#168-резервное-копирование-в-github)
- [17. Мониторинг и алерты](#17-мониторинг-и-алерты)
- [18. Развёртывание в продакшен](#18-развёртывание-в-продакшен)
  - [18.1. Чек-лист перед деплоем](#181-чек-лист-перед-деплоем)
  - [18.2. Миграция SQLite → Turso](#182-миграция-sqlite--turso)
- [19. Устранение неполадок](#19-устранение-неполадок)
- [20. Приложения](#20-приложения)
- [Приложение А. Полный список API endpoint'ов](#приложение-а-полный-список-api-endpointов)
- [Приложение Б. Глоссарий](#приложение-б-глоссарий)
- [21. Приёмка и критерии готовности](#21-приёмка-и-критерии-готовности)

---
## 1. Введение

Настоящий документ является исчерпывающей спецификацией администратора системы «Телеметрия поездок». Документ предназначен для специалистов, отвечающих за развёртывание, настройку, мониторинг и сопровождение системы в производственной среде.

Целевая аудитория: системные администраторы, DevOps-инженеры, технические специалисты с опытом работы с Next.js, Prisma, SQLite/Turso и контейнерными технологиями. Документ предполагает базовое понимание HTTP API, принципов авторизации и баз данных.

Область применения: все компоненты системы — API-сервер на Next.js 16, ворчер-мини-сервис на Bun, база данных SQLite/Turso, фронтенд (веб-панель и мобильный интерфейс), а также интеграции с внешними сервисами (2ГИС, OSRM, GitHub, Vercel/Render).

Документ дополняет:

- **Методологию** (`docs/METHODOLOGY.md`) — источник истины по формулам всех 62 метрик в 8 группах + служебный идентификатор `routeHash` (snap-to-grid + topologyHash, раздел 10.0 методологии; поле Session.routeHash — FK routeId → админская Route отдельная сущность).
- Техническое задание «Метрики и мобильный интерфейс».

Фокус настоящего документа — эксплуатационные аспекты: установка, настройка, переменные окружения, HMM/Viterbi map matching, state machine для MovingTime, CAP-методика для EcoScore, routeHash-группировка, резервное копирование, мониторинг, устранение неполадок.

> Состав: +9 метрик (ActiveTrip, AccelerationRMS, JerkRMS, SpeedConsistencyIndex, BearingConsistency, UTurnCount, TurnCount, HighSpeedCornering, SessionReliability), +`routeHash` как служебный идентификатор с `topologyHash`, изменённые формулы MovingTime/IdleTime/AvgSpeed/EcoScore/Map matching/RouteTrend/HotspotSegments, переименование групп и заголовков, расширенный глоссарий (см. приложение Б). Подробности — в методологии.

## 2. Обзор системы

«Телеметрия поездок» — это сервис непрерывного сбора, хранения и анализа GPS-данных автомобильных поездок с план-фактным анализом. Система ориентирована на личное использование (однопользовательская модель) и предназначена для владельца-водителя, записывающего поездки через приложение Sensor Logger на iPhone.

### 2.1. Архитектура

Система построена по клиент-серверной модели с четырьмя основными компонентами:

- Мобильный клиент — приложение Sensor Logger на iPhone, отправляющее GPS-точки через HTTP API.

- API-сервер — Next.js 16 (App Router) с API Routes, обрабатывающий ingest, CRUD сессий и маршрутов, экспорт, администрирование, а также on-demand расчёт метрик по 62 показателям методологии.

- Ворчер — **in-process-воркер** (Next.js `instrumentation.ts`, работает внутри web-сервиса Render): опрашивает очередь TrafficJob и обрабатывает задачи маршрутизации (2ГИС с `utc` = момент старта → OSRM → гаверсинус; мульти-leg маршрутизация поездок). Отдельный мини-сервис на Bun (`mini-services/worker`, порт 3001) — опциональная изолированная альтернатива для песочницы, в проде НЕ развёрнут (render.yaml содержит только web + 5 cron; см. §12.6, TECHNICAL §17).

- Веб-клиент — React-фронтенд с Leaflet-картой, 5 вкладок (Обзор, Поездки, Маршруты, Импорт, Администрирование) и мобильным интерфейсом на /m.

### 2.2. Технологический стек

| **Слой**                  | **Технология**                       | **Назначение**                               |
|---------------------------|--------------------------------------|----------------------------------------------|
| Фронтенд                  | Next.js 16 (App Router)              | SSR/SSG, React Server Components, API Routes |
| Стилизация                | Tailwind CSS 4 + OKLCH               | Адаптивная вёрстка, CSS-переменные темы      |
| Карта                     | React-Leaflet + Leaflet              | Интерактивная карта с GPS-треком             |
| Валидация                 | Zod                                  | Схемы валидации всех API-запросов            |
| ORM                       | @libsql/client + Prisma 6.x (типы)  | Прямые prepared-запросы; Prisma — генерация типов из schema.prisma (движок ORM не используется, см. src/lib/db.ts) |
| БД (прод)                 | Turso / LibSQL                       | Реплицируемая SQLite                         |
| БД (dev)                  | SQLite (локальный)                   | Локальная разработка                         |
| Маршрутизация             | 2ГИС carrouting 6.0.0                | Построение маршрутов и пробки                |
| Маршрутизация (резерв)    | OSRM Demo Server                     | Fallback при отказе 2ГИС                     |
| Маршрутизация (последний) | Гаверсинус (40 км/ч)                 | Прямая дистанция                             |
| Map matching               | HMM (Viterbi) — НЕ задействован в проде | Сопоставление GPS-точек сегментам — проектная спецификация (раздел 17.2 методологии; план-факт — трип-уровень) |
| Сравнительная статистика  | Theil-Sen + bootstrap CI 95%         | Устойчивый тренд (раздел 10.5 методологии)   |
| Скоринг водителя          | CAP (Continuous Acceleration Profiling) | EcoScore, калибруется по референсному корпусу |
| Ворчер                    | Next.js instrumentation (in-process) | Асинхронная обработка TrafficJob (2ГИС→OSRM→гаверсинус) |
| Логирование               | Pino (JSON)                          | Структурированные логи с requestId           |
| Метрики                   | Самописный реестр `src/lib/metrics.ts` (v2.38.2, ревью F73: ранее ошибочно «prom-client» — зависимости нет) | Prometheus text exposition на /api/metrics |
| Лимиты                    | In-memory LRU / Redis sliding window | Защита от перегрузки                         |
| Деплой                    | Render / Vercel Pro                  | Контейнеризация или serverless               |

### 2.3. Производственные гарантии

Система спроектирована с учётом production-grade требований. Ключевые гарантии:

- **Безопасность** — STRIDE threat model (см. раздел 11), 18 угроз идентифицировано и митигировано.

- **Надёжность** — изолированный ворчер, верифицируемый захват задач через `UPDATE ... RETURNING id`, circuit breaker для 2ГИС, gracefully обрабатываемые edge cases для HMM/Viterbi (нулевые сегменты, сессии без плана, разрывы > 30 сек сбрасывают Viterbi).

- **Корректность метрик** — state machine для MovingTime с гистерезисом 5/2 км/ч + cross-check по displacement + debounce 5 сек; контрольная сумма `MovingTime + IdleTime + GapTime = Duration` проверяется в рантайме; ActiveTrip отсекает «хвосты» записи, поэтому аналитические метрики (AvgSpeed, SpeedDistribution, EcoScore, DurationDeviation) не искажаются стоянками до/после поездки.

- **Группировка маршрутов** — детерминированный `routeHash` (sha256 от snap-to-grid старта/финиша + topologyHash ключевых поворотов, раздел 10.0 методологии) позволяет сравнивать концептуально одинаковые маршруты, даже если пользователь менял название в админ-панели.

- **Устойчивость к выбросам** — `RouteTrend` считается через Theil-Sen (breakdown point 29%) вместо МНК; `HotspotSegments` — через перцентиль P75 вместо среднего; bootstrap в `RouteTrend` детерминирован через PRNG seed из входных данных (принцип идемпотентности).

- **HMM map matching (Viterbi)** — стандарт индустрии (GraphHopper, Valhalla, OSRM snap-to-road, Mapbox Map Matching API). Проектная сложность `O(N × M × K)` при топологии сегментов; фактическая реализация (мини-сервис) — `O(N × M²)` без топологии, см. §12.6.

- **Сохранность данных** — retention 10 лет, soft-delete с grace period 30 дней, 3 уровня резервного копирования с RPO 1 час / RTO 30 минут.

- **Наблюдаемость** — Prometheus-метрики, AlertManager, структурированные логи, контрольная сумма MovingTime/IdleTime/GapTime в логе при нарушении.

## 3. Установка и развёртывание

### 3.1. Требования к окружению

| **Компонент**      | **Минимальная версия** | **Рекомендация**                  |
|--------------------|------------------------|-----------------------------------|
| Node.js            | 20.x                   | 24.x LTS                          |
| Bun                | 1.1.x                  | 1.2.x (для ворчера)               |
| Оперативная память | 512 МБ                 | 2 ГБ (для dev с Turbopack)        |
| Диск               | 1 ГБ                   | 10 ГБ (с учётом retention 10 лет) |
| SQLite / Turso     | LibSQL 0.17+           | Turso для продакшена              |

### 3.2. Установка зависимостей

```
# Клонирование репозитория
git clone <repo-url> telemetria
cd telemetria
# Установка зависимостей
bun install
# Генерация Prisma клиента
bun run db:generate
# Применение схемы к БД (поля topologyHash и кэшированные метрики)
bun run db:push
```

### 3.3. Запуск в режиме разработки

```
# Запуск dev-сервера (порт 3000)
bun run dev
# Ворчер запускается АВТОМАТИЧЕСКИ in-process (instrumentation.ts) — и в песочнице, и в проде
# Опционально (изолированная альтернатива для песочницы): мини-сервис на Bun (порт 3001)
cd mini-services/worker
bun --hot index.ts
```

И в песочнице, и в продакшене ворчер запускается in-process через `instrumentation.ts` (один процесс с API — известное ограничение, см. §12.6 / TECHNICAL §17). Мини-сервис `mini-services/worker` (порт 3001) — опциональная изолированная альтернатива, в проде НЕ развёрнут.

### 3.4. Сборка для продакшена

```
# Сборка Next.js
bun run build
# Запуск продакшен-сервера
bun run start
# npm start (next start)
```

### 3.5. Конфигурация render.yaml

Для развёртывания на Render используется конфигурация `render.yaml`. В ней определён web-сервис (Next.js + in-process ворчер) и 5 cron-сервисов, с переменными окружения и health-check.

```
services:
  - type: web
    name: telemetria-poedzok
    env: node
    buildCommand: bun install && bun run build
    startCommand: bun run start
    healthCheckPath: /health
    envVars:
      - key: DATABASE_URL
        sync: false
      - key: LOGIN_PASSWORD
        sync: false
      # ... остальные env vars (MOVING_TIME_*, ECO_SCORE_*, ROUTE_TREND_*, ...)
  # + 5 cron-сервисов: retention / alerts / backup / github-backup / finalize-sessions
  # Worker-сервиса НЕТ: ворчер работает in-process в web-сервисе (§2.1, §12.6)
```

> v2.33.0: выдержка синхронизирована с фактическим `render.yaml` (только web + 5 cron). Ранее здесь фигурировал отдельный worker-сервис `telemetria-worker` (mini-services/worker, порт 3001) — эта альтернатива в проде никогда не разворачивалась.

## 4. Переменные окружения

Все переменные окружения централизованно определены в `src/lib/env.ts` через Zod-схему с мягкой валидацией и значениями по умолчанию. При отсутствии переменной используется дефолт, система не падает.

### 4.1. Авторизация и секреты

| **Переменная** | **По умолчанию**        | **Описание**                                    |
|----------------|-------------------------|-------------------------------------------------|
| LOGIN_PASSWORD | change-me-please-...    | Пароль входа (≥32 символа, timing-safe compare) |
| SESSION_SECRET | super-secret-...        | Секрет для HMAC-подписи cookie (≥32 символа)    |
| API_KEY        | api-key-server-side-... | Bearer-токен для server-side чтения (≥32)       |
| INGEST_TOKEN   | ingest-token-...        | Bearer-токен для /api/ingest (≥32)              |
| CRON_SECRET    | cron-secret-...         | Bearer-токен для ворчера (≥32)                  |
| ADMIN_TOKEN    | admin-token-...         | Bearer-токен для админ-операций (≥32)           |

**⚠️ Критично: в продакшене ВСЕ секреты должны быть заменены на сильные случайные значения длиной не менее 32 символов. Значения по умолчанию — только для разработки.**

### 4.2. База данных и хранилище

| **Переменная**              | **По умолчанию**    | **Описание**                                   |
|-----------------------------|---------------------|------------------------------------------------|
| DATABASE_URL                | file:./db/custom.db | URL БД (file: для SQLite, libsql:// для Turso) |
| TURSO_AUTH_TOKEN            | (нет)               | Токен аутентификации Turso (для libsql://)     |
| EXPORT_STORAGE_DIR          | /tmp/exports        | Директория для файлов экспорта                 |
| EXPORT_ASYNC_THRESHOLD      | 5000                | Порог асинхронного экспорта (точек)            |
| EXPORT_URL_TTL_HOURS        | 24                  | Срок действия ссылки на файл экспорта (часы)   |
| EXPORT_MAX_FILE_BYTES       | 104857600           | Максимальный размер файла экспорта (100 МБ)    |
| BACKUP_STORAGE_DIR          | /tmp/backups        | Директория для резервных копий                 |
| BACKUP_MAX_ATTEMPTS         | 3                   | Максимальное число попыток бэкапа              |
| BACKUP_VERIFICATION_ENABLED | true                | Верификация контрольной суммой                 |

### 4.3. Лимиты запросов

| **Переменная**         | **По умолчанию** | **Описание**                                        |
|------------------------|------------------|-----------------------------------------------------|
| RATE_LIMIT_BACKEND     | memory           | memory (single-instance) или redis (multi-instance) |
| RATE_LIMIT_MAX_INGEST  | 120              | Лимит /api/ingest (запросов/60с)                    |
| RATE_LIMIT_MAX_DEFAULT | 60               | Лимит по умолчанию для /api/*                      |
| RATE_LIMIT_MAX_AUTH    | 5                | Лимит /api/auth/login (защита от брутфорса)         |
| RATE_LIMIT_MAX_PLAN    | 5                | Лимит /api/plan                                     |
| RATE_LIMIT_MAX_AUDIT   | 60               | Лимит /api/audit                                    |
| RATE_LIMIT_MAX_ADMIN   | 1                | Лимит /api/admin/backup и /restore (в час)          |
| MAX_PAYLOAD_BYTES      | 262144           | Максимальный размер payload (256 КБ)                |
| TARGET_LOAD_RPM        | 100              | Целевая нагрузка (сессий/мин)                       |

### 4.4. Ворчер

| **Переменная**          | **По умолчанию**      | **Описание**                          |
|-------------------------|-----------------------|---------------------------------------|
| WORKER_ID               | worker-local          | Идентификатор инстанса ворчера        |
| WORKER_PORT             | 3001                  | Порт HTTP API ворчера                 |
| WORKER_POLL_INTERVAL_MS | 5000                  | Интервал опроса очереди (мс)          |
| WORKER_BATCH_SIZE       | 10                    | Размер батча захвата задач            |
| WORKER_MAX_CONCURRENCY  | 5                     | Максимальная конкурентность (p-limit) |
| WORKER_API_BASE         | http://localhost:3000 | Базовый URL API (для ворчера)         |

### 4.5. Маршрутизация

| **Переменная**              | **По умолчанию**                | **Описание**                          |
|-----------------------------|---------------------------------|---------------------------------------|
| TWO_GIS_API_KEY             | (пусто)                         | API-ключ 2ГИС (для carrouting 6.0.0)  |
| TWO_GIS_PROXY_URL           | (пусто)                         | URL прокси для обхода блокировок 2ГИС |
| OSRM_BASE_URL               | https://router.project-osrm.org | URL OSRM-сервера                      |
| CIRCUIT_BREAKER_THRESHOLD   | 5                               | Порог отказов для размыкания цепи     |
| CIRCUIT_BREAKER_TIMEOUT_SEC | 30                              | Таймаут разомкнутого состояния (сек)  |

### 4.6. MovingTime (state machine)

Параметры конечного автомата `idle | moving | gap` для расчёта `MovingTime`, `IdleTime`, `GapTime`. Подробное обоснование порогов — в методологии, раздел 4.6.

| **Переменная**                          | **По умолчанию** | **Описание**                                                              |
|-----------------------------------------|------------------|---------------------------------------------------------------------------|
| MOVING_TIME_HYSTERESIS_HIGH_KMH          | 5                | Порог перехода idle → moving (км/ч)                                       |
| MOVING_TIME_HYSTERESIS_LOW_KMH          | 2                | Порог перехода moving → idle (км/ч); между 2 и 5 состояние сохраняется   |
| MOVING_TIME_DEBOUNCE_SEC                | 5                | Минимальная длительность состояния перед подтверждением перехода (сек)   |
| MOVING_TIME_GAP_SEC                     | 30               | Порог разрыва записи (сек); интервалы > этого попадают в GapTime         |
| SPARSE_MOVE_MIN_M                       | 75               | v2.36.0 (§4.6а): порог перемещения (м) для разреженного движения в тишине > 30 c; ниже — GapTime как раньше |

> Контрольная сумма `MovingTime + IdleTime + GapTime = Duration` инвариантна; нарушение логируется на уровне warn с `requestId`. Разреженные интервалы подтверждённого движения (§4.6а) начисляются в MovingTime.

### 4.7. EcoScore (CAP-методика)

Параметры CAP (Continuous Acceleration Profiling) для расчёта `EcoScore`. Полная формула — в методологии, раздел 7.3.

| **Переменная**                       | **По умолчанию**        | **Описание**                                                              |
|--------------------------------------|-------------------------|---------------------------------------------------------------------------|
| ECO_SCORE_CAP_BASELINE               | (пусто)                 | Базовая линия CAP: пусто = авто-калибровка по медиане корпуса живых сессий (≥60 точек каждая; фильтра по SessionReliability НЕТ); <5 сессий → дефолты 0.5/0.4/0.3, < ECO_SCORE_MIN_CALIBRATION_CORPUS (30) → маржа ×1.2; иначе — 0.5/0.4/0.3 (braking/accel/jerk) |
| ECO_SCORE_CAP_PENALTY_EXPONENT       | 2                       | Экспонента насыщающего штрафа (сигмоида §7.3). v2.38.2 (ревью F65): дефолт приведён к документированной формуле (actual/baseline)² — было 1.5; прежняя кривая доступна через env для преемственности шкалы; при смене поднять SESSION_CACHE_VERSION (§7.3 п.7). ВНИМАНИЕ: render.yaml пинует 1.5 — синхронизировать при деплое v2.38.2 |
| ECO_SCORE_MIN_CALIBRATION_CORPUS     | 30                      | Минимальный размер референсного корпуса для калибровки (иначе дефолт)     |
| ECO_SCORE_MIN_BASELINE_VALUE         | 0.05                    | Защита от вырождения: базовая линия не может быть меньше                  |
| ECO_SCORE_MIN_ACTIVE_DISTANCE_KM     | 5                       | Порог insufficient_data-РЕЙТИНГА: поездки короче — value вычисляется, rating = insufficient_data (v2.38.2, ревью F66: в null-гейт методологии и состав корпуса НЕ влияет) |
| ECO_SCORE_MIN_ACTIVE_DURATION_SEC    | 300                     | То же для длительности активной поездки (5 мин; v2.38.2, ревью F66)      |

### 4.8. HMM map matching (Viterbi)

Параметры Hidden Markov Model для сопоставления GPS-точек сегментам плана (раздел 17.2 методологии).

> **v2.38.2 (ревью F70):** параметры — ТОЛЬКО мини-сервиса. Конвейер HMM в проде не реализован, поля не читались никем в `src/` — переменные УДАЛЕНЫ из прод-конфига `src/lib/env.ts` (и никогда не задавались в `render.yaml`). `mini-services/worker/processor.ts` читает их напрямую из `process.env` окружения мини-сервиса (envNumber, дефолты 5/5 зашиты в коде).

| **Переменная** (окружение мини-сервиса) | **Дефолт processor.ts** | **Описание**                                                          |
|-------------------------|------------------|---------------------------------------------------------------------------|
| HMM_TRANSITION_BETA_M   | 5.0              | Параметр перехода: `p(s_j→s_k) = (1/β) × exp(-Δ_route(s_j,s_k)/β)`, м     |
| HMM_EMISSION_SIGMA_M    | 5.0              | Стандартное отклонение эмиссионной вероятности (GPS-погрешность, м)       |

> При сбросе Viterbi (разрыв > `MOVING_TIME_GAP_SEC`) счётчик `hmm_mapmatching_fallback_total` не инкрементируется — это нормальное поведение. Fallback-метка ставится, только если Viterbi не нашёл ни одного валидного пути (N×M=0 или все V[N-1][j] = -∞).

> Значения синхронны с разделом 17.2 методологии (σ = 5, β = 5). Сам конвейер HMM map matching в продакшене НЕ задействован (примечание в §12.6).

### 4.9. Сравнительные метрики (Theil-Sen, P75, routeHash)

Параметры для устойчивых агрегатов по группе «Сравнительные метрики по маршруту».

| **Переменная**                       | **По умолчанию** | **Описание**                                                              |
|--------------------------------------|------------------|---------------------------------------------------------------------------|
| ROUTE_TREND_BOOTSTRAP_THRESHOLD      | 200              | При числе сессий > этого порога — bootstrap Theil-Sen вместо полного O(n²) |
| ROUTE_TREND_BOOTSTRAP_SAMPLES        | 200              | Количество случайных попарных наклонов в bootstrap; seed = FNV-1a(даты)   |
| HOTSPOT_SEGMENTS_PERCENTILE          | 75               | Перцентиль для отсечения хронически пробочных сегментов                   |
| HOTSPOT_SEGMENTS_THRESHOLD           | 0.5              | Порог P75: сегмент попадает в HotspotSegments, если `P75 < 0.5`           |
| ROUTE_ID_SNAP_GRID_DEG               | 0.0005 (~55 м)   | Шаг snap-to-grid для routeHash/topologyHash (§10.0) и кэша маршрутизации (§12.5), градусы (v2.38.2, F64: в ранних редакциях ошибочно `ROUTE_ID_SNAP_GRID_M`) |
| ROUTE_CACHE_TTL_HOURS                | 24               | TTL in-memory кэша маршрутизации §12.5 (v2.38.2, F64; LRU ≤512 — константа модуля) |
| TELEMAT_TIMEZONE                     | Europe/Saratov  | Часовой пояс оператора: часовые бакеты §10.3/§10.4 методологии и ToD-бакет кэша §12.5 (v2.38.2, F68; IANA-имя, невалидное → серверный пояс) |

### 4.10. Retention и удаление

| **Переменная**            | **По умолчанию** | **Описание**                         |
|---------------------------|------------------|--------------------------------------|
| RETENTION_DAYS            | 3650             | Срок хранения сессий (10 лет)        |
| GRACE_PERIOD_DAYS         | 30               | Срок мягкого удаления до hard-delete |
| RETENTION_ARCHIVE_ENABLED | true             | Авто-архивация перед удалением       |
| ARCHIVE_RETENTION_DAYS   | 3650             | Срок хранения архивов                |
| AUDIT_RETENTION_DAYS      | 3650             | Срок хранения журнала аудита         |

## 5. Авторизация и токены

Изначально система строилась как однопользовательская (single-user, personal-use). С v2.23.0 — **multi-user с изоляцией данных**: `REGISTRATION_ENABLED=true` (прод), каждая сессия/поездка/маршрут принадлежит пользователю (`userId`); права через роли: `role=user` видит ТОЛЬКО свои данные (scope-фильтры `dataScopeFor()` во всех пользовательских роутах — /api/sessions, /api/trips, /api/routes/*, /api/stats, /api/sessions/[id]/*); `admin` и cron-токены видят всё; legacy-записи без `userId` видит только legacy-владелец (unclaimed-режим). IDOR закрыт изоляцией: чужая запись неотличима от отсутствующей (404).

### 5.1. Механизмы авторизации

| **Механизм**        | **Применение**                                   | **Хранение**                           |
|---------------------|--------------------------------------------------|----------------------------------------|
| Cookie (HMAC)       | Веб-клиент → все API                             | HttpOnly, Secure, SameSite=Strict, 24ч |
| Bearer API_KEY      | Server-side чтение (SSR/RSC)                     | Env var, never in bundle               |
| Bearer INGEST_TOKEN | Sensor Logger → /api/ingest                      | Env var                                |
| Bearer CRON_SECRET  | Ворчер → worker API, cron                        | Env var                                |
| Bearer ADMIN_TOKEN  | Админ-операции (backup, restore, requeue, audit) | Env var, ≥32 символа                   |

### 5.2. Cookie с HMAC-подписью

Имя cookie: `telem_session` (dev, без префикса `__Host-`) / `__Host-telem_session` (продакшен, с префиксом). Атрибуты: HttpOnly (защита от XSS), Secure (только HTTPS в продакшене), SameSite=Strict (защита от CSRF), Path=/, Max-Age=86400 (24 часа).

Payload cookie: `base64url(JSON({sub:"owner", iat, exp})) + "." + base64url(HMAC-SHA256(SESSION_SECRET, payload))`. Срок действия: `iat + 86400` секунд. Sliding renewal: если `exp - now < 3600` (1 час) — cookie перевыпускается в ответе.

### 5.3. Ротация токенов

Для ротации любого токена: обновить значение в переменной окружения, перезапустить сервис. Все активные сессии остаются валидными (cookie не зависит от токенов). Для инвалидации всех cookie — сменить `SESSION_SECRET`, после чего все существующие подписи станут невалидными.

### 5.4. Endpoint'ы авторизации

| **Endpoint**       | **Метод** | **Назначение**                      |
|--------------------|-----------|-------------------------------------|
| /api/auth/login    | POST      | Вход (установка cookie)             |
| /api/auth/logout   | POST      | Выход (удаление cookie)             |
| /api/auth/me       | GET       | Текущая сессия; для user — личный ingestToken |
| /api/auth/register | POST      | Регистрация (multi-user расширение) |

Лимит на `/api/auth/login`: 5 запросов в минуту с IP (защита от брутфорса). При превышении — HTTP 429 с `retryAfter: 60`.

## 6. Управление данными

### 6.1. Схема базы данных

Схема содержит 9 моделей: `User`, `Session`, `GpsPoint`, `Route`, `RouteCache`, `TrafficJob`, `AuditLog`, `ExportJob`, `BackupJob`, плюс служебная таблица `Setting`. Ключевые отношения и индексы:

| **Модель** | **Назначение**                       | **Ключевые поля**                                                                           |
|------------|--------------------------------------|---------------------------------------------------------------------------------------------|
| User       | Пользователь (multi-user расширение) | email, passwordHash, role, apiKey (= личный инжест-токен)                                  |
| Session    | Поездка                              | deviceId, clientId, startTime, endTime, pointCount, status, deletedAt, routeHash, topologyHash, routeId (FK → Route), notes, tags |
| GpsPoint   | GPS-точка                            | sessionId, lat, lon, speed, altitude, accuracy, timestamp (BigInt), **bearing** (используется в BearingConsistency, UTurnCount, TurnCount, HighSpeedCornering, routeHash/topologyHash) |
| Route      | Избранный маршрут                    | name, startLat/Lon, endLat/Lon, **topologyHash** (для стабильной идентификации при переименовании) |
| RouteCache | Кэш маршрутизации                    | hash (unique), result JSON, todBucket, expiresAt                                            |
| TrafficJob | Задача обработки трафика             | sessionId, status, attempts, priority, scheduledFor, lockedBy, result, error                |
| AuditLog   | Журнал аудита                        | action, targetId, targetType, actorType, metadata, createdAt                                |
| ExportJob  | Задача экспорта                      | sessionId, format, status, fileUrl, expiresAt                                               |
| BackupJob  | Задача резервного копирования        | status, type, filePath, checksum, attempts                                                  |

**Схема Session (поля кэша метрик — опциональные):**

| **Поле**                 | **Тип**  | **Модель** | **Назначение**                                                              |
|--------------------------|----------|------------|-----------------------------------------------------------------------------|
| topologyHash             | String?  | Session    | Хэш последовательности ключевых точек маршрута; компонент для routeHash (раздел 10.0 методологии) |
| topologyHash             | String?  | Route      | Стабильная идентификация маршрута при переименовании (для группировки сравнительных метрик) |
| activeDuration           | Float?   | Session    | Кэш `ActiveDuration` для избежания пересчёта on-demand                     |
| preTripIdle              | Float?   | Session    | Хвост записи в начале (сек)                                                |
| postTripIdle             | Float?   | Session    | Хвост записи в конце (сек)                                                 |
| activeIdleTime           | Float?   | Session    | Стоянки внутри активной поездки (сек)                                       |
| accelerationRms          | Float?   | Session    | Кэш AccelerationRMS (м/с²)                                                  |
| jerkRms                  | Float?   | Session    | Кэш JerkRMS (м/с³)                                                          |
| speedConsistencyIndex    | Float?   | Session    | Кэш SpeedConsistencyIndex (0..1)                                            |
| bearingConsistency       | Float?   | Session    | Кэш BearingConsistency (0..1)                                               |
| uTurnCount               | Int?     | Session    | Кэш UTurnCount                                                              |
| turnCount                | Int?     | Session    | Кэш TurnCount                                                               |
| highSpeedCornering       | Int?     | Session    | Кэш HighSpeedCornering                                                      |
| sessionReliability       | Float?   | Session    | Кэш SessionReliability (0..1); используется для фильтра корпуса EcoScore    |

> Поле `bearing Float?` активно используется. Все кэш-поля опциональны (`?`) — их отсутствие означает «не посчитано»; фактический расчёт происходит on-demand при `GET /api/sessions/[id]/stats`, после чего поля заполняются и переиспользуются до обновления точек.

### 6.2. Идемпотентность ingest

Поле `clientId` (UUID) в `Session` обеспечивает идемпотентность. Уникальный индекс `@@unique([deviceId, clientId])` предотвращает дубликаты. При повторной отправке того же пакета возвращается существующая сессия с `duplicate: true` (HTTP 200 вместо 201).

### 6.3. Soft-delete и grace period

Удаление сессии — мягкое: устанавливается `deletedAt = now()`, статус = `'deleted'`. Grace period — 30 дней (`GRACE_PERIOD_DAYS`). В течение этого периода сессия исключается из списков, но остаётся в БД и может быть восстановлена. После истечения grace period — hard delete через retention-cron.

### 6.4. Retention policy (10 лет)

Политика хранения: `RETENTION_DAYS = 3650` (10 лет). Обоснование: соответствует максимальному сроку хранения персональных данных по законодательству РФ для личной аналитики. Ежедневная cron-задача (00:30 UTC) проверяет сессии с `endTime < now - RETENTION_DAYS` и удаляет их. Перед удалением создаётся `ExportJob` (JSON-архив), если `RETENTION_ARCHIVE_ENABLED = true`.

### 6.5. Миграции БД

Миграции следуют принципу expand-contract: сначала добавляем новые поля/таблицы (expand), затем переносим данные, затем удаляем старые (contract). Проверка деструктивных миграций через `scripts/check-migrations.sh` (prisma migrate diff + grep на `DROP`, `DELETE`, `RENAME`). В песочнице используется `bun run db:push` (без миграций, прямая синхронизация схемы).

**Схема БД (expand-only миграции; текущее состояние):**

```
# 1. Добавить поля на Session и Route (expand)
prisma migrate dev --name add_v2_9_topology_and_caches
# 2. Пуш в прод-Turso через прод-креды
bun run db:push
# 3. Бэк-заполнение routeHash/topologyHash для существующих сессий (ворчер, см. 13.3)
# 4. Бэк-заполнение кэшей метрик on-demand (ленивая стратегия: при первом открытии)
```

## 7. API администратора

Все админские endpoint'ы требуют Bearer `ADMIN_TOKEN` (≥32 символа) в заголовке `Authorization`. Лимиты жёсткие — 1 запрос в час на backup/restore.

### 7.1. POST /api/admin/backup

Создание резервной копии базы данных. Возвращает `backupId` и статус `pending`. Резервное копирование выполняется синхронно в route handler (в песочнице) или через `BackupJob` (в продакшене).

**Запрос:**

```
POST /api/admin/backup
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json
{ }
```

**Ответ 202:**

```
{ "backupId": "cmbk_xxx...", "status": "pending", "createdAt": "2026-08-28T12:00:00Z" }
```

**Пример curl:**

```
curl -X POST https://your-domain/api/admin/backup \
  -H "Authorization: Bearer admin-token-32-chars-minimum-cccccccc"
```

Лимит: 1 запрос в час. Верификация: контрольная сумма SHA-256, размер файла. Срок хранения: 90 дней rolling.

### 7.2. POST /api/admin/restore

Восстановление базы данных из резервной копии. Указывается `backupId` существующей копии.

**Запрос:**

```
POST /api/admin/restore
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json
{ "backupId": "cmbk_xxx..." }
```

**Ответ 202:**

```
{ "status": "pending", "backupId": "cmbk_xxx..." }
```

Лимит: 1 запрос в час. Восстановление — деструктивная операция, записывается в `AuditLog`.

### 7.3. POST /api/admin/requeue

Повторная постановка зависшей задачи (dead `TrafficJob`) в очередь. Указывается `jobId`.

**Запрос:**

```
POST /api/admin/requeue
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json
{ "jobId": "cmtj_xxx..." }
```

**Ответ 200:**

```
{ "ok": true, "jobId": "cmtj_xxx...", "status": "pending" }
```

Лимит: 10 запросов в минуту. Используется для восстановления dead-задач (`status='dead'`, `attempts ≥ 3`).

### 7.4. GET /api/admin/jobs

Список `TrafficJob` с фильтрами по статусу. Возвращает задачи с информацией о сессии.

```
GET /api/admin/jobs?status=dead&limit=50
Authorization: Bearer <ADMIN_TOKEN>
```

**Ответ 200:**

```
{
  "jobs": [
    {
      "id": "cmtj_xxx",
      "sessionId": "cms_xxx",
      "status": "dead",
      "attempts": 3,
      "error": "2ГИС timeout",
      "createdAt": "...",
      "updatedAt": "...",
      "session": { "deviceId": "iphone-12", "startTime": "..." }
    }
  ]
}
```

### 7.5. POST /api/admin/settings

Управление настройками системы: `TWO_GIS_API_KEY`, `TWO_GIS_PROXY_URL`, `OSRM_BASE_URL`. Настройки хранятся в БД (таблица `Setting`) и кэшируются в памяти.

```
POST /api/admin/settings
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json
{
  "TWO_GIS_API_KEY": "new-key-value",
  "OSRM_BASE_URL": "https://my-osrm.example.com"
}
```

После обновления настроек кэш инвалидируется. Изменения применяются немедленно для новых запросов.

### 7.6. GET /api/audit

Чтение журнала аудита с курсорной пагинацией и фильтрами.

```
GET /api/audit?cursor=xxx&limit=50&action=session.delete&actorType=user
Authorization: Bearer <ADMIN_TOKEN>
```

**Ответ 200:**

```
{
  "logs": [
    {
      "id": "cmal_xxx",
      "action": "session.delete",
      "targetId": "cms_xxx",
      "targetType": "Session",
      "actorType": "user",
      "actorId": "owner",
      "metadata": "{\"pointCount\": 245, \"reason\": \"user-request\"}",
      "createdAt": "2026-08-28T12:00:00Z"
    }
  ],
  "nextCursor": "cury_yyy"
}
```

Лимит: 60 запросов в минуту. Фильтры: `action` (contains), `actorType`, `targetType`, `cursor`.

### 7.7. POST /api/admin/backup/github

Резервное копирование в GitHub-репозиторий. Создаёт коммит с JSON-дампом БД в указанную ветку. Требует `GITHUB_TOKEN` в настройках.

```
POST /api/admin/backup/github
Authorization: Bearer <ADMIN_TOKEN>
Content-Type: application/json
{
  "repo": "markovsaratov-crypto/telemetria-backups",
  "branch": "main",
  "path": "backups/"
}
```

## 8. Резервное копирование и восстановление

Система реализует 3 уровня резервного копирования для обеспечения RPO 1 час / RTO 30 минут.

### 8.1. Уровень 1: Turso managed snapshots

Turso предоставляет автоматические point-in-time snapshots ежечасно. Хранение 7 дней. Восстановление — через Turso CLI (`turso db restore`). Не требует действий администратора.

### 8.2. Уровень 2: Logical dump (JSON)

Ежедневный логический дамп через `BackupJob`. Полный экспорт всех таблиц в JSON-файл. Хранение 90 дней rolling. Файл сохраняется в `BACKUP_STORAGE_DIR` (или S3-совместимое хранилище). Верификация: контрольная сумма SHA-256, размер файла, обратное чтение.

> **ВАЖНО (Render):** директория по умолчанию `/tmp/backups` — **эфемерная**: при каждом передеплое/рестарте инстанса файлы теряются. Долговременное хранение — GitHub Releases (`github-backup-cron`, еженедельно, требует `GITHUB_TOKEN`+`GITHUB_REPO` в env Render) или подключение постоянного диска. Без настроенного GitHub-бэкапа существует окно потери данных до недели. Restore-путь (`/api/admin/restore`) требует файл в файловой системе инстанса — перед restore дамп нужно залить обратно (например, через `/api/admin/backup` → restore по id не сработает после рестарта).

### 8.3. Уровень 3: GitHub backup

Дополнительная копия JSON-дампа в GitHub-репозиторий. Создаёт коммит в указанной ветке. Преимущество: бесплатное хранение, версионирование, доступ из любой точки. Настраивается через `POST /api/admin/backup/github`.

### 8.4. BackupJob lifecycle

| **Статус** | **Описание**                     | **Действия**                                            |
|------------|----------------------------------|---------------------------------------------------------|
| pending    | Создана, ожидает выполнения      | Выбирается ворчером                                     |
| running    | Ворчер захватил (lockedBy)       | Генерация дампа, загрузка в хранилище                   |
| completed  | Успешно завершена                | filePath, fileSize, checksum заполнены                  |
| failed     | Ошибка после BACKUP_MAX_ATTEMPTS | error заполнен, retry через BACKUP_RETRY_INTERVAL_HOURS |

### 8.5. Процедура ручного бэкапа

Шаги для создания резервной копии вручную:

1. Получить `ADMIN_TOKEN` из переменных окружения.

2. Выполнить `POST /api/admin/backup` с заголовком `Authorization`.

3. Сохранить возвращённый `backupId`.

4. Проверить статус через `GET /api/admin/jobs` (фильтр по `backupId`).

5. После `completed` — скачать файл из `BACKUP_STORAGE_DIR`.

6. Проверить контрольную сумму: `sha256sum backup.json == checksum` из ответа.

## 9. Журнал аудита

Журнал аудита фиксирует все деструктивные и административные операции. Хранится в таблице `AuditLog`. Срок хранения: `AUDIT_RETENTION_DAYS` (10 лет по умолчанию).

### 9.1. Логируемые действия

| **Действие**    | **Цель**    | **Метаданные**                       |
|-----------------|-------------|--------------------------------------|
| session.delete  | Session     | pointCount, reason, gracePeriodDays  |
| session.export  | Session     | format, fileSize                     |
| session.share   | Session     | token (первые 8 символов), expiresAt |
| session.notes   | Session     | notes (bool), tags                   |
| session.purge   | Session     | archivedUrl, pointCount, ageDays     |
| admin.backup    | BackupJob   | backupId, fileSize, checksum         |
| admin.restore   | BackupJob   | backupId                             |
| admin.requeue   | TrafficJob  | jobId, previousStatus                |
| admin.settings  | Setting     | changedKeys[]                        |

### 9.2. Структура записи AuditLog

| **Поле**   | **Тип**        | **Описание**                                      |
|------------|----------------|---------------------------------------------------|
| id         | String (cuid) | Уникальный идентификатор                          |
| action     | String         | Тип действия (см. таблицу выше)                   |
| targetId   | String         | ID целевого объекта                               |
| targetType | String         | Тип целевого объекта (Session, BackupJob, и т.д.) |
| actorType  | String         | user \| system \| api \| retention-cron           |
| actorId    | String?        | ID инициатора (owner, api, worker-local)          |
| metadata   | String (JSON)  | Дополнительные данные в JSON                      |
| sessionId  | String?        | Связанная сессия (если применимо)                 |
| createdAt  | DateTime       | Время события                                     |

## 10. Лимиты запросов (Rate Limiting)

Защита от перегрузки и злоупотреблений. Реализация: in-memory LRU (single-instance, песочница) или Redis sliding window (multi-instance, продакшен). Выбор через `RATE_LIMIT_BACKEND`.

| **Endpoint**       | **Лимит**  | **Окно** | **Ключ**                 |
|--------------------|------------|----------|--------------------------|
| /api/ingest        | 120        | 60 сек   | IP + INGEST_TOKEN        |
| /api/auth/login    | 5          | 60 сек   | IP (защита от брутфорса) |
| /api/admin/backup  | POST: 1/час; GET: 60/мин | 60–3600 сек | POST — Bearer/IP; GET — IP |
| /api/admin/restore | 1          | 3600 сек | Bearer/IP                |
| /api/admin/requeue | 10         | 60 сек   | Bearer/IP                |
| **read-скоп** (GET: /api/sessions, /api/sessions/{id}/stats, /events, /track, /api/stats/batch, /api/events/batch, /api/track/batch, /api/geocode/reverse; POST: /api/sessions/batch) | 240 | 60 сек | IP |
| Прочие /api/*     | 60         | 60 сек   | IP                       |
| /health            | без лимита | —        | —                        |

<!-- Таблица синхронизирована с proxy.ts. -->

При превышении лимита — HTTP 429 с телом `{ error: "Rate limit exceeded", retryAfter: 60 }`. Заголовок `X-RateLimit-Remaining` содержит оставшееся количество запросов.

## 11. Безопасность

### 11.1. STRIDE threat model (кратко)

Система анализируется по модели STRIDE (Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege). 18 угроз идентифицированы, для каждой — митигация.

| **Категория**          | **Угроза**                   | **Митигация**                                        |
|------------------------|------------------------------|------------------------------------------------------|
| Spoofing               | Подделка cookie сессии       | HMAC-SHA256 подпись с SESSION_SECRET                 |
| Spoofing               | Подделка Bearer-токена       | Сравнение с env var, timing-safe                     |
| Tampering              | Модификация GPS-точек        | Zod-валидация, libsql prepared statements          |
| Tampering              | SQL-инъекция                 | libsql prepared statements (no raw SQL)            |
| Repudiation            | Отказ от действия            | AuditLog всех деструктивных операций                 |
| Information Disclosure | Утечка токенов в bundle      | NEXT_PUBLIC_ не используется                        |
| Information Disclosure | IDOR                         | Изоляция данных v2.23.0: scope-фильтры во всех пользовательских роутах (role=user → только свои; чужие записи неотличимы от отсутствующих) |
| Denial of Service      | Flood /api/ingest            | Rate limit 120/мин, in-memory LRU                    |
| Denial of Service      | Брутфорс /api/auth/login     | Rate limit 5/мин с IP                                |
| Elevation of Privilege | Обычный пользователь → админ | Разделение токенов по scope (API_KEY vs ADMIN_TOKEN) |

### 11.2. Security headers

Middleware устанавливает заголовки безопасности на все ответы:

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: geolocation=(), camera=(), microphone=()`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` (продакшен)
- `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'`

### 11.3. CORS

CORS разрешён только для same-origin запросов. Для внешних клиентов (Sensor Logger) — заголовок `Authorization: Bearer`, без CORS (cross-origin по умолчанию запрещён).

### 11.4. Payload-лимиты

- Максимальный размер ingest payload: 256 КБ (`MAX_PAYLOAD_BYTES`).

- Максимальное количество точек в пакете: 1000.

- Максимальный размер CSV/ZIP импорта: 100 МБ (middleware).

- Превышение — HTTP 413 Payload Too Large.

## 12. Маршрутизация и цепочка провайдеров

Построение маршрутов выполняется по цепочке: 2ГИС (primary) → OSRM (fallback) → гаверсинус (последний шанс). Каждый провайдер имеет таймаут и circuit breaker. Сегменты от провайдера (с `bearing`) используются для routeHash/topologyHash §10.0 (топология `nextSegmentIds` нужна только HMM §17.2 — не задействован — и провайдером не запрашивается; v2.38.2, F70: ранее заявлялось ошибочно).

### 12.1. 2ГИС carrouting 6.0.0

Primary провайдер. API: `https://catalog.api.2gis.ru/carrouting/6.0.0` (актуальный хост; устаревший `routing.api.2gis.ru` выведен из эксплуатации — см. `src/lib/routing/chain.ts`). Требует `TWO_GIS_API_KEY`. Возвращает: геометрию маршрута (maneuvers → outcoming_path.geometry LINESTRING), total_distance/total_duration (с пробками), algorithm («с учётом пробок»). Сегменты нормализуются в `chain.ts`: `{lat, lon, distanceM, durationSec, planSpeedKmh, trafficSpeedKmh, trafficSource}` — дистанция/время манёврного пути распределяются по координатам пропорционально (топология `nextSegmentIds` НЕ запрашивается — нужна только HMM §17.2, не задействован; v2.38.2, F70: ранние редакции ошибочно приписывали её ответу 2ГИС, см. §16 методологии). Таймаут: 8 секунд.

### 12.2. OSRM Demo Server

Fallback при отказе 2ГИС. URL: `https://router.project-osrm.org` (`OSRM_BASE_URL`). Бесплатный демо-сервер, без данных о пробках. Возвращает: геометрию, дистанцию, время. Сегменты OSRM также нормализуются к структуре 2ГИС (топология из последовательности геометрии). Таймаут: 8 секунд.

### 12.3. Гаверсинус (40 км/ч)

Последний резерв. Вычисляет прямую дистанцию между стартом и финишем по формуле гаверсинуса. Время = `distance / (40 км/ч / 3.6)` — предположение средней скорости 40 км/ч для городской среды. Не возвращает `segments` (только прямую линию) — план-фактные метрики `SpeedDeviation`, `DistanceDeviation` получают `null`, см. edge cases методологии раздел 17.3.

### 12.4. Circuit breaker

Защита от лавины timeout-ов при отказе 2ГИС. При `CIRCUIT_BREAKER_THRESHOLD` (5) последовательных отказах в течение 1 минуты — circuit breaker размыкается на `CIRCUIT_BREAKER_TIMEOUT_SEC` (30) секунд. Все запросы сразу идут на OSRM без попытки 2ГИС. После 30 сек — half-open: один пробный запрос к 2ГИС, при успехе — замыкание (возврат к primary).

### 12.5. Snap-to-grid кэш

Кэширование результатов маршрутизации. **v2.38.2 (ревью F64): РЕАЛИЗОВАН** — `src/lib/route-cache.ts`, подключён в `routeRequest` (`src/lib/routing/chain.ts`): проверка кэша ДО цепочки провайдеров, запись после успешного ответа 2ГИС/OSRM (гаверсинус-фоллбек не кэшируется). Ключ: `hash(snap-to-grid(start, end) + tod_bucket)`. Snap-to-grid: округление координат до сетки ~55 м × ~35 м (шаг `ROUTE_ID_SNAP_GRID_DEG` = 0.0005° — та же сетка, что и routeHash §10.0; погрешность приемлема для автомобильной маршрутизации). Time-of-day бакеты: 0, 3, 6, 9, 12, 15, 18, 21 (час) — по МЕСТНОМУ времени `TELEMAT_TIMEZONE` (дефолт Europe/Saratov; v2.38.2, F68). TTL кэша: настраиваемый (`ROUTE_CACHE_TTL_HOURS`, по умолчанию 24 часа). Хранилище: **in-memory LRU (≤512 записей, реестр на globalThis — общий для воркера и роутов)**; SQLite-таблица `RouteCache` в рантайме не используется (остаётся в схеме/бэкапах/restore для совместимости дампов — L2-уровень из ранних редакций не реализован: in-memory покрывает суточные повторы, персист в БД добавлял бы чтение/запись на каждый промах). Диагностика попаданий: `RouteResult.cached = true` (персистится в `TrafficJob.result`).

> Тот же механизм snap-to-grid используется для `routeHash` (раздел 10.0 методологии) — тот же шаг `ROUTE_ID_SNAP_GRID_DEG` = 0.0005° (~55 м на широте Москвы; v2.38.2: ранние редакции ошибочно называли переменную `ROUTE_ID_SNAP_GRID_M`).

### 12.6. HMM map matching (Viterbi)

Сопоставление GPS-точек сегментам плана выполняется через **Hidden Markov Model** с декодированием по алгоритму **Viterbi** (раздел 17.2 методологии). Заменяет наивное соответствие «по ближайшей точке», которое систематически ошибается на перекрёстках и параллельных дорогах (путепровод/дорога под ним, дублёр/магистраль).

**Модель:**

- Скрытые состояния: сегменты маршрута `S = {s_0, ..., s_m}`.
- Наблюдения: GPS-точки `O = {o_0, ..., o_n}`.
- Эмиссионная вероятность `p(o_i | s_j) = (1/√(2π·σ²)) · exp(-d²(o_i, s_j)/(2σ²))`, где `d(o, s)` — расстояние от точки до сегмента (haversine), `σ = HMM_EMISSION_SIGMA_M` (по умолчанию 5 м).
- Transition probability `p(s_j → s_k) = (1/β) · exp(-Δ_route(s_j, s_k)/β)` — в ПРОЕКТНОЙ спецификации только для достижимых `s_k` из `s_j` (по `nextSegmentIds`); `β = HMM_TRANSITION_BETA_M` (по умолчанию 5 м).
- Декодирование: `V[i][s] = max over s' (V[i-1][s'] × p(s'→s) × p(o_i | s))`.

> **Статус в продакшене:** конвейер HMM map matching НЕ задействован — метрики и сравнение с планом считаются без сопоставления точек сегментам. Реализация (Viterbi) живёт в `mini-services/worker` — отдельном опциональном сервисе, в проде не развёрнутом (параметры σ/β — переменные окружения мини-сервиса, из прод-конфига `src/lib/env.ts` удалены в v2.38.2, ревью F70).

> **⚠️ Расхождение реализации с моделью (v2.38.2, ревью F70):** фактическая реализация в мини-сервисе БЕЗ топологии сегментов — `nextSegmentIds` провайдеры не возвращают, transition считается для ВСЕХ пар (s_j, s_k) полным перебором предшественников: сложность `O(N × M²)`, а НЕ проектная `O(N × M × K)`. При 5 000 точек × 2 000 сегментов это ~2×10¹⁰ гаверсинусов на джоб — воркер зависнет на часы. Для продакшена обязательна топология сегментов (K средних последовательных преемников 2–4) и/или окно кандидатов по расстоянию; активация мини-сервиса «как есть» на длинных маршрутах недопустима.

**Производительность (проектная, при топологии):** `O(N × M × K)`, `K` — среднее число достижимых следующих сегментов (2–4). Типичная поездка: 1000 точек × 50 сегментов × 3 ≈ 150 000 операций ≈ 5 мс. Длинная поездка (10 000 точек): ~50 мс. **Фактическая (без топологии):** `O(N × M²)` — см. предупреждение выше.

**Edge cases (см. методология 17.3):**

- < 2 точек или 0 сегментов → возвращается пустой результат, метрики плана = `null`.
- Разрыв > `MOVING_TIME_GAP_SEC` → Viterbi сбрасывается и стартует заново с новой точки (не «тянется» через gap).
- Все `V[N-1][j] = -∞` → помечается как `hmm_mapmatching_fallback_total` в Prometheus.

### 12.7. Theil-Sen для RouteTrend

Тренд длительности маршрута (`RouteTrend`, раздел 10.5 методологии) считается через **непараметрическую регрессию Theil-Sen** (медиана попарных наклонов), а не через МНК. Theil-Sen устойчив до 29% выбросов — формальный breakdown point.

Для `n > ROUTE_TREND_BOOTSTRAP_THRESHOLD` (200 по умолчанию) включается bootstrap: ровно `ROUTE_TREND_BOOTSTRAP_SAMPLES` (200) случайных попарных наклонов. PRNG детерминирован: `seed = FNV-1a(строка дат сессий) → mulberry32` — повторный расчёт на тех же входных данных даёт идентичный `RouteTrend` (принцип идемпотентности методологии раздел 2).

Дополнительно: `intercept = median(Y) − RouteTrend × median(X)` для предсказаний; доверительный интервал 95% — из перцентилей `slopes`: `[percentile(slopes, 2.5), percentile(slopes, 97.5)]`.

### 12.8. Перцентиль P75 для HotspotSegments

Хронически пробочные участки (`HotspotSegments`, раздел 10.6 методологии) определяются по **75-му перцентилю** `TrafficSeverity` (не по среднему и не по `avg < 0.6`, ). Условие: `P75 < HOTSPOT_SEGMENTS_THRESHOLD` (0.5 по умолчанию).

Это унифицирует определение «пробки» с `CongestedSegments` (раздел 9.4 методологии) — единый порог 0.5 во всей системе. Перцентиль устойчив к одной аномально хорошей поездке (которая не вытягивает P75).

## 13. Ворчер (Worker)

Ворчер — обработчик асинхронных `TrafficJob`. В песочнице и в продакшене запускается in-process через `instrumentation.ts` (один процесс с API — известное ограничение, см. TECHNICAL §17). Мини-сервис на Bun (порт 3001, `mini-services/worker`) — опциональная изолированная альтернатива, в проде НЕ развёрнут.

### 13.1. Архитектура

- Порт: 3001 (`WORKER_PORT`, жёстко задан).

- Poll-loop: каждые `WORKER_POLL_INTERVAL_MS` (5 сек) запрашивает pending задачи.

- Батч: до `WORKER_BATCH_SIZE` (10) задач за один poll.

- Конкурентность: `p-limit(WORKER_MAX_CONCURRENCY=5)` — максимум 5 задач одновременно.

- Таймаут на задачу: 15 секунд (race с `Promise.race`).

- Retry: делегирован API. При failed — backoff 1с/2с/4с, максимум 3 попытки, затем dead.

### 13.2. Атомарный захват задач

Захват задачи — атомарная операция через SQL `UPDATE ... RETURNING id`. Это предотвращает двойную обработку одной задачи двумя инстансами ворчера:

```
UPDATE TrafficJob
SET status = 'running', lockedBy = ?, lockedAt = ?, updatedAt = ?
WHERE id IN (
  SELECT id FROM TrafficJob
  WHERE status = 'pending' AND scheduledFor <= ?
  ORDER BY priority DESC, scheduledFor ASC
  LIMIT ?
)
RETURNING id, sessionId, attempts;
```

### 13.3. Обработка задачи (пайплайн)

Алгоритм обработки одной `TrafficJob` — расширенный пайплайн с state machine и HMM:

1. **Загрузка точек.** `session.gpsPoints` (поля `lat`, `lon`, `speed`, `altitude`, `accuracy`, `timestamp`, `bearing`).

2. **State machine для MovingTime.** Конечный автомат `idle | moving | gap` с гистерезисом (`MOVING_TIME_HYSTERESIS_HIGH_KMH=5` / `LOW_KMH=2`), cross-check по displacement (отсев GPS-дрейфа), медианным сглаживанием по окну 3 и debounce (`MOVING_TIME_DEBOUNCE_SEC=5`).
   - Возвращает: `{ movingTime, idleTime, gapTime, states[] }`.
   - **Контрольная сумма:** `MovingTime + IdleTime + GapTime = Duration` — проверяется ассерт в рантайме; нарушение логируется на уровне `warn` с `requestId` и `sessionId`.

3. **Независимый расчёт IdleTime.** `IdleTime` считается **независимо** (state machine), а не `Duration − MovingTime`. Разница уходит в `GapTime`.

4. **ActiveTrip boundary detection.** По `states[]`: `firstMovingIdx` = первый индекс `states[i]='moving'`; `lastMovingIdx` = последний. Если `firstMovingIdx === -1` → `hasActiveTrip = false`, все активные метрики = `null`. Иначе:
   - `activeStartTime/EndTime` = timestamps границ.
   - `activeDuration = (activeEndTime − activeStartTime) / 1000` (сек).
   - `preTripIdle`, `postTripIdle`, `activeIdleTime` — хвосты и внутренние стоянки.
   - Инвариант: `preTripIdle + activeDuration + postTripIdle = Duration`.

5. **Маршрутизация.** `routeRequest(start, end, departAtMs)` — цепочка 2ГИС → OSRM → гаверсинус (раздел 12). v2.33.0: в запрос 2ГИС передаётся `utc` (Unix-сек) — время старта маршрутизируемого участка (поездка: `Trip.startTime`; запись: `Session.startTime`; мульти-leg: `startTime` каждого leg) — 2ГИС считает время по статистике пробок на этот момент («план на момент старта»). У мульти-leg поездок маршрутизируется каждый leg отдельно (дистанции/времена суммируются).
   - Если точек < 2 — завершить с `provider='haversine'`, `distanceM=0`, `segments=[]`.
   - Старт/финиш — `activeStartCoord`/`activeEndCoord` (не «первые/последние точки»!), чтобы хвосты записи не уводили план-факт.

6. **CAP-расчёт EcoScore.** Двухуровневый гейт (v2.38.2, ревью F66 — синхронизировано с кодом; прежде заявлялось, что env-пороги гейтят сам расчёт):
   - **Методологический пол существования значения** (жёстко в коде, §7.3): `hasActiveTrip` И `Distance ≥ 500 м` И `activeDuration ≥ 60 с` И `≥ 60 точек` — иначе `EcoScore = null`, `rating = insufficient_data` (пол не конфигурируется: операторский порог в пол менял бы состав калибровочного корпуса и медианные базлайны).
   - **Операторский порог качественной оценки** (env): `Distance < ECO_SCORE_MIN_ACTIVE_DISTANCE_KM` (5) или `activeDuration < ECO_SCORE_MIN_ACTIVE_DURATION_SEC` (300) → значение ВЫЧИСЛЯЕТСЯ, но `rating = insufficient_data`.
   - При выполнении порогов:
     - `BrakingRate = Σ a[i]²·dt[i] / Distance_km` для `a[i] < 0`.
     - `AccelRate`, `JerkRate` — аналогично.
     - Базовая линия: если `ECO_SCORE_CAP_BASELINE` задан — используется; иначе — авто-калибровка по медиане корпуса ВСЕХ живых сессий с ≥60 точками (фильтра по SessionReliability НЕТ); <5 сессий → дефолты 0.5/0.4/0.3, корпус < `ECO_SCORE_MIN_CALIBRATION_CORPUS` (30) → маржа ×1.2 к медиане (семантика single-user корпуса — коучинг относительно собственной медианы, см. §7.3 методологии).
     - `EcoScore = 100 × (1 − 0.45·penalty(BrakingRate, BASELINE_BRAKING) − 0.30·penalty(AccelRate, BASELINE_ACCEL) − 0.25·penalty(JerkRate, BASELINE_JERK))`, `clamp(0, 100)`; `penalty = 1 − 1/(1 + (actual/baseline)^ECO_SCORE_CAP_PENALTY_EXPONENT)` (дефолт 2 — формула §7.3, v2.38.2/F65).
   - При NaN/Infinity → `EcoScore = null`, `rating = insufficient_data`.

7. **Новые поведенческие метрики.** В активной части записи (между `firstMovingIdx` и `lastMovingIdx`):
   - `AccelerationRMS` — СКО ускорений, м/с².
   - `JerkRMS` — СКО рывков (`da/dt`), м/с³.
   - `SpeedConsistencyIndex` — `1 − SpeedStdDev / AvgSpeed`, clamp(0, 1).
   - `BearingConsistency` — `1 − circularStdDev(bearings) / 180`, clamp(0, 1).
   - `UTurnCount` — счётчик разворотов (|Δbearing| > 150°, dt ≤ 10 с, скорость > 10 км/ч; displacement-гейта нет).
   - `TurnCount` — счётчик поворотов (30° < |Δbearing| ≤ 150°, dt ≤ 5 с, скорость > 5 км/ч).
   - `HighSpeedCornering` — счётчик резких манёвров на высокой скорости (|Δbearing| > 45°, dt ≤ 5 с, скорость > 60 км/ч).
   - `HarshBrakingCount`, `HarshAccelCount` — события считаются только в активной части (старт движения = нормальный разгон, не harsh).

8. **SessionReliability composite.** `SessionReliability = CompletenessScore × driftScore × PlausibilityScore` (раздел 11.6 методологии). `driftScore` — P95 displacement между соседними точками стационарного участка (обе точки в `idle`, записанная скорость < 1 м/с, dt > 0), отсекает GPS-дрейф на стоянке; физическое движение (ползание, импульс разгона) дрейфом не считается, пустой набор стационарных интервалов — нейтральный множитель 1,0. При < 2 точках — `null`, rating `insufficient_data`.

9. **HMM (Viterbi) map matching** (проектная спецификация; в проде НЕ задействован — см. §12.6 и §17.2 методологии):
   - Если `segments.length > 0` и `points.length ≥ 2`: `hmmMapMatch(points, segments, HMM_EMISSION_SIGMA_M, HMM_TRANSITION_BETA)` → `segmentPerPoint[]`.
   - Если Viterbi вернул пустой результат (нет валидного пути) — счётчик `hmm_mapmatching_fallback_total`++, метрика `SpeedDeviation = null`.
   - Разрыв > `MOVING_TIME_GAP_SEC` → Viterbi сбрасывается и стартует заново.
   - **Фактически (v2.33.0):** `SpeedDeviation` считается на уровне поездки/записи — `(actualAvgSpeed − planSpeed) / planSpeed`, где `planSpeed = PlanDistance / PlanDuration` (реальная плановая скорость 2ГИС).

10. **routeHash computation via topologyHash (snap-to-grid):**
    - `snapToGrid(activeStartCoord, ROUTE_ID_SNAP_GRID_DEG)` + `snapToGrid(activeEndCoord, ROUTE_ID_SNAP_GRID_DEG)` + `topologyHash` (sha256 последовательности ключевых точек поворота с |Δbearing| > 60°, округлённых через snap-to-grid).
    - `routeHash = sha256(startGrid + ":" + endGrid + ":" + topologyHash).slice(0, 16)`.
    - Гарантия: одинаковый `routeHash` для двух поездок по одному пути с небольшим отличием в старте/финиша (до 55 м); разный `routeHash` для разных путей с одинаковыми концами.
    - Именование: в БД/коде/API — `Session.routeHash` (группировка); `Session.routeId` — отдельный FK на админскую сущность Route, назначается вручную, в группировке не участвует.

11. **Сравнительные метрики (обновлённые):**
    - `RouteAvgDuration`, `RouteBestDuration`, `RouteWorstDuration`, `RouteTrafficPattern` — агрегаты по `activeDuration` (не по `Duration`).
    - `RouteTrend` — Theil-Sen (раздел 12.7), bootstrap при `n > ROUTE_TREND_BOOTSTRAP_THRESHOLD`.
    - `HotspotSegments` — `P75 < HOTSPOT_SEGMENTS_THRESHOLD` (раздел 12.8).
    - Фильтр: только сессии с `SessionReliability ≥ 0.5` участвуют в сравнительных метриках.

12. **Завершение задачи.** `completeJob(status='completed', result={provider, distanceM, durationSec, polyline, segments, trafficFetched, trafficUtc, legCount, legDirectM, planDistanceM, planDurationSec})`. При ошибке — `completeJob(status='failed', error=msg)`; если `attempts < 3` — backoff и возврат в pending.

13. **Обновление Session.** `Session.status = 'completed'`, заполнение кэш-полей (`activeDuration`, `preTripIdle`, `postTripIdle`, `activeIdleTime`, `accelerationRms`, `jerkRms`, `speedConsistencyIndex`, `bearingConsistency`, `uTurnCount`, `turnCount`, `highSpeedCornering`, `sessionReliability`, `topologyHash`). Поля `routeHash`/`routeId` на Session устанавливаются пайплайном метрик (routeHash — группировка, routeId — FK на админскую Route).

### 13.4. Health endpoint

Health web-сервиса (ворчер in-process — его состояние в поле `worker`; метрики очереди — `/api/worker/health` с cron-токеном):

```
GET /health
{
  "status": "ok",
  "db": "ok",
  "worker": "ok",
  "workerUptimeSec": 3600,
  "circuits": {},
  "rateLimiter": { "buckets": 0, "backend": "memory" },
  "version": "2.33.0",
  "uptime": 3600.5,
  "targetLoadRpm": 100,
  "rateLimitMaxIngest": 120
}
```

> v2.33.0: пример синхронизирован с фактическим ответом прод-`/health`. Ранее здесь фигурировал `GET /health?XTransformPort=3001` — это роут мини-сервиса mini-services/worker (порт 3001), который в проде НЕ развёрнут; отдельного процесса ворчера нет.

### 13.5. Graceful shutdown

При `SIGINT`/`SIGTERM` ворчер:

1. Устанавливает `shuttingDown = true`, останавливает poll-timer.

2. Ждёт до 10 секунд завершения in-flight задач.

3. Останавливает HTTP-сервер (`server.stop(true)`).

4. `Exit 0`.

## 14. Наблюдаемость

### 14.1. Prometheus-метрики

Метрики доступны на `GET /api/metrics` в формате Prometheus text exposition. **v2.38.2 (ревью F73 — синхронизировано с кодом):** зависимость `prom-client` НЕ используется — реестр самописный (`src/lib/metrics.ts`): in-memory счётчики/gauges на `globalThis` (общие для API-роутов и in-process воркера), сериализация в текстовый формат Prometheus вручную (`metricsText()`, `# HELP`/`# TYPE` + лейблы `key="value"`). Гистограммы — эмуляция буферами p95 в памяти инстанса. Параллелизм воркера — p-limit (`WORKER_MAX_CONCURRENCY`, по умолчанию 5 — см. §4.4/§13.1).

| **Метрика**                          | **Тип**           | **Описание**                                              |
|---------------------------------------|-------------------|-----------------------------------------------------------|
| ingest_total                          | counter           | Всего запросов ingest                                     |
| ingest_duplicate_total                | counter           | Дубликаты (идемпотентность)                               |
| traffic_job_completed_total           | counter           | Завершённые TrafficJob                                    |
| traffic_job_failed_total              | counter           | Проваленные TrafficJob                                    |
| routing_fallback_total                | counter           | Fallback на резервный провайдер                           |
| routing_provider                      | counter (labeled) | По провайдеру: 2gis, osrm, haversine                      |
| rate_limit_rejected_total             | counter           | Отклонено лимитом                                         |
| session_delete_total                  | counter           | Soft-delete сессий                                        |
| export_total                          | counter (labeled) | По формату и статусу                                      |
| export_duration_seconds               | histogram         | Длительность экспорта                                     |
| retention_purge_total                 | counter (labeled) | Очистка по retention (archived=true\|false)               |
| retention_purge_age_seconds           | histogram         | Возраст удалённых сессий                                  |
| worker_pending_jobs                   | gauge             | Ожидающие TrafficJob                                      |
| worker_running_jobs                   | gauge             | Выполняющиеся TrafficJob                                  |
| http_request_duration_seconds         | histogram         | Длительность HTTP-запросов                                |
| active_trip_computations_total        | counter           | Расчёты ActiveTrip (разовые на сессию)                    |
| hmm_mapmatching_runs_total            | counter           | Запуски HMM/Viterbi map matching — инкрементируется ТОЛЬКО внешним мини-сервис-воркером (протокол /api/worker/complete); прод-инстанс не инкрементирует (HMM не задействован, v2.38.2, F70) |
| ~~hmm_mapmatching_fallback_total~~    | counter           | НЕ РЕАЛИЗОВАН (v2.38.2, F70): заявлен в ранних редакциях, в коде счётчик отсутствует — fallback-случай (avgLogProb = −∞) не инкрементирует ничего; строка оставлена как историческая справка |
| route_id_assignments_total            | counter           | Установленные routeHash на Session                        |
| eco_score_calculations_total          | counter           | Расчёты EcoScore (CAP)                                    |
| eco_score_low_reliability_total       | counter           | Сессии с SessionReliability < порога (excluded из корпуса)|
| moving_time_control_sum_violations    | counter           | Нарушения инварианта MovingTime+IdleTime+GapTime=Duration  |
| trip_live_join_total                  | counter           | v2.35.0: живое вливание записи в поездку (полный состав, METHODOLOGY §4.11а) |
| trip_stats_cache_hit_total            | counter           | v2.38.0: статы поездки отданы из in-memory кэша (отпечаток строки Trip + ключ базлайнов; TECHNICAL §10.3а) |
| trip_stats_cache_miss_total           | counter           | v2.38.0: полный пересчёт статов поездки (холод/инвалидация/сдвиг корпус-калибровки) |

### 14.2. Health-check

```
GET /health
{
  "status": "ok",
  "db": "ok",
  "worker": "ok",
  "circuits": { "2gis": "closed", "osrm": "closed" },
  "rateLimiter": { "buckets": 0, "backend": "memory" },
  "version": "2.11.0",
  "uptime": 3600,
  "targetLoadRpm": 100,
  "rateLimitMaxIngest": 120
}
```

Эндпоинт без авторизации и без лимита. Используется для uptime-мониторинга (Render/Vercel health check, keep-alive cron).

### 14.3. Структурированное логирование

Логи в формате JSON (Pino-совместимый). Каждая запись содержит: `time`, `level`, `msg`, `requestId` (сквозной идентификатор запроса), и контекстные поля (`sessionId`, `jobId`, `deviceId`, `routeHash`, `topologyHash`, и т.д.).

```
{"time":"2026-08-28T12:00:00.000Z","level":"info","msg":"job completed","requestId":"uuid","jobId":"cmtj_xxx","status":"completed","provider":"osrm","distanceM":12345,"durationSec":678,"routeHash":"a1b2c3d4e5f60718","topologyHash":"9f8a7b6c","activeDuration":672}
```

Нарушение контрольной суммы:

```
{"time":"2026-08-28T12:01:00.000Z","level":"warn","msg":"moving time control sum violated","requestId":"uuid","sessionId":"cms_xxx","movingTime":670,"idleTime":20,"gapTime":5,"duration":700,"deltaSec":5}
```

### 14.4. AlertManager правила

| **Правило**                  | **Условие**                            | **Действие**          |
|------------------------------|----------------------------------------|-----------------------|
| ingest_error_rate            | errors/total > 5% за 5 мин             | Алерт в Slack/email   |
| traffic_job_dead_rate        | dead/total > 10% за 1 час              | Проверить 2ГИС API    |
| backup_failure               | status=failed 3 раза подряд            | Ручное вмешательство  |
| db_size_growth               | рост > 100 МБ/день                     | Проверить retention   |
| api_latency_p95              | p95 > 2 сек за 5 мин                   | Масштабирование       |
| worker_stuck                 | pending > 50 в течение 10 мин          | Перезапуск ворчера    |
| hmm_mapmatching_fallback_rate| fallback/runs > 20% за 1 час           | Проверить segments    |
| moving_time_control_sum_violations | increase > 0 за 10 мин            | Проверить state machine config |
| eco_score_low_reliability_spike | low_reliability/calculations > 50% за 1 час | Проверить GPS-приёмник устройства |

## 15. Управление настройками

### 15.1. TWO_GIS_API_KEY

API-ключ для доступа к 2ГИС carrouting 6.0.0. Получение: кабинет разработчика 2ГИС (https://dev.2gis.ru). Хранение: в таблице `Setting` (зашифровано) или в env var `TWO_GIS_API_KEY`. Ротация: через `POST /api/admin/settings`. Без ключа — сразу fallback на OSRM.

### 15.2. TWO_GIS_PROXY_URL

URL прокси-сервера для обхода региональных блокировок 2ГИС. Если 2ГИС недоступен из дата-центра (например, Vercel US), запросы направляются через прокси. Формат: `https://proxy.example.com/`. Пусто — прямое подключение.

### 15.3. OSRM_BASE_URL

URL OSRM-сервера. По умолчанию: `https://router.project-osrm.org` (демо, без гарантий SLA). Для продакшена рекомендуется self-hosted OSRM (Docker-контейнер с данными OSM региона).

### 15.4. RETENTION_DAYS и GRACE_PERIOD_DAYS

`RETENTION_DAYS`: срок хранения сессий до hard-delete (3650 дней = 10 лет). `GRACE_PERIOD_DAYS`: срок мягкого удаления до физического удаления (30 дней). Изменение через env var, применяется немедленно.

## 16. Процедуры эксплуатации

### 16.1. Создание резервной копии

```
# 1. Создать бэкап
curl -X POST https://your-domain/api/admin/backup \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# 2. Проверить статус
curl https://your-domain/api/admin/jobs?status=completed \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# 3. Скачать файл
scp server:/tmp/backups/backup-xxx.json .
# 4. Верифицировать
sha256sum backup-xxx.json
```

### 16.2. Восстановление из бэкапа

```
curl -X POST https://your-domain/api/admin/restore \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"backupId": "cmbk_xxx"}'
```

### 16.3. Повторная постановка зависшей задачи

```
# 1. Найти dead-задачи
curl https://your-domain/api/admin/jobs?status=dead \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# 2. Повторно поставить в очередь
curl -X POST https://your-domain/api/admin/requeue \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jobId": "cmtj_xxx"}'
```

### 16.4. Просмотр журнала аудита

```
# Последние 50 записей
curl "https://your-domain/api/audit?limit=50" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# Фильтр по действию
curl "https://your-domain/api/audit?action=session.delete&limit=20" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

### 16.5. Просмотр метрик

```
curl https://your-domain/api/metrics
# Или через Prometheus:
# scrape_config:
#   - job_name: telemetria
#     static_configs:
#       - targets: ['your-domain:443']
#     scheme: https
#     metrics_path: /api/metrics
```

### 16.6. Проверка здоровья

```
curl https://your-domain/health | jq .
# Ожидаемый ответ:
# {
#   "status": "ok",
#   "db": "ok",
#   "worker": "ok",
#   "version": "2.11.0"
# }
```

### 16.7. Обновление API-ключа 2ГИС

```
curl -X POST https://your-domain/api/admin/settings \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"TWO_GIS_API_KEY": "new-key-value"}'
```

### 16.8. Резервное копирование в GitHub

```
curl -X POST https://your-domain/api/admin/backup/github \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "repo": "markovsaratov-crypto/telemetria-backups",
    "branch": "main",
    "path": "backups/"
  }'
```

## 17. Мониторинг и алерты

Мониторинг осуществляется через Prometheus-метрики и health-check. Рекомендуемая конфигурация AlertManager:

```
groups:
  - name: telemetria
    rules:
      - alert: IngestErrorRate
        expr: rate(ingest_total{status="error"}[5m]) / rate(ingest_total[5m]) > 0.05
        for: 5m
        annotations:
          summary: "Ingest error rate > 5%"
      - alert: TrafficJobDeadRate
        expr: rate(traffic_job_failed_total[1h]) / rate(traffic_job_completed_total[1h]) > 0.10
        for: 1h
        annotations:
          summary: "TrafficJob dead rate > 10%"
      - alert: BackupFailure
        expr: increase(backup_failed_total[1h]) > 0
        for: 1h
        annotations:
          summary: "Backup failed"
      - alert: WorkerStuck
        expr: worker_pending_jobs > 50
        for: 10m
        annotations:
          summary: "Worker stuck (pending > 50)"
      - alert: HmmMapmatchingFallbackRate
        expr: rate(hmm_mapmatching_fallback_total[1h]) / rate(hmm_mapmatching_runs_total[1h]) > 0.20
        for: 1h
        annotations:
          summary: "HMM map matching fallback > 20%"
      - alert: MovingTimeControlSumViolations
        expr: increase(moving_time_control_sum_violations[10m]) > 0
        for: 10m
        annotations:
          summary: "MovingTime control sum violated"
```

## 18. Развёртывание в продакшен

### 18.1. Чек-лист перед деплоем

- Все секреты (`LOGIN_PASSWORD`, `SESSION_SECRET`, `API_KEY`, `INGEST_TOKEN`, `CRON_SECRET`, `ADMIN_TOKEN`) заменены на сильные случайные значения ≥32 символа.

- `DATABASE_URL` указывает на Turso (`libsql://`), не на локальный SQLite.

- `RATE_LIMIT_BACKEND=redis` (если multi-instance) или `memory` (single-instance).

- `TWO_GIS_API_KEY` получен и установлен через `/api/admin/settings`.

- Cookie name: `__Host-telem_session` (с префиксом, требует HTTPS).

- `CIRCUIT_BREAKER_THRESHOLD` и `TIMEOUT_SEC` настроены.

- Health-check endpoint доступен без авторизации.

- Бэкапы настроены (ежедневный logical dump + GitHub backup).

- Prometheus scrape настроен на `/api/metrics`.

- AlertManager правила импортированы.

- Схема применена к БД: `bun run db:push` добавил поля `topologyHash` на `Session` и `Route`, а также кэш-поля метрик на `Session` (`activeDuration`, `preTripIdle`, `postTripIdle`, `activeIdleTime`, `accelerationRms`, `jerkRms`, `speedConsistencyIndex`, `bearingConsistency`, `uTurnCount`, `turnCount`, `highSpeedCornering`, `sessionReliability`). Миграция expand-only — деструктивных операций нет.

- **Smoke-test ActiveTrip:** для тестовой сессии с ≥2 точками проверено, что `MovingTime + IdleTime + GapTime = Duration` (контрольная сумма); лог `moving_time_control_sum_violations` не растёт.

- **Проверка routeHash:** для завершённой сессии с `pointCount ≥ 2` поле `Session.routeHash` не null (присвоено через `topologyHash`).

- **HMM map matching edge cases:** проверено, что вызов HMM с `< 2` точками и/или с `segments.length = 0` не крашит процесс (возвращает пустой массив). `hmm_mapmatching_fallback_total` инкрементируется корректно.

- Параметры state machine (`MOVING_TIME_HYSTERESIS_HIGH_KMH`, `LOW_KMH`, `DEBOUNCE_SEC`, `GAP_SEC`) — или дефолт, или явно заданы.

- Параметры CAP EcoScore (`ECO_SCORE_CAP_BASELINE`, `ECO_SCORE_CAP_PENALTY_EXPONENT`, `ECO_SCORE_MIN_*`) — или дефолт, или явно заданы (v2.38.2: `ECO_SCORE_REFERENCE_CORPUS_PATH` удалён из документации — в коде переменная отсутствовала, корпус считается eco-corpus.ts на лету).

- Параметры HMM — переменные окружения мини-сервиса (v2.38.2, F70: из прод-конфига `src/lib/env.ts` удалены; в проде HMM не задействован) — или дефолты processor.ts, или явно заданы в окружении мини-сервиса.

- Параметры сравнительных метрик (`ROUTE_TREND_BOOTSTRAP_THRESHOLD`, `ROUTE_TREND_BOOTSTRAP_SAMPLES`, `HOTSPOT_SEGMENTS_PERCENTILE`, `HOTSPOT_SEGMENTS_THRESHOLD`, `ROUTE_ID_SNAP_GRID_DEG`) — или дефолт, или явно заданы (v2.38.2: `ROUTE_ID_SNAP_GRID_M` → фактическое имя `ROUTE_ID_SNAP_GRID_DEG`).

### 18.2. Миграция SQLite → Turso

```
# 1. Создать Turso БД
turso db create telemetria
# 2. Получить URL и токен
turso db show telemetria --url
turso db tokens create telemetria
# 3. Экспортировать данные из SQLite
sqlite3 db/custom.db .dump > dump.sql
# 4. Импортировать в Turso (через libsql CLI)
libsql dump.sql -u libsql://... -t token
# 5. Обновить DATABASE_URL и TURSO_AUTH_TOKEN в env
# 6. Backfill routeHash/topologyHash для исторических сессий (ворчер)
```

## 19. Устранение неполадок

| **Симптом**                          | **Причина**                                          | **Решение**                                                                  |
|---------------------------------------|------------------------------------------------------|------------------------------------------------------------------------------|
| 503 Service Unavailable               | Сервис не запущен или health-check failed            | Проверить логи, перезапустить сервис                                         |
| 429 Too Many Requests                | Превышен rate limit                                  | Уменьшить частоту запросов, увеличить `RATE_LIMIT_MAX_*`                     |
| 401 Unauthorized                      | Неверный токен или истёкшая cookie                   | Проверить `Authorization` заголовок, перекнопиться                           |
| 500 Internal Server Error            | Внутренняя ошибка, см. requestId в логах             | Найти requestId в логах, проверить stack trace                               |
| Ворчер не забирает задачи             | `CRON_SECRET` не совпадает или ворчер не запущен     | Проверить `/health` (поле `worker`) и `/api/worker/health` (с cron-токеном), сверить `CRON_SECRET`                |
| 2ГИС timeout                          | Сеть или API 2ГИС недоступен                         | Проверить `TWO_GIS_API_KEY`, circuit breaker переключит на OSRM              |
| База данных заблокирована             | SQLite single-writer, конкурентная запись            | Проверить `p-limit(1)` на write, мигрировать на Turso                       |
| Cookie не устанавливается             | Secure flag без HTTPS или `__Host-` префикс          | Использовать HTTPS, проверить cookie name                                    |
| BigInt serialization                  | `JSON.stringify` не умеет BigInt                     | Маппить `Number(timestamp)` в route handlers                                |
| Edge Runtime warning                  | `instrumentation.ts` импортирует Node-only модули    | Guard `process.env.NEXT_RUNTIME !== 'nodejs'` + `serverExternalPackages`    |
| Circuit breaker разомкнут             | 5+ отказов 2ГИС подряд                               | Подождать 30 сек (auto half-open), проверить ключ 2ГИС                       |
| Dead TrafficJob                       | 3 неудачные попытки                                  | `POST /api/admin/requeue` с `jobId`                                          |
| MovingTime control sum violated       | Несовпадение `MovingTime+IdleTime+GapTime ≠ Duration`| Проверить `MOVING_TIME_*` env vars, особенно `GAP_SEC`; проверить timestamps |
| HMM map matching всегда fallback      | `segments` пустые или `nextSegmentIds` не отдаётся   | Проверить, что провайдер (2ГИС/OSRM) возвращает `segments[]` с топологией    |
| routeHash = null для завершённой сессии | < 2 точек или `hasActiveTrip = false`              | Проверить GPS-данные; для коротких/нулевых сессий routeHash не присваивается |
| EcoScore = null                       | `hasActiveTrip=false` или Distance < 5 км            | Нормально для коротких/нулевых записей; см. методология 7.3 edge cases      |
| SessionReliability = null             | < 2 точек                                            | Нормально; см. методология 11.6                                              |
| Bootstrap Theil-Sen недетерминирован  | Seed не зависит от входных данных                    | Проверить, что FNV-1a получает строку дат сессий, а не системные часы      |

## 20. Приложения

## Приложение А. Полный список API endpoint'ов

> **Поездки:** `GET /api/trips` (список поездок, scope), `GET /api/trips/batch?ids=` (полные статы ≤50, TTL 30 c), `GET /api/trips/[id]` (детальная + фрагменты + план), `POST /api/admin/backfill-trips` (backfill истории, admin:heavy 1/час, аудит trip.backfill; параметр `planDays` — за сколько дней ставить план-джобы, дефолт 30). `GET /api/stats` — новые поля `totalTrips`/`todayTrips`.


| **Endpoint**                              | **Метод**        | **Авторизация**     | **Назначение**                                          |
|-------------------------------------------|------------------|---------------------|---------------------------------------------------------|
| /health                                   | GET              | —                   | Health-check                                            |
| /api/auth/login                           | POST             | —                   | Вход                                                    |
| /api/auth/logout                          | POST             | Cookie              | Выход                                                   |
| /api/auth/me                              | GET              | Cookie              | Проверка сессии                                         |
| /api/auth/register                        | POST             | —                   | Регистрация (multi-user)                                |
| /api/ingest                               | POST             | Bearer INGEST_TOKEN | Приём GPS-точек                                         |
| /api/ingest/sensorlogger                  | POST             | Bearer INGEST_TOKEN | Формат Sensor Logger                                    |
| /api/sessions                             | GET              | Cookie/API_KEY      | Список сессий (+ `minPoints` — фильтр микро-фрагментов, v2.36.0) |
| /api/sessions/[id]                        | GET              | Cookie/API_KEY      | Детали сессии (включая routeHash, topologyHash, activeDuration) |
| /api/sessions/[id]                        | DELETE           | Cookie/API_KEY      | Soft-delete                                             |
| /api/sessions/[id]/notes                  | PATCH            | Cookie/API_KEY      | Заметки и теги                                          |
| /api/sessions/[id]/stats                  | GET              | Cookie/API_KEY      | Статистика (62 метрики + routeHash)                  |
| /api/sessions/[id]/share                  | POST             | Cookie/API_KEY      | Публичная ссылка                                        |
| /api/sessions/[id]/share                  | GET              | token (query)       | Публичный доступ                                        |
| /api/sessions/[id]/export                 | POST             | Cookie/API_KEY      | Экспорт GPX/KML/JSON                                    |
| /api/sessions/[id]/route-comparison       | GET              | Cookie/API_KEY      | Сравнительные метрики (RouteAvg/Best/Worst/StdDev, RouteTrafficPattern, RouteDayOfWeekPattern) по routeHash |
| /api/sessions/batch                       | POST             | Cookie/API_KEY      | Пакетный GET                                            |
| /api/sessions/batch-stats                 | POST             | Cookie/API_KEY      | Пакетная статистика                                     |
| /api/sessions/bulk-delete                 | POST             | Cookie/API_KEY      | Массовое удаление                                       |
| /api/sessions/search                      | GET              | Cookie/API_KEY      | Поиск                                                   |
| /api/sessions/export                      | GET              | Cookie/API_KEY      | CSV-экспорт списка сессий + план-факт          |
| /api/plan                                 | POST             | Cookie/API_KEY      | Построение маршрута                                    |
| /api/plan/[sessionId]                     | GET              | Cookie/API_KEY      | План/сегменты сессии (с результатом HMM map matching)   |
| /api/routes                               | GET/POST         | Cookie/API_KEY      | CRUD маршрутов                                          |
| /api/routes/[id]                          | GET/PATCH/DELETE | Cookie/API_KEY      | CRUD одного маршрута                                    |
| /api/routes/grouped                       | GET              | Cookie/API_KEY      | routeHash-группы концептуально одинаковых поездок (§10.0) с агрегатами |
| /api/routes/heavy-segments                | GET              | Cookie/API_KEY      | Агрегация худших P75-хотспотов всех групп для дашборда |
| /api/routes/[id]/trend                    | GET              | Cookie/API_KEY      | Theil-Sen-тренд activeDuration по сессиям routeHash + CI 95% |
| /api/routes/[id]/hotspots                 | GET              | Cookie/API_KEY      | HotspotSegments (P75 < 0.5) по сессиям routeHash        |
| /api/routes/[id]/gpx                      | GET              | Cookie/API_KEY      | GPX 1.1-трек канонического маршрута группы routeHash |
| /api/routes/grouped/export                | GET              | Cookie/API_KEY      | CSV-экспорт агрегатов всех routeHash-групп        |
| /api/exports/[jobId]                      | GET              | Cookie/API_KEY      | Статус экспорта                                         |
| /api/exports/[jobId]/download             | GET              | token               | Скачивание файла                                        |
| /api/admin/backup                         | POST             | Bearer ADMIN_TOKEN  | Резервная копия                                         |
| /api/admin/backup/github                  | POST             | Bearer ADMIN_TOKEN  | Бэкап в GitHub                                          |
| /api/admin/restore                        | POST             | Bearer ADMIN_TOKEN  | Восстановление                                         |
| /api/admin/requeue                        | POST             | Bearer ADMIN_TOKEN  | Повтор dead-задачи                                      |
| /api/admin/settings                       | POST             | Bearer ADMIN_TOKEN  | Настройки                                               |
| /api/admin/jobs                           | GET              | Bearer ADMIN_TOKEN  | Список TrafficJob                                       |
| /api/audit                                | GET              | Bearer ADMIN_TOKEN  | Журнал аудита                                           |
| /api/worker/poll                          | POST             | Bearer CRON_SECRET  | Захват задач ворчером                                   |
| /api/worker/complete                      | POST             | Bearer CRON_SECRET  | Результат задачи                                        |
| /api/worker/health                        | GET              | Bearer CRON_SECRET  | Health ворчера                                         |
| /api/metrics                              | GET              | —                   | Prometheus метрики                                      |
| /api/import/csv                           | POST             | Cookie              | Импорт CSV                                              |
| /api/import/zip                           | POST             | Cookie              | Импорт ZIP (Sensor Logger)                             |
| /api/stats                                | GET              | Cookie/API_KEY      | Общая статистика                                        |
| /api/stats/aggregate                      | GET              | Cookie/API_KEY      | Агрегированные метрики                                  |
| /api/stats/speed-distribution             | GET              | Cookie/API_KEY      | Распределение скоростей (по активной части)             |
| /api/stats/tags                           | GET              | Cookie/API_KEY      | Теги (облако)                                          |
| /api/stats/devices                         | GET              | Cookie/API_KEY      | Статистика по устройствам                               |
| /api/geocode/reverse                      | GET              | Cookie              | Обратное геокодирование                                 |
| /api/keepalive                            | GET              | —                   | Keep-alive (для free-tier)                              |
| /api/test-2gis                            | GET              | Cookie              | Тест 2ГИС API                                          |
| /api/cron/finalize-sessions               | POST             | Bearer CRON_SECRET  | Финализация сессий                                      |

> Endpoints `/api/sessions/[id]/route-comparison`, `/api/routes/[id]/trend`, `/api/routes/[id]/hotspots`, `/api/routes/grouped` — реализованы (см. `src/lib/route-comparison.ts`): группировка по `Session.routeHash` (§10.0), агрегаты по `activeDuration` с фильтром `SessionReliability ≥ 0.6` (§10.1), Theil-Sen + bootstrap (§10.5), P75-хотспоты (§10.6). Для `[id]` trend/hotspots принимают routeHash (16-hex) либо UUID админского Route (fallback по FK).
>
> `GET /api/routes/[id]/gpx` ([id] = routeHash) — GPX 1.1-экспорт канонического полилийна группы: сегменты последнего completed TrafficJob, fallback — активная часть первой сессии (прорежено до ~40 точек). Ответ: `application/gpx+xml`, `Content-Disposition: attachment; filename="route-<routeHash>.gpx"`; 404 при отсутствии группы или полилийна. Тот же канонический полилийн используется UI для мини-карты группы; хотспоты-эндпоинт дополнительно возвращает геометрию сегментов (`a`/`b`) для severity-подсветки (§10.6).
>
> `GET /api/routes/grouped/export?format=csv` — CSV-экспорт агрегатов всех routeHash-групп (12 колонок: routeHash, topologyHash, sessionCount, avg/best/worst/stdDev ActiveDurationSec, avgDistanceM, firstSeen, lastSeen, deviceIds, sessionIds). Ответ: `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="route-groups-<timestamp>.csv"`. 400 при `format != csv`.
>
> `GET /api/sessions/export?format=csv` — CSV-экспорт всех живых (не soft-deleted) сессий: 13 колонок (id, status, deviceName, deviceId, startTime, endTime, pointCount, payloadBytes, routeHash, topologyHash, trafficProvider, planDistanceM, planDurationSec); план-факт — из последнего completed TrafficJob сессии. (2) `GET /api/sessions/[id]/stats` дополнительно возвращает `speedProfile` — даунсемпл GPS-точек до 240 сэмплов `{t: сек от старта, v: км/ч|null, st: 0 idle/1 moving/2 gap}` для спидограммы (скорость-время) в UI десктопа и мобильной версии; st вычисляется по порогам §4.6 (гистерезис 2 км/ч для idle, gap > 30 сек).
>
> Конвенция хранения дата-времени — Session/ExportJob/BackupJob/RouteCache хранят TEXT ISO-8601 UTC (libsql-сериализация Date); GpsPoint.timestamp — INTEGER ms. Все SQL-фильтры по времени приводятся к ISO (db.ts `toTs`); прод-БД нормализована (integer-строки конвертированы, ). Нарушение конвекции = молчаливое матчинг-всё/ничего в SQLite (text > integer).
>
> `speedProfile`-сэмплы расширены полями `alt` (м над уровнем моря, сглаживание скользящим окном ±2 исходных точки — GPS-высота шумит), `lat`/`lng` (5 десятичных знаков) — для высотного профиля и связки карта↔график; дополнительно ответ содержит флаг `hasAltitude` (false → профиль высоты в UI не рендерится). (2) `GET /api/stats` → `perDay`-бакеты дополнены полем `durationSec` (сумма endTime−startTime сессий дня, для спарклайна KPI «Длительность» в мобильной аналитике). (3) UI: связка карта↔профили в desktop session detail — hover/клик по спидограмме/высотному профилю ставит пульсирующий акцентный маркер на карте (клик = закрепление + панорамирование), клик по треку на карте двигает кросхейр графиков; высотный профиль (общий компонент `altitude-profile-chart`) в desktop session-stats-card и мобильных Speed/Altitude-табах; спарклайны 7 дней в мобильных KPI-тайлах.

> **Мобильная связка карта↔график** (паритет с десктопом): тап по спидограмме/высотному профилю в мобильном session detail закрепляет точку → пульсирующий акцент-маркер на карте (панорамирование), тап по треку на карте → кросхейр на графиках; чип закреплённой точки под картой с кнопкой открепления. (2) **Полноэкранный экран «Карта + профили»** (мобильный): кнопка «Во весь экран» на карте session detail открывает overlay с картой на весь экран и спидограммой + высотным профилем снизу, связанными между собой. (3) **Вкладка «Сегменты»** (мобильная) — реальные данные вместо заглушки: сводка движение/стоянки/разрывы (по `speedProfile.st`), пропорциональный таймлайн-бар с тапом по сегменту → маркер на карте, список стоянок ≥ 60с и разрывов записи с временем и переходом к точке на карте. (4) **Стайлинг-раунд 6 (контраст, по VLM-аудиту тёмной темы 7/10)**: цвета SVG-графиков вынесены в CSS-переменные `--chart-grid`, `--chart-grid-strong`, `--chart-speed-line/fill`, `--chart-alt-line-from/to`, `--chart-crosshair`, `--chart-ref-line` с тёмными вариантами (было: захардкоженные oklch — сетка/подписи почти невидимы в dark); Y-подписи осей теперь рендерятся и в compact-режиме (было: только desktop); класс `.chart-axis-label` с повышенным контрастом в тёмной теме; `--muted-foreground` dark 0.65→0.68 (WCAG-контраст мелкого текста); крупные легенд-чипы h-2 w-4 (было h-1.5 w-3); усиленные семантические фоны мобильных MetricTile (success/warning/error) + dark-варианты цветов текста статусов.
>
> **`GET /api/routes/heavy-segments`** — новый endpoint для дашборд-виджета «Тяжёлые участки»: агрегирует худшие P75-хотспоты (§10.6) по ВСЕМ routeHash-группам в один ответ (≤ 8 групп, топ-3 хотспота на группу по возрастанию P75): `{groups: [{routeHash, sessionCount, totalSegments, hotspotCount, avgDistanceM, lastSeen, polylineSample (≤ 60 тчк), worstHotspots: [{segmentId, p75, a, b}]}], groupCount, groupsSkipped, totalHotspotSegments, worstP75}`. (2) **`POST /api/sessions/batch-stats`** — элемент `sessions[]` дополнен полем `track`: прореженный полилайн ≤ 40 точек `{lat, lon}` (равномерная выборка, первая/последняя точки всегда включены) для мини-карты маршрута в мобильном списке поездок. (3) **Мини-карты в мобильном списке поездок**: каждая карточка SessionCard справа рендерит SVG-мини-карту маршрута (общий компонент MiniMap, 96×72, зелёный старт / красный финиш); адрес ограничен двумя строками (line-clamp-2). (4) **Дашборд-виджет «Тяжёлые участки»** (desktop, вкладка Обзор): сетка мини-карт групп с severity-подсветкой топ-3 худших сегментов (красный < 0.25 / оранжевый < 0.4 / жёлтый ≥ 0.4), бейджи «P75 X.XX», легенда severity, ссылка «Все маршруты»; скрывается при отсутствии хотспотов. (5) **Стайлинг-раунд 7 (контраст референс-линии ср. скорости, VLM r8: «barely distinguishable»)**: `--chart-ref-line` — тёплый янтарный с повышенной непрозрачностью (light `oklch(0.5 0.12 70 / 0.9)`, dark `oklch(0.88 0.09 90 / 0.95)`; было: серый 0.55/0.5); сетка dark 0.13→0.26, осевая 0.3→0.38. (6) **Фикс CSS-комментария в globals.css**: последовательность «звёздочка-слэш» внутри текста комментария преждевременно закрывала комментарий и ломала парсинг CSS в dev-режиме (Turbopack) — 500 на всех страницах при локальном `next dev` (prod-сборка толерантна). (7) **Защита от обрезания подписи вершины** в высотном профиле: если пик прижат к верхней границе, подпись «XXXм» уходит под маркер вместо выхода за пределы SVG.
>
> **Сравнение поездок — цветные треки**: `MapTrack` расширен prop `tracks: ColoredTrack[]` (`{points, color, label}`) — каждая из до 4 выбранных поездок рисуется своей полилинией (emerald/teal/amber/rose) с белой окантовкой-касингом (weight 7, opacity 0.55) и glow (weight 10); чётные треки solid, нечётные dashed (`dashArray "10 7"`) — различимость при цветовой слепоте; маркеры старт/финиш окрашены в цвет сессии, постоянные подписи убраны (перекрывались) — имя устройства в Tooltip при наведении; легенда под картой с пунктирными чипами нечётных треков. (2) **Сравнительная таблица Δ** (при ≥ 2 выбранных): строки Дистанция/Длительность/Ср. скорость/Макс. скорость/Точек GPS; Δ в % к первой выбранной поездке (база) под значением; лучшее значение в строке (для Длительности — минимум) выделено emerald + иконка короны, худшее — rose; zebra-полосы, sticky-колонка метрик; Макс. скорость считается по `gpsPoints[].speed` (м/с → км/ч × 3.6), Ср. скорость — канонический `avgSpeed()` (км/ч). (3) **Deep-link «Тяжёлые участки» → «Маршруты»**: клик по мини-карте группы в виджете (desktop и mobile) переключает на вкладку/экран «Маршруты» И авто-раскрывает конкретную группу (`expandHash` prop через `RouteGroups`/`RoutesScreen` → GroupCard useEffect + `scrollIntoView`); кнопка «Все маршруты»/«Все» раскрывает без конкретной группы. (4) **Мобильный блок «Тяжёлые участки»** (паритет с desktop-виджетом): горизонтальная snap-лента мини-карт (≤ 6 групп, карточки 148px) с severity-подсветкой и бейджами «P75 X.XX» в `/m`-аналитике (aggregate-режим), тап → deep-link на экран «Маршруты»; скрывается без данных. (5) **Стайлинг-раунд 8 (по VLM-аудиту r9: compare 6-7/10 → 8-8.5/10)**: значения таблицы сравнения font-semibold 13px, вертикальный паддинг строк py-2→py-2.5; Δ-цвета в dark приглушены до пастельных 300/85 (было 400 — «vibration» на OLED); `severityColor()` красный затемнён oklch L 0.55→0.48 (белый текст бейджа «P75 X.XX» проходит WCAG AA), жёлтый облегчен 0.75→0.78.

> **PWA (устанавливаемое приложение):** `public/manifest.webmanifest` (standalone, start_url `/m`, иконки 192/512 + maskable, shortcuts «Аналитика»/«Поездки»), service worker `public/sw.js` (cache-first для `/_next/static` и `/icons`, network-first для навигации, офлайн-фолбэк на кэш; тайлы карт и API — всегда сеть; имя кэша привязано к версии пакета), регистрация только в production (`PwaRegister` в root layout). Обновление управляемое: `sw.js` не вызывает `skipWaiting()` на install — новый SW ждёт; `PwaRegister` детектит ожидание (`reg.waiting` + `updatefound` → `statechange`) и экспортирует хук `useSwUpdate()`; `SwUpdateToast` (root layout) показывает баннер «Доступна новая версия» с кнопкой «Обновить» → `postMessage({type:"SKIP_WAITING"})` → `controllerchange` → авторелоад (страховочный таймаут 5 с, защита от циклических reload); проверка обновлений — раз в час + на `visibilitychange`. Офлайн-заглушка `public/offline.html` — SW-fallback для навигации без сети: читает localStorage-снимок `telem:offline-summary` (KPI последнего сеанса), модуль `src/lib/offline-summary.ts` обновляет снимок после успешных ответов статов; `/offline.html` включён в SW PRECACHE.

## Приложение Б. Глоссарий

| **Термин**                       | **Определение**                                                        |
|----------------------------------|------------------------------------------------------------------------|
| Cookie (HMAC)                    | HTTP-cookie с подписью HMAC-SHA256 для аутентификации веб-клиента                     |
| Bearer-токен                     | Токен в заголовке `Authorization` для программных клиентов                            |
| Soft-delete                      | Мягкое удаление: пометка `deletedAt`, исключение из списков, возможность восстановления |
| Grace period                     | Период после soft-delete до физического удаления (30 дней)                            |
| Retention                        | Политика хранения данных (10 лет)                                                     |
| Idempotency                      | Свойство повторного запроса возвращать тот же результат (через `clientId`)              |
| Circuit breaker                  | Защитный механизм, размыкающий цепь при отказах провайдера                            |
| Snap-to-grid                     | Округление координат до сетки (~55 м для кэша маршрутизации, ~50 м для `routeHash`)   |
| TopologyHash                     | Хэш последовательности ключевых точек маршрута (повороты с |Δbearing|>60°); компонент `routeHash` |
| routeHash                        | Детерминированный 16-символьный хэш, группирующий концептуально одинаковые маршруты для сравнительных метрик (Session.routeHash; FK routeId → админская Route — назначается вручную) |
| TrafficJob                       | Задача обработки маршрута с пробками в ворчере                                        |
| BackupJob                        | Задача резервного копирования                                                         |
| ExportJob                        | Задача экспорта сессии в файл                                                         |
| AuditLog                         | Журнал аудита деструктивных операций                                                  |
| RPO                              | Recovery Point Objective — целевой срок потери данных (1 час)                         |
| RTO                              | Recovery Time Objective — целевой срок восстановления (30 минут)                      |
| Sliding window                   | Алгоритм rate limit: подсчёт запросов в скользящем окне                               |
| STRIDE                           | Модель угроз: Spoofing, Tampering, Repudiation, Info Disclosure, DoS, EoP             |
| Гаверсинус                       | Формула расчёта расстояния между двумя точками на сфере по координатам               |
| Перцентиль P90                   | Значение, ниже которого находится 90% наблюдений                                       |
| Перцентиль P75                   | Значение, ниже которого находится 75% наблюдений; используется в HotspotSegments     |
| Стандартное отклонение (StdDev)  | Мера разброса значений вокруг среднего                                                |
| Медиана (P50)                    | Среднее значение в отсортированном массиве                                            |
| МНК (метод наименьших квадратов) | Метод линейной регрессии, минимизирующий сумму квадратов отклонений; чувствителен к выбросам |
| Theil-Sen regression             | Непараметрическая робастная регрессия; устойчива до 29% выбросов                       |
| Welford algorithm                | Однопроходный алгоритм вычисления дисперсии с численной устойчивостью                  |
| HMM (Hidden Markov Model)        | Стохастическая модель со скрытыми состояниями; для map matching                       |
| Viterbi algorithm                | Динамическое программирование для декодирования наиболее вероятной последовательности состояний HMM |
| Emission probability             | Вероятность наблюдения при данном скрытом состоянии (для HMM)                          |
| Transition probability           | Вероятность перехода между скрытыми состояниями (для HMM)                              |
| CAP (Continuous Acceleration Profiling) | Методика скоринга водителя через энергию ускорения, нормированную на расстояние |
| Jerk                             | Производная ускорения по времени, м/с³; мера комфорта пассажира                        |
| ActiveTrip                       | Интервал записи от первого до последнего moving-интервала; отсекает «хвосты»         |
| ActiveDuration                   | Длительность активной поездки; используется в аналитических метриках вместо Duration   |
| PreTripIdle / PostTripIdle       | Стояния в начале и конце записи (хвосты), не входящие в активную поездку                |
| ActiveIdleTime                   | Стояния внутри активной поездки (светофоры, пробки); `IdleTime − preTripIdle − postTripIdle` |
| State machine (MovingTime)       | Конечный автомат с состояниями `idle/moving/gap`, гистерезисом и debounce              |
| Гистерезис                       | Двухпороговый механизм, предотвращающий «мигание» состояния на границе порога          |
| Cross-check (MovingTime)         | Сравнение GPS-скорости с displacement-скоростью для отсева дрейфа                      |
| Debounce                         | Минимальная длительность состояния перед переходом; отсекает краткие всплески          |
| Gap (разрыв записи)              | Интервал между соседними точками более 30 сек; потеря данных, не стоянка               |
| Базовая линия (EcoScore)         | Калибруемый параметр CAP: медианное значение энергии ускорений по корпусу калибровки |
| Корпус калибровки EcoScore        | Все живые сессии с ≥60 точками (фильтра по SessionReliability НЕТ), по медиане скоростей разгона/торможения/рывков которых калибруются базовые линии EcoScore; <5 сессий → дефолты, <30 → маржа ×1.2 |
| Seed (PRNG)                      | Начальное состояние генератора псевдослучайных чисел; при фиксированном seed выборка воспроизводима |
| GPS-дрейф                        | Медленное «ползание» координат при нулевой скорости; отсекается cross-check по displacement |
| Time-of-day бакет                | 3-часовой диапазон времени для кэширования пробок                                      |
| Downsample                       | Уменьшение количества точек для визуализации                                           |
| SLO/SLI                          | Service Level Objective/Indicator — целевые уровни сервиса                              |

## 21. Приёмка и критерии готовности

Чек-лист для администратора перед запуском в продакшен:

- Все env vars настроены (см. раздел 4, включая `MOVING_TIME_*`, `ECO_SCORE_*`, `HMM_*`, `ROUTE_TREND_*`, `HOTSPOT_SEGMENTS_*`, `ROUTE_ID_SNAP_GRID_M`).

- Все секреты ≥32 символа, не дефолтные.

- `DATABASE_URL` указывает на Turso (не локальный SQLite).

- `TWO_GIS_API_KEY` получен и установлен.

- Ворчер запущен (проверить `/health` — поле `worker: ok`).

- Бэкапы настроены (ежедневный + GitHub).

- Prometheus scrape настроен.

- AlertManager правила импортированы (включая `hmm_mapmatching_fallback_rate`, `moving_time_control_sum_violations`, `eco_score_low_reliability_spike`).

- Health-check endpoint отвечает 200 с `"version": "2.11.0"`.

- Тестовый ingest прошёл успешно.

- Тестовый login + cookie работает.

- Тестовый экспорт GPX/KML/JSON работает.

- Soft-delete + grace period проверены.

- `AuditLog` записывает действия.

- Circuit breaker корректно переключает провайдеров.

- 0 предупреждений Edge Runtime в логах.

- Lint проходит без ошибок.

**Критерии готовности (специфичные):**

- **62 метрики + routeHash**: на тестовой сессии с `pointCount ≥ 2` API `GET /api/sessions/[id]/stats` возвращает все метрики из 8 групп методологии (Базовые 13, Скоростной анализ 6, План-фактный анализ 8, Поведенческие 10, Географические 6, Трафик-метрики 5, Сравнительные 8 + routeHash, Качество данных 6). Каталог — `приложение А` методологии.

- **Контрольная сумма MovingTime**: для всех завершённых сессий инвариант `MovingTime + IdleTime + GapTime = Duration` выполнен с точностью до мс; счётчик `moving_time_control_sum_violations` = 0 за последние 24 часа.

- **CAP EcoScore range**: для всех сессий, где `EcoScore` не null — значение в диапазоне `[0..100]`. Нет `NaN`/`Infinity` в ответе.

- **routeHash presence**: для всех завершённых сессий с `pointCount ≥ 2` поле `Session.routeHash` не null; `topologyHash` также не null. Сравнение двух одинаковых поездок даёт одинаковый `routeHash`.

- **HMM map matching**: `hmm_mapmatching_runs_total > 0` для сессий с `segments.length > 0`; `hmm_mapmatching_fallback_total / hmm_mapmatching_runs_total < 0.20` за час.

- **SessionReliability ≥ 0.5**: для фильтра «доверенных» сессий в сравнительных метриках — не менее 80% завершённых сессий имеют `SessionReliability ≥ 0.5`.

- **Theil-Sen идемпотентность**: повторный расчёт `RouteTrend` на тех же входных данных даёт идентичный наклон и CI 95%.

- **P75-based HotspotSegments**: на тестовом маршруте с историческими сессиями `HotspotSegments` определяется через `P75 < 0.5`, не через среднее.

— Конец документа —
