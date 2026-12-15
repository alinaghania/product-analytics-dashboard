// Store payouts forecast for the Finance page: what Apple and Google will
// transfer, and when. Apple comes from App Store Connect (financial reports
// once published, daily sales before), Google from RevenueCat's Play Store
// proceeds (the dashboard has no access to Play Console's financial reports).
// Periods not over yet are completed at the pace of the last 3 closed months.

import "server-only"
import {
  fetchAscDailyProceeds,
  fetchAscFinancePeriod,
  type AscFinancePeriod,
  type CurrencyAmounts,
} from "@/lib/app-store-connect"
import { errorMessage, isoDay, RESOLUTION, round } from "@/lib/revenue-agent/rc-data"
import { getProjectId, rcFetch } from "@/lib/revenuecat"
import { PAYOUT_STORE_LABELS, type FinanceForecast, type PayoutStore, type StorePayout } from "@/lib/types"

/** Apple pays ≈ 33 days after a fiscal month closes (a Thursday). */
const APPLE_PAYOUT_DELAY_DAYS = 33
/** Google pays the previous calendar month around the 15th. */
const GOOGLE_PAYOUT_DAY = 15
/** Closed months averaged into the pace used for the days not earned yet. */
const RATE_MONTHS = 3
const DAYS_PER_MONTH = 365.25 / 12
/** Parallel App Store Connect report downloads. */
const ASC_CONCURRENCY = 6

// ── ISO day arithmetic (UTC, no timezone drift) ─────────────────────────────

const DAY_MS = 86_400_000
const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
const addDays = (iso: string, days: number) => new Date(utc(iso) + days * DAY_MS).toISOString().slice(0, 10)
/** Days in [from, to], both included; 0 when to < from. */
const daysIn = (from: string, to: string) => Math.max(0, Math.round((utc(to) - utc(from)) / DAY_MS) + 1)
const minDay = (a: string, b: string) => (a < b ? a : b)

function daysBetween(from: string, to: string): string[] {
  return Array.from({ length: daysIn(from, to) }, (_, i) => addDays(from, i))
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await run(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

interface StoreForecast {
  payouts: StorePayout[]
  dailyRate: number
  warnings: string[]
}

// ── Apple ───────────────────────────────────────────────────────────────────

interface FiscalMonth {
  /** The finance report's reportDate: "FY-MM", October = 01. */
  label: string
  start: string
  end: string
}

const QUARTER_WEEKS = [5, 4, 4]

/** Apple's fiscal year ends on the last Saturday of September. */
function lastSaturdayOfSeptember(year: number): string {
  const sep30 = `${year}-09-30`
  return addDays(sep30, -((new Date(utc(sep30)).getUTCDay() + 1) % 7))
}

/**
 * Apple's fiscal months overlapping [from, to]: each quarter is 13 weeks split
 * 5-4-4. A 53-week year gives its extra week to December (FY2023 had a
 * 14-week first quarter ending December 31).
 */
function appleFiscalMonths(from: string, to: string): FiscalMonth[] {
  const months: FiscalMonth[] = []
  for (let fy = Number(from.slice(0, 4)); fy <= Number(to.slice(0, 4)) + 1; fy++) {
    let start = addDays(lastSaturdayOfSeptember(fy - 1), 1)
    const longYear = daysIn(start, lastSaturdayOfSeptember(fy)) === 53 * 7
    for (let m = 0; m < 12; m++) {
      const weeks = QUARTER_WEEKS[m % 3] + (longYear && m === 2 ? 1 : 0)
      const end = addDays(start, weeks * 7 - 1)
      months.push({ label: `${fy}-${String(m + 1).padStart(2, "0")}`, start, end })
      start = addDays(end, 1)
    }
  }
  return months.filter((m) => m.end >= from && m.start <= to)
}

const applePayDate = (month: FiscalMonth) => addDays(month.end, APPLE_PAYOUT_DELAY_DAYS)

/** EUR per unit of each currency, from the ECB's daily reference rates. */
async function fetchEurRates(): Promise<Record<string, number>> {
  const response = await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", { cache: "no-store" })
  if (!response.ok) throw new Error(`Taux de change BCE indisponibles (${response.status})`)
  const rates: Record<string, number> = { EUR: 1 }
  for (const [, currency, perEur] of (await response.text()).matchAll(/currency='([A-Z]{3})' rate='([\d.]+)'/g)) {
    rates[currency] = 1 / Number(perEur)
  }
  return rates
}

async function appleForecast(today: string, horizon: string): Promise<StoreForecast> {
  const warnings: string[] = []
  const rates = await fetchEurRates()
  const unconverted = new Set<string>()
  const toEur = (amounts: CurrencyAmounts) =>
    Object.entries(amounts).reduce((sum, [currency, value]) => {
      if (rates[currency]) return sum + value * rates[currency]
      unconverted.add(currency)
      return sum
    }, 0)

  // Enough history for RATE_MONTHS closed months plus one whose report isn't out yet.
  const months = appleFiscalMonths(addDays(today, -(RATE_MONTHS + 2) * 35), horizon)
  const closed = months.filter((m) => m.end < today).slice(-(RATE_MONTHS + 1))
  const reports = new Map<string, AscFinancePeriod | null>(
    await Promise.all(closed.map(async (m) => [m.label, await fetchAscFinancePeriod(m.label)] as const)),
  )

  const published = closed.filter((m) => reports.get(m.label)).slice(-RATE_MONTHS)
  if (published.length === 0) throw new Error("aucun rapport financier Apple récent")
  const dailyRate =
    published.reduce((sum, m) => sum + toEur(reports.get(m.label)!.proceeds), 0) /
    published.reduce((sum, m) => sum + daysIn(m.start, m.end), 0)

  // Started months without a report: their daily sales so far.
  const unpaid = months.filter((m) => applePayDate(m) >= today && applePayDate(m) <= horizon)
  const toMeasure = unpaid.filter((m) => m.start < today && !reports.get(m.label))
  const days = toMeasure.flatMap((m) => daysBetween(m.start, minDay(m.end, addDays(today, -1))))
  const fetched = await mapLimit(days, ASC_CONCURRENCY, fetchAscDailyProceeds)
  const daily = new Map(days.map((day, i) => [day, fetched[i]]))

  const payouts = unpaid.map((m): StorePayout => {
    const base = { store: "apple" as const, periodStart: m.start, periodEnd: m.end, payDate: applePayDate(m) }
    const report = reports.get(m.label)
    if (report) {
      return { ...base, periodStart: report.start, periodEnd: report.end, amount: toEur(report.proceeds), basis: "confirmed" }
    }
    if (m.start >= today) return { ...base, amount: dailyRate * daysIn(m.start, m.end), basis: "projected" }

    // Days Apple hasn't published yet (and those to come) are taken at the pace.
    let earned = 0
    let unmeasured = 0
    for (const day of daysBetween(m.start, m.end)) {
      const proceeds = daily.get(day)
      if (proceeds) earned += toEur(proceeds)
      else unmeasured++
    }
    const amount = earned + dailyRate * unmeasured
    return m.end < today
      ? { ...base, amount, basis: "measured" }
      : { ...base, amount, basis: "inProgress", earnedSoFar: earned }
  })

  if (unconverted.size > 0) {
    warnings.push(`Apple : ventes en ${[...unconverted].join(", ")} non comptées (devise sans taux BCE)`)
  }
  return { payouts, dailyRate, warnings }
}

// ── Google (RevenueCat Play Store proceeds) ─────────────────────────────────

interface RevenueChart {
  segments?: Array<{ display_name: string }>
  values?: Array<{ cohort: number; segment?: number; measure?: number; value: number }>
}

const monthKey = (iso: string) => iso.slice(0, 7)
function shiftMonth(month: string, delta: number): string {
  const d = new Date(utc(`${month}-01`))
  d.setUTCMonth(d.getUTCMonth() + delta)
  return d.toISOString().slice(0, 7)
}
const monthEnd = (month: string) => addDays(`${shiftMonth(month, 1)}-01`, -1)
const googlePayDate = (month: string) => `${shiftMonth(month, 1)}-${String(GOOGLE_PAYOUT_DAY).padStart(2, "0")}`

async function googleForecast(today: string, horizon: string): Promise<StoreForecast> {
  const current = monthKey(today)
  const firstRateMonth = shiftMonth(current, -RATE_MONTHS)
  const projectId = await getProjectId()
  const chart = await rcFetch<RevenueChart>(`/projects/${projectId}/charts/revenue`, {
    start_date: `${firstRateMonth}-01`,
    end_date: today,
    resolution: RESOLUTION.month,
    currency: "EUR",
    segment: "store",
    selectors: JSON.stringify({ revenue_type: "proceeds" }),
  })
  const playStore = chart.segments?.findIndex((s) => s.display_name === "Play Store") ?? -1
  if (playStore < 0) throw new Error("segment Play Store absent de RevenueCat")

  // Measure 0 = Proceeds, one row per month cohort (unix seconds, month start).
  const proceeds = new Map<string, number>()
  for (const v of chart.values ?? []) {
    if (v.segment === playStore && (v.measure ?? 0) === 0) {
      proceeds.set(monthKey(isoDay(v.cohort)), v.value)
    }
  }

  const rateMonths = Array.from({ length: RATE_MONTHS }, (_, i) => shiftMonth(firstRateMonth, i))
  const dailyRate =
    rateMonths.reduce((sum, m) => sum + (proceeds.get(m) ?? 0), 0) /
    daysIn(`${firstRateMonth}-01`, monthEnd(shiftMonth(current, -1)))

  const payouts: StorePayout[] = []
  for (let m = shiftMonth(current, -1); googlePayDate(m) <= horizon; m = shiftMonth(m, 1)) {
    if (googlePayDate(m) < today) continue
    const base = { store: "google" as const, periodStart: `${m}-01`, periodEnd: monthEnd(m), payDate: googlePayDate(m) }
    if (m < current) {
      payouts.push({ ...base, amount: proceeds.get(m) ?? 0, basis: "measured" })
    } else if (m === current) {
      const earned = proceeds.get(m) ?? 0
      const daysLeft = daysIn(addDays(today, 1), base.periodEnd)
      payouts.push({ ...base, amount: earned + dailyRate * daysLeft, basis: "inProgress", earnedSoFar: earned })
    } else {
      payouts.push({ ...base, amount: dailyRate * daysIn(base.periodStart, base.periodEnd), basis: "projected" })
    }
  }
  return { payouts, dailyRate, warnings: [] }
}

// ── Both stores ─────────────────────────────────────────────────────────────

const STORE_FORECASTS: Record<PayoutStore, (today: string, horizon: string) => Promise<StoreForecast>> = {
  apple: appleForecast,
  google: googleForecast,
}

/** Transfers from today through December 31 of next year. */
export async function buildFinanceForecast(today: string): Promise<FinanceForecast> {
  const horizon = `${Number(today.slice(0, 4)) + 1}-12-31`
  const stores = Object.keys(STORE_FORECASTS) as PayoutStore[]
  const results = await Promise.allSettled(stores.map((store) => STORE_FORECASTS[store](today, horizon)))

  const forecast: FinanceForecast = {
    today,
    payouts: [],
    monthlyRate: { apple: null, google: null },
    warnings: [],
    degraded: false,
  }
  results.forEach((result, i) => {
    const store = stores[i]
    if (result.status === "rejected") {
      console.error(`[finance] ${store} forecast failed:`, result.reason)
      forecast.degraded = true
      forecast.warnings.push(`${PAYOUT_STORE_LABELS[store]} indisponible : ${errorMessage(result.reason)}`)
      return
    }
    forecast.payouts.push(...result.value.payouts)
    forecast.monthlyRate[store] = round(result.value.dailyRate * DAYS_PER_MONTH)
    forecast.warnings.push(...result.value.warnings)
  })

  forecast.payouts = forecast.payouts
    .map((p) => ({
      ...p,
      amount: round(p.amount),
      ...(p.earnedSoFar !== undefined && { earnedSoFar: round(p.earnedSoFar) }),
    }))
    .sort((a, b) => a.payDate.localeCompare(b.payDate))
  return forecast
}
