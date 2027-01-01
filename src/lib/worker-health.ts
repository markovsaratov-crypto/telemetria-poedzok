export function recentTick(tick: {at?: string; ok?: boolean} | null, now = Date.now()) {
  const age = now - Date.parse(tick?.at ?? "");
  return tick?.ok === true && age >= -60000 && age <= 12 * 60000;
}

let last: {at:number; ok:boolean} | undefined;
export async function gatewayTickOk() {
  const url = process.env.D1_GATEWAY_URL?.replace(/\/$/, "");
  const secret = process.env.D1_GATEWAY_SECRET;
  if (!url || !secret) return false;
  if (last && Date.now() - last.at < 60000) return last.ok;
  let ok = false;
  try {
    const response = await fetch(url + "/kvstore/get", {
      method: "POST", headers: {"content-type":"application/json","x-gateway-secret":secret},
      body: JSON.stringify({key:"cron:last:tick"}), signal: AbortSignal.timeout(2500),
    });
    if (response.ok) {
      const row = await response.json() as {value?:string};
      ok = recentTick(JSON.parse(row.value ?? "null"));
    }
  } catch { /* Missing evidence is degraded. */ }
  last = {at:Date.now(), ok};
  return ok;
}
