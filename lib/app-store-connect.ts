// Server-side App Store Connect API client — read-only, used by the revenue
// agent to date releases and subscription price changes, and by the Finance
// page for Apple's sales and financial reports.
// Requires ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY (content of the .p8) and
// ASC_APP_ID; the reports also need ASC_VENDOR_NUMBER and a key with the
// Finance role. Tokens are ES256 JWTs valid ≤ 20 min; we mint one per 10 min.

import "server-only"
import crypto from "node:crypto"
import { promisify } from "node:util"
import { gunzip } from "node:zlib"

const gunzipAsync = promisify(gunzip)

/** Missing configuration or permission — its message is safe to show in the UI. */
export class AppStoreConnectConfigError extends Error {}

const BASE_URL = "https://api.appstoreconnect.apple.com"

let cachedToken: { jwt: string; expiresAt: number } | null = null

function getToken(): string {
  const keyId = process.env.ASC_KEY_ID
  const issuerId = process.env.ASC_ISSUER_ID
  // A single-line env var may hold the multi-line .p8 with literal "\n" — normalize.
  const privateKey = process.env.ASC_PRIVATE_KEY?.replace(/\\n/g, "\n")
  if (!keyId || !issuerId || !privateKey) {
    throw new Error("App Store Connect not configured: set ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY")
  }
  const now = Math.floor(Date.now() / 1000)
  if (cachedToken && cachedToken.expiresAt > now + 60) return cachedToken.jwt

  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const unsigned = `${b64({ alg: "ES256", kid: keyId, typ: "JWT" })}.${b64({
    iss: issuerId,
    iat: now,
    exp: now + 600,
    aud: "appstoreconnect-v1",
  })}`
  const signature = crypto
    .sign("sha256", Buffer.from(unsigned), { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64url")
  cachedToken = { jwt: `${unsigned}.${signature}`, expiresAt: now + 600 }
  return cachedToken.jwt
}

// Minimal JSON:API shapes — only the fields we read.
interface JsonApiResource {
  id: string
  type: string
  attributes?: Record<string, any>
  relationships?: Record<string, { data?: { id: string; type: string } | null }>
}
interface JsonApiDoc {
  data?: JsonApiResource[]
  included?: JsonApiResource[]
}

async function ascFetch(path: string): Promise<JsonApiDoc> {
  const response = await fetch(BASE_URL + path, {
    headers: { Authorization: `Bearer ${getToken()}` },
    cache: "no-store",
  })
  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw new Error(`App Store Connect ${path.split("?")[0]} → ${response.status}: ${body.slice(0, 200)}`)
  }
  return response.json() as Promise<JsonApiDoc>
}

function appId(): string {
  const id = process.env.ASC_APP_ID
  if (!id) throw new Error("App Store Connect not configured: set ASC_APP_ID")
  return id
}

export interface AscVersion {
  version: string
  state: string
  /** Date the version was created in ASC (≈ submission). */
  createdDate: string
}

export async function fetchAscVersions(limit = 30): Promise<AscVersion[]> {
  const doc = await ascFetch(
    `/v1/apps/${appId()}/appStoreVersions?limit=${limit}&fields[appStoreVersions]=versionString,appStoreState,createdDate`,
  )
  return (doc.data ?? []).map((v) => ({
    version: String(v.attributes?.versionString ?? "?"),
    state: String(v.attributes?.appStoreState ?? "?"),
    createdDate: String(v.attributes?.createdDate ?? "").slice(0, 10),
  }))
}

export interface AscPriceChange {
  productId: string
  period: string
  territory: string
  price: number
  /** null = initial price (no start date). */
  startDate: string | null
}

export interface AscIntroOffer {
  productId: string
  mode: string
  duration: string
  startDate: string | null
}

/**
 * Price schedule of every subscription for the given territories, plus intro
 * offers (free trials). This is the authoritative price history: a price edit
 * in ASC leaves no trace in git nor in RevenueCat.
 */
export async function fetchAscPricing(
  territories = ["FRA", "USA"],
): Promise<{ prices: AscPriceChange[]; introOffers: AscIntroOffer[] }> {
  const groups = await ascFetch(`/v1/apps/${appId()}/subscriptionGroups?include=subscriptions`)
  const subs = (groups.included ?? []).filter((r) => r.type === "subscriptions")

  const perSub = await Promise.all(
    subs.map(async (sub) => {
      const productId = String(sub.attributes?.productId)
      const period = String(sub.attributes?.subscriptionPeriod)
      const [priceDoc, introDoc] = await Promise.all([
        ascFetch(
          `/v1/subscriptions/${sub.id}/prices?filter[territory]=${territories.join(",")}&include=subscriptionPricePoint,territory&limit=200`,
        ),
        ascFetch(`/v1/subscriptions/${sub.id}/introductoryOffers?include=territory&limit=200`),
      ])
      const pricePoints = new Map(
        (priceDoc.included ?? [])
          .filter((r) => r.type === "subscriptionPricePoints")
          .map((r) => [r.id, Number(r.attributes?.customerPrice)]),
      )
      const prices: AscPriceChange[] = (priceDoc.data ?? []).map((p) => ({
        productId,
        period,
        territory: p.relationships?.territory?.data?.id ?? "?",
        price: pricePoints.get(p.relationships?.subscriptionPricePoint?.data?.id ?? "") ?? NaN,
        startDate: p.attributes?.startDate ?? null,
      }))
      // Intro offers are per territory; collapse identical (mode, duration, date).
      const seen = new Set<string>()
      const introOffers: AscIntroOffer[] = []
      for (const o of introDoc.data ?? []) {
        const offer = {
          productId,
          mode: String(o.attributes?.offerMode),
          duration: String(o.attributes?.duration),
          startDate: o.attributes?.startDate ?? null,
        }
        const key = `${offer.mode}|${offer.duration}|${offer.startDate}`
        if (!seen.has(key)) {
          seen.add(key)
          introOffers.push(offer)
        }
      }
      return { prices, introOffers }
    }),
  )

  return {
    prices: perSub.flatMap((s) => s.prices),
    introOffers: perSub.flatMap((s) => s.introOffers),
  }
}

export interface AscReview {
  date: string
  rating: number
  title: string
  body: string
  territory: string
}

/** Most recent App Store reviews (newest first), paginated up to `max`. */
export async function fetchAscReviews(max = 400): Promise<AscReview[]> {
  const reviews: AscReview[] = []
  let path: string | null = `/v1/apps/${appId()}/customerReviews?limit=200&sort=-createdDate`
  while (path && reviews.length < max) {
    const doc = (await ascFetch(path)) as JsonApiDoc & { links?: { next?: string } }
    for (const r of doc.data ?? []) {
      reviews.push({
        date: String(r.attributes?.createdDate ?? "").slice(0, 10),
        rating: Number(r.attributes?.rating),
        title: String(r.attributes?.title ?? ""),
        body: String(r.attributes?.body ?? ""),
        territory: String(r.attributes?.territory ?? ""),
      })
    }
    path = doc.links?.next ? doc.links.next.replace(BASE_URL, "") : null
  }
  // The last page can overshoot `max` (pages hold up to 200 reviews).
  return reviews.slice(0, max)
}

// ── Sales & financial reports (gzipped TSV) ─────────────────────────────────

/** Amounts per ISO currency code. */
export type CurrencyAmounts = Record<string, number>

type ReportResult = { tsv: string } | { missing: "pending" | "none" }

async function ascReport(path: string, params: Record<string, string>): Promise<ReportResult> {
  const vendor = process.env.ASC_VENDOR_NUMBER
  if (!vendor) throw new AppStoreConnectConfigError("App Store Connect : ASC_VENDOR_NUMBER manquant")
  const query = new URLSearchParams({ ...params, "filter[vendorNumber]": vendor })
  const response = await fetch(`${BASE_URL}${path}?${query}`, {
    headers: { Authorization: `Bearer ${getToken()}`, Accept: "application/a-gzip" },
    cache: "no-store",
  })
  if (response.status === 404) {
    // Same status for "no sales that day" and "not published yet": only the text differs.
    const body = await response.text().catch(() => "")
    return { missing: body.includes("not available yet") ? "pending" : "none" }
  }
  if (response.status === 401 || response.status === 403) {
    throw new AppStoreConnectConfigError(
      "App Store Connect : la clé API n'a pas accès aux rapports de ventes et finances (rôle Finance requis)",
    )
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw new Error(`App Store Connect ${path} → ${response.status}: ${body.slice(0, 200)}`)
  }
  return { tsv: (await gunzipAsync(Buffer.from(await response.arrayBuffer()))).toString("utf8") }
}

/** Apple writes dates as MM/DD/YYYY. */
const isoDate = (us: string) => `${us.slice(6, 10)}-${us.slice(0, 2)}-${us.slice(3, 5)}`

function addAmount(amounts: CurrencyAmounts, currency: string, value: number) {
  if (currency && Number.isFinite(value) && value !== 0) amounts[currency] = (amounts[currency] ?? 0) + value
}

/** Fails loudly if Apple renames a column: a missing one would silently read as 0 €. */
function columnIndex(header: string[], name: string): number {
  const index = header.indexOf(name)
  if (index < 0) throw new Error(`App Store Connect : colonne « ${name} » absente du rapport`)
  return index
}

export interface AscFinancePeriod {
  start: string
  end: string
  /** Net proceeds Apple owes for the period (after commission and taxes, refunds deducted). */
  proceeds: CurrencyAmounts
}

/**
 * Apple's financial report for one fiscal month (`fiscalMonth` = "FY-MM",
 * October = 01), all regions. null until Apple publishes it, a few days after
 * the month closes.
 */
export async function fetchAscFinancePeriod(fiscalMonth: string): Promise<AscFinancePeriod | null> {
  const report = await ascReport("/v1/financeReports", {
    "filter[regionCode]": "Z1",
    "filter[reportDate]": fiscalMonth,
    "filter[reportType]": "FINANCE_DETAIL",
  })
  if (!("tsv" in report)) return null

  // Layout: "Start Date"/"End Date" lines, a header row, the transactions,
  // then a blank line and a per-country summary we don't need.
  const lines = report.tsv.split("\n")
  const field = (name: string) => lines.find((l) => l.startsWith(`${name}\t`))?.split("\t")[1] ?? ""
  const start = field("Start Date")
  const end = field("End Date")
  const headerAt = lines.findIndex((l) => l.startsWith("Transaction Date\t"))
  if (!start || !end || headerAt < 0) throw new Error(`Rapport financier Apple ${fiscalMonth} illisible`)
  const header = lines[headerAt].split("\t")
  const amountCol = columnIndex(header, "Extended Partner Share")
  const currencyCol = columnIndex(header, "Partner Share Currency")

  const proceeds: CurrencyAmounts = {}
  for (const line of lines.slice(headerAt + 1)) {
    if (!line.trim()) break
    const cells = line.split("\t")
    addAmount(proceeds, cells[currencyCol], Number(cells[amountCol]))
  }
  return { start: isoDate(start), end: isoDate(end), proceeds }
}

/**
 * Net proceeds of one day by currency, from the daily Sales report (developer
 * proceeds = price minus Apple's commission and taxes; refunds count negative).
 * null while Apple hasn't published that day (the next morning, Pacific time).
 */
export async function fetchAscDailyProceeds(date: string): Promise<CurrencyAmounts | null> {
  const report = await ascReport("/v1/salesReports", {
    "filter[frequency]": "DAILY",
    "filter[reportType]": "SALES",
    "filter[reportSubType]": "SUMMARY",
    "filter[version]": "1_0",
    "filter[reportDate]": date,
  })
  if (!("tsv" in report)) return report.missing === "pending" ? null : {}

  const [headerLine, ...rows] = report.tsv.split("\n")
  const header = headerLine.split("\t")
  const unitsCol = columnIndex(header, "Units")
  const proceedsCol = columnIndex(header, "Developer Proceeds")
  const currencyCol = columnIndex(header, "Currency of Proceeds")

  const proceeds: CurrencyAmounts = {}
  for (const row of rows) {
    const cells = row.split("\t")
    addAmount(proceeds, cells[currencyCol]?.trim(), Number(cells[unitsCol]) * Number(cells[proceedsCol]))
  }
  return proceeds
}
