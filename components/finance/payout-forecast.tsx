"use client"

import { format, isSameMonth, parseISO } from "date-fns"
import { fr } from "date-fns/locale"
import { AlertTriangle } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { KpiCard } from "@/components/dashboard/kpi-card"
import { formatCurrency } from "@/lib/format"
import {
  PAYOUT_STORE_LABELS,
  type FinanceForecast,
  type PayoutBasis,
  type PayoutStore,
  type StorePayout,
} from "@/lib/types"

const STORES: PayoutStore[] = ["apple", "google"]

const BASIS_LABEL: Record<PayoutBasis, string> = {
  confirmed: "confirmé par Apple",
  measured: "mois clos",
  inProgress: "en cours",
  projected: "projection",
}

const day = (iso: string, pattern: string) => format(parseISO(iso), pattern, { locale: fr })
const sum = (payouts: StorePayout[]) => payouts.reduce((total, p) => total + p.amount, 0)
const isEstimate = (p: StorePayout) => p.basis === "inProgress" || p.basis === "projected"

function periodLabel(p: StorePayout): string {
  if (p.store === "google") return day(p.periodStart, "MMMM")
  const sameMonth = isSameMonth(parseISO(p.periodStart), parseISO(p.periodEnd))
  return `${day(p.periodStart, sameMonth ? "d" : "d MMM")} – ${day(p.periodEnd, "d MMM")}`
}

interface PayoutForecastProps {
  forecast: FinanceForecast | undefined
  isLoading: boolean
  error: Error | null
}

/** What Apple and Google will transfer: totals, then the upcoming transfers grounded in data. */
export function PayoutForecast({ forecast, isLoading, error }: PayoutForecastProps) {
  if (error) {
    return (
      <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
        Prévision indisponible : {error.message}
      </p>
    )
  }

  const year = Number((forecast?.today ?? new Date().toISOString()).slice(0, 4))
  const payouts = forecast?.payouts ?? []
  const thisYear = payouts.filter((p) => p.payDate <= `${year}-12-31`)
  const nextYear = payouts.filter((p) => p.payDate.startsWith(`${year + 1}-`))
  // Projected periods are only summed in the KPIs: the list keeps what data backs.
  const upcoming = payouts.filter((p) => p.basis !== "projected")
  const rate = forecast?.monthlyRate
  const knownRates = STORES.map((s) => rate?.[s]).filter((r): r is number => r != null)
  const totalRate = knownRates.length > 0 ? knownRates.reduce((a, b) => a + b, 0) : null
  // "Apple 1 234 € · Google 56 €"; a store that failed to load (null rate) reads "—", not 0 €.
  const perStore = (amount: (store: PayoutStore) => number | null | undefined) =>
    STORES.map((s) => `${PAYOUT_STORE_LABELS[s]} ${formatCurrency(rate?.[s] == null ? null : amount(s))}`).join(" · ")

  return (
    <section className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiCard
          label="D'ici le 31 déc."
          value={formatCurrency(sum(thisYear))}
          caption={perStore((store) => sum(thisYear.filter((p) => p.store === store)))}
          isLoading={isLoading}
          tooltipTitle="À recevoir d'ici la fin de l'année"
          tooltipDescription="Virements Apple et Google pas encore versés dont la date tombe avant le 31 décembre."
          tooltipLimitations="Dates estimées : Apple paie ≈ 33 jours après la fin de son mois fiscal, Google vers le 15 du mois suivant."
        />
        <KpiCard
          label={`En ${year + 1}`}
          value={`~${formatCurrency(sum(nextYear))}`}
          caption="si le rythme actuel se maintient"
          isLoading={isLoading}
          tooltipTitle={`Projection ${year + 1}`}
          tooltipDescription="Virements attendus sur l'année : les mois déjà entamés, puis chaque mois au rythme actuel."
          tooltipLimitations="Aucune croissance ni baisse supposée : une campagne, un changement de prix ou le renouvellement des abonnements annuels peut la faire bouger."
        />
        <KpiCard
          label="Rythme actuel"
          value={`${formatCurrency(totalRate)}/mois`}
          caption={perStore((store) => rate?.[store])}
          isLoading={isLoading}
          tooltipTitle="Revenu net mensuel"
          tooltipDescription="Moyenne des 3 derniers mois clos, net de la commission des stores et de la TVA."
          tooltipDataCoverage="Apple : rapports financiers App Store Connect. Google : proceeds Play Store de RevenueCat."
        />
      </div>

      {(isLoading || upcoming.length > 0) && (
        <Card className="divide-y">
          {isLoading
            ? Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="m-3 h-5" />)
            : upcoming.map((p) => (
                <div
                  key={`${p.store}-${p.periodStart}`}
                  className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm sm:grid-cols-[4.5rem_3.75rem_1fr_auto]"
                >
                  <span className="text-muted-foreground">{day(p.payDate, "d MMM")}</span>
                  <span className="font-medium">{PAYOUT_STORE_LABELS[p.store]}</span>
                  {/* Own line on phones, where a middle column would be truncated to nothing. */}
                  <span className="col-span-full row-start-2 truncate text-xs text-muted-foreground sm:col-span-1 sm:row-start-auto">
                    ventes {periodLabel(p)} · {BASIS_LABEL[p.basis]}
                    {p.earnedSoFar !== undefined && `, ${formatCurrency(p.earnedSoFar)} déjà gagnés`}
                  </span>
                  <span className="text-right font-semibold tabular-nums">
                    {isEstimate(p) && "~"}
                    {formatCurrency(p.amount)}
                  </span>
                </div>
              ))}
        </Card>
      )}

      <p className="text-xs text-muted-foreground">
        Montants nets (commission et TVA déduites), dates estimées. Google : via RevenueCat.
      </p>
      {forecast?.warnings.map((w) => (
        <p key={w} className="flex items-center gap-1.5 text-xs text-amber-500">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {w}
        </p>
      ))}
    </section>
  )
}
