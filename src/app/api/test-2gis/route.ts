export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { json } from "@/lib/http-utils";
import { authorizeRequest } from "@/lib/auth";
import { routingV7Url, routingV7Body, routingV7Result, routingV7HasTraffic } from "@/lib/routing/2gis-v7";

// GET /api/test-2gis — диагностика провайдера 2ГИС.
// P0-3: только для администратора (Bearer ADMIN_TOKEN или owner/admin cookie);
// из ответа УБРАНЫ фрагменты ключа и apiUrl с ключом (была частичная утечка).
export async function GET(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") || crypto.randomUUID();
  const auth = await authorizeRequest(request, "admin");
  if (!auth.ok) return json({ error: auth.reason }, 401, { "X-Request-Id": requestId });

  const { getSettingSync } = await import("@/lib/settings");
  const key = getSettingSync("TWO_GIS_API_KEY");
  if (!key) return json({ error: "No TWO_GIS_API_KEY" }, 400, { "X-Request-Id": requestId });

  const proxyUrl = getSettingSync("TWO_GIS_PROXY_URL") || process.env.TWO_GIS_PROXY_URL || "";
  try {
    const res = await fetch(routingV7Url(key, proxyUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(routingV7Body(51.59, 45.96, 51.6, 45.98)),
      signal: AbortSignal.timeout(15000),
    });
    const data = res.ok ? routingV7Result(await res.json()) : null;
    return json({
      configured: true,
      provider: "2gis",
      apiVersion: "7.0.0",
      proxy: proxyUrl ? "proxy" : "direct",
      status: res.status,
      ok: !!data,
      trafficFetched: data ? routingV7HasTraffic(data.algorithm) : false,
      distanceM: data?.total_distance ?? null,
      durationSec: data?.total_duration ?? null,
    }, data ? 200 : 502, { "X-Request-Id": requestId });
  } catch {
    // Не возвращаем URL/текст исключения: они могут содержать ключ.
    return json({
      configured: true,
      provider: "2gis",
      apiVersion: "7.0.0",
      proxy: proxyUrl ? "proxy" : "direct",
      error: "Routing provider request failed",
    }, 502, { "X-Request-Id": requestId });
  }
}
