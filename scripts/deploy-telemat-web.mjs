#!/usr/bin/env node
// Stage both Workers, validate bindings, then switch traffic with compensating rollback.
// Подкоманды:
//   node scripts/deploy-telemat-web.mjs parity     — только проверки сайта (CF-токен не нужен)
//   node scripts/deploy-telemat-web.mjs preflight  — parity + CF-снапшоты (нужен токен)
//   node scripts/deploy-telemat-web.mjs deploy     — полный прогон
//   node scripts/deploy-telemat-web.mjs verify     — функциональная матрица
//   node scripts/deploy-telemat-web.mjs rollback <version_id> — вернуть деплой версии
//
// Env-контракт (значения НИКОГДА не логируются — только имена/коды ответов):
//   CLOUDFLARE_API_TOKEN  — токен шаблона «Edit Cloudflare Workers»
//   CLOUDFLARE_ACCOUNT_ID — default b8e4eee2f19ba22f8d9ccce80691e719
//   SITE                  — default https://poedzok.fun
//   GATEWAY               — default https://d1-gateway.markov-saratov.workers.dev
//   WORKER                — default telemat-web
//   Значения для parity/repair: LOGIN_PASSWORD, SESSION_SECRET, API_KEY,
//   INGEST_TOKEN, CRON_SECRET, ADMIN_TOKEN, BACKUP_ENCRYPTION_KEY
//   (репо-секрет BACKUP_ENCRYPTION_KEY == воркер-секрет GITHUB_BACKUP_ENCRYPTION_KEY).
//
// Выход: 0 = успех; 1 = блокер; 2 = завершено с WARN.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const API = "https://api.cloudflare.com/client/v4";
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || "b8e4eee2f19ba22f8d9ccce80691e719";
const SITE = (process.env.SITE || "https://poedzok.fun").replace(/\/$/, "");
const GATEWAY = (process.env.GATEWAY || "https://d1-gateway.markov-saratov.workers.dev").replace(/\/$/, "");
const WORKER = process.env.WORKER || "telemat-web";
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || "";

function log(msg) { console.log(msg); }
function warn(msg) { console.warn("⚠ " + msg); }
function fail(msg) { console.error("✗ " + msg); process.exit(1); }

function have(name) { const v = process.env[name]; return typeof v === "string" && v.length > 0; }

async function cf(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      ...(init.headers || {})
    }
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { _raw: text.slice(0, 300) }; }
  return { status: res.status, ok: res.ok, json };
}

async function site(path, init = {}) {
  const res = await fetch(`${SITE}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const text = await res.text().catch(() => "");
  return { status: res.status, ok: res.ok, text: text.slice(0, 400) };
}

// ---------- 1. PARITY: секреты репо ↔ живой прод ----------
// Метод: авторизация во всех роутах ПЕРВАЯ (auth-first); валидный секрет →
// код семантики запроса (400/200/503…), невалидный → строго 401.

async function parity() {
  log("── PARITY: секреты репо ↔ прод " + SITE);
  let blockers = 0;

  if (have("LOGIN_PASSWORD")) {
    const r = await site("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.LOGIN_PASSWORD })
    });
    if (r.status === 200) log("  LOGIN_PASSWORD: 200 ✓ (паритет подтверждён)");
    else { warn(`  LOGIN_PASSWORD: HTTP ${r.status} — ПАРИТЕТ НАРУШЕН`); blockers++; }
  } else { warn("  LOGIN_PASSWORD: значение не передано — проверка пропущена"); }

  if (have("INGEST_TOKEN")) {
    const r = await site("/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.INGEST_TOKEN}` },
      body: "{}"
    });
    if (r.status !== 401) log(`  INGEST_TOKEN: HTTP ${r.status} ✓ (токен признан; 400 = валиден, пустое тело)`);
    else { warn("  INGEST_TOKEN: 401 — ПАРИТЕТ НАРУШЕН (SensorLogger сломается!)"); blockers++; }
  } else { warn("  INGEST_TOKEN: значение не передано — проверка пропущена"); }

  if (have("CRON_SECRET")) {
    const r = await site("/api/worker/tick", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    if (r.status !== 401) log(`  CRON_SECRET: HTTP ${r.status} ✓ (200/503 = признан)`);
    else { warn("  CRON_SECRET: 401 — ПАРИТЕТ НАРУШЕН (крон-канал шлюза сломается!)"); blockers++; }
  } else { warn("  CRON_SECRET: значение не передано — проверка пропущена"); }

  if (have("ADMIN_TOKEN")) {
    const r = await site("/api/admin/settings", { headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN}` } });
    if (r.status !== 401) log(`  ADMIN_TOKEN: HTTP ${r.status} ✓`);
    else { warn("  ADMIN_TOKEN: 401 — паритет нарушен (ops-канал сломается)"); blockers++; }
  } else { warn("  ADMIN_TOKEN: значение не передано — проверка пропущено"); }

  log(`  Итог parity: ${blockers === 0 ? "все доступные проверки пройдены" : blockers + " БЛОКЕР(ОВ)"}`);
  return blockers === 0;
}

// ---------- 2. CF-снапшоты ----------

async function cfSnapshot() {
  log("── CF: снапшоты (точка отката)");
  if (!TOKEN) fail("CLOUDFLARE_API_TOKEN не задан (репо-секрет CLOUDFLARE_API_TOKEN)");

  const v = await cf("/user/tokens/verify");
  if (!v.json?.success) fail(`CF-токен не прошёл verify: HTTP ${v.status}`);
  log(`  Токен: active ✓ (id ${v.json.result.id})`);

  const d = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/deployments`);
  if (!d.json?.success) fail(`deployments недоступны: HTTP ${d.status} ${JSON.stringify(d.json.errors || [])}`);
  const deps = d.json.result?.deployments || [];
  const active = deps.find(x => (x.versions || []).some(vr => vr.percentage === 100));
  log(`  Деплоев: ${deps.length}; активный: ${active ? active.id : "НЕ НАЙДЕН"}`);
  let rollbackId = null;
  if (active) {
    const ver = (active.versions || []).find(vr => vr.percentage === 100);
    rollbackId = ver?.version_id || null;
    log(`  ТОЧКА ОТКАТА: version_id=${rollbackId} (создан ${active.created_on})`);
  }

  const vs = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/versions`);
  if (vs.json?.success) {
    const list = vs.json.result?.items ?? vs.json.result ?? [];
    log(`  Версий всего: ${list.length}; последняя (источник наследования keep_secrets): ${list[0]?.id ?? "?"}`);
  }

  const s = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/settings`);
  if (s.json?.success) {
    const bs = s.json.result?.bindings || [];
    log(`  Биндинги ЧЕРНОВИКА (последняя версия): ${bs.length} шт — ${bs.map(b => b.name).join(", ") || "ПУСТО"}`);
  }
  return rollbackId;
}

// ---------- 3. BUILD ----------

function build() {
  log("── BUILD: opennextjs-cloudflare");
  const r = spawnSync("bunx", ["opennextjs-cloudflare", "build"], {
    env: { ...process.env, DATABASE_URL: "file:./db/local.db", NODE_ENV: "production" },
    stdio: "inherit", timeout: 15 * 60_000
  });
  if (r.status !== 0) fail("opennextjs-cloudflare build провалился");
  if (!existsSync(".open-next/worker.js")) fail(".open-next/worker.js не создан");
  log("  Сборка ✓ (.open-next/worker.js + assets)");
}


const GW = "d1-gateway";
const release = JSON.parse(readFileSync("package.json","utf8")).version;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function requireOk(ok, message) { if (!ok) throw new Error(message); }
async function api(name, suffix, init = {}) {
  const r = await cf('/accounts/'+ACCOUNT+'/workers/scripts/'+name+'/'+suffix,
    { ...init, signal: AbortSignal.timeout(30000) });
  requireOk(r.json?.success, name+' '+suffix+' HTTP '+r.status);
  return r.json.result;
}
async function live(name) {
  const latest = (await api(name,'deployments')).deployments[0];
  const id = latest?.versions?.find(v=>v.percentage===100)?.version_id;
  requireOk(id, name+' has no single active version');
  return id;
}
async function bindings(name,id) {
  const list = (await api(name,'versions/'+id)).resources?.bindings;
  requireOk(Array.isArray(list),name+' missing bindings metadata');
  return list;
}
async function stage(name,config,old) {
  const original = await bindings(name,old);
  const tag = 'pair-'+randomBytes(8).toString('hex');
  const r = spawnSync("bunx",["wrangler","versions","upload","--config",config,"--tag",tag],
    {stdio:"inherit",timeout:420000,env:{...process.env,WRANGLER_SEND_METRICS:"false"}});
  requireOk(r.status===0,name+' staging failed');
  const versions = await api(name,'versions');
  const items = versions.items ?? versions;
  const id = items.find(v=>v.annotations?.['workers/tag']===tag)?.id;
  requireOk(id && id!==old,name+' missing staged version');
  const staged = await bindings(name,id);
  const has = (key,type) => staged.some(b=>b.name===key && b.type===type);
  for(const b of original) {
    if (b.name && ['secret_text','d1','kv_namespace','service','plain_text'].includes(b.type))
      requireOk(has(b.name,b.type),name+' missing binding '+b.name);
    if (b.type==='d1'||b.type==='kv_namespace'||b.type==='service') {
      const current=staged.find(v=>v.name===b.name);
      for(const field of ['id','namespace_id','service','environment'])
        if(b[field]) requireOk(current[field]===b[field],name+' changed resource '+b.name);
    }
  }
  const required = name===GW ? ['GATEWAY_SECRET','GHA_GATEWAY_SECRET'] :
    ['LOGIN_PASSWORD','SESSION_SECRET','API_KEY','INGEST_TOKEN','CRON_SECRET','ADMIN_TOKEN','D1_GATEWAY_SECRET','GITHUB_BACKUP_ENCRYPTION_KEY'];
  for(const key of required) requireOk(has(key,'secret_text'),name+' missing '+key);
  log(name+' staged '+id+' bindings OK');
  return id;
}
async function switchTo(name,id) {
  await api(name,'deployments',{method:'POST',body:JSON.stringify({versions:[{version_id:id,percentage:100}]})});
  log(name+' deployed '+id);
}
async function healthy(name) {
  const resp=await fetch((name===GW?GATEWAY:SITE)+'/health',{signal:AbortSignal.timeout(12000),cache:'no-store'});
  const data=await resp.json();
  return resp.ok && data.version===release && (name===GW ? data.ok && data.db==='bound' : data.db==='ok');
}
async function pairedRelease() {
  const names=[GW,WORKER];
  const old=await Promise.all(names.map(live));
  log('Rollback versions '+names.map((n,i)=>n+'='+old[i]).join(' '));
  const ids=[await stage(GW,'cloudflare-worker/wrangler.toml',old[0])];
  build();
  ids.push(await stage(WORKER,'wrangler.jsonc',old[1]));
  for(const [i,n] of names.entries()) requireOk(await live(n)===old[i],n+' changed concurrently');
  try {
    const switched=await Promise.allSettled(names.map((n,i)=>switchTo(n,ids[i])));
    requireOk(switched.every(r=>r.status==='fulfilled'),'Incomplete switch');
    for(let i=0;i<10;i++) {
      await pause(5000);
      if((await Promise.all(names.map(n=>healthy(n).catch(()=>false)))).every(Boolean)) {
        for(const [j,n] of names.entries()) requireOk(await live(n)===ids[j],n+' version mismatch');
        requireOk((await verify())===0,'Functional check failed');
        log('Both Workers healthy '+release);
        return;
      }
    }
    throw new Error('Version or database health check failed');
  } catch(e) {
    await pause(3000);
    const results=await Promise.allSettled(names.map(async(n,i)=>{
      const current=await live(n);
      if(current===ids[i]) await switchTo(n,old[i]);
      requireOk(await live(n)===old[i],n+' rollback not confirmed');
    }));
    log(results.every(r=>r.status==='fulfilled')?'Rollback verified':'Manual rollback check required');
    throw e;
  }
}
// ---------- 7. VERIFY ----------

async function verify() {
  log("── VERIFY: функциональная матрица против " + SITE);
  let warns = 0;

  const home = await site("/");
  log(`  GET / : ${home.status} ${home.status === 200 ? "✓" : "✗"}`);
  if (home.status !== 200) warns++;

  if (have("LOGIN_PASSWORD")) {
    const login = await site("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.LOGIN_PASSWORD })
    });
    log(`  POST /api/auth/login: ${login.status} ${login.status === 200 ? "✓" : "✗"}`);
    if (login.status !== 200) warns++;
  } else warn("  LOGIN_PASSWORD не передан — логин-проверка пропущена");

  const gh = await fetch(`${GATEWAY}/health`, { signal: AbortSignal.timeout(20_000) }).then(r => r.json()).catch(() => null);
  log(`  Шлюз /health: ${JSON.stringify(gh)}`);
  if (!gh?.ok) warns++;

  if (TOKEN) {
    const s = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/settings`);
    if (s.json?.success) {
      const bs = s.json.result?.bindings || [];
      const secretCount = bs.filter(b => b.type === "secret_text").length;
      log(`  Биндинги (последняя версия): всего ${bs.length}, секретов ${secretCount}`);
      if (secretCount < 8) { warn(`Секретов ${secretCount} < 8 — мина v24, см. repair-шаг`); warns++; }
    }
    const d = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/deployments`);
    if (d.json?.success) {
      const deps = d.json.result?.deployments || [];
      const active = deps.find(x => (x.versions || []).some(vr => vr.percentage === 100));
      log(`  Активный деплой: ${active ? active.id + " (" + active.created_on + ")" : "НЕ НАЙДЕН"}`);
    }
  } else warn("  CF-токен не передан — CF-проверки пропущены");

  log(`  Итог verify: ${warns === 0 ? "ЧИСТО" : warns + " WARN — см. выше"}`);
  return warns;
}

// ---------- MAIN ----------

const cmd = process.argv[2];
switch (cmd) {
  case "parity": {
    if (!(await parity())) fail("ПАРИТЕТ НАРУШЕН: значения секретов репо ≠ прод. Деплой НЕБЕЗОПАСЕН — нужны значения от владельца.");
    log("PARITY OK");
    break;
  }
  case "preflight": {
    if (!(await parity())) fail("ПАРИТЕТ НАРУШЕН — деплой заблокирован (см. выше)");
    await cfSnapshot();
    log("PREFLIGHT OK");
    break;
  }
  case "deploy": {
    // CLI deployments must pass the same checks as GitHub Actions.
    const checks = spawnSync("npm", ["run", "check"], { stdio: "inherit" });
    if (checks.status !== 0) fail("Проверки качества не пройдены — деплой остановлен");
    if (!TOKEN) fail("CLOUDFLARE_API_TOKEN не задан — задайте репо-секрет CLOUDFLARE_API_TOKEN (шаблон «Edit Cloudflare Workers») и перезапустите");
    if (!(await parity())) fail("ПАРИТЕТ НАРУШЕН — деплой заблокирован");
    await cfSnapshot();
    await pairedRelease();
    break;
  }
  case "verify": {
    const warns = await verify();
    process.exit(warns > 0 ? 2 : 0);
    break;
  }
  case "rollback": {
    const vid = process.argv[3];
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(vid ?? "")) fail("Некорректный version_id отката");
    if (!vid) fail("usage: rollback <version_id>");
    const r = await cf(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/deployments`, {
      method: "POST",
      body: JSON.stringify({ versions: [{ version_id: vid, percentage: 100 }] })
    });
    if (!r.json?.success) fail(`rollback провалился: HTTP ${r.status} ${JSON.stringify(r.json.errors || [])}`);
    log(`ROLLBACK ✓ — версия ${vid} на 100% (её собственные биндинги/секреты активны)`);
    break;
  }
  default:
    fail("usage: deploy-telemat-web.mjs <parity|preflight|deploy|verify|rollback> [version_id]");
}
