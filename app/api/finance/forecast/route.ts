import type { NextRequest } from "next/server"
import { toDayKey } from "@/lib/analytics"
import { withAuth } from "@/lib/api-utils"
import { buildFinanceForecast } from "@/lib/finance-forecast"
import { cachedJson } from "@/lib/server-cache"

// Store payouts forecast (Finance page). Apple publishes its daily sales once
// a day, so a result cached until midnight loses nothing.
export async function GET(request: NextRequest) {
  return withAuth(request, async () => {
    const today = toDayKey(new Date())
    return cachedJson(request, "finance-forecast", { today }, () => buildFinanceForecast(today), {
      // A store that failed to load must not stay missing until midnight.
      cacheIf: (forecast) => !forecast.degraded,
    })
  })
}
