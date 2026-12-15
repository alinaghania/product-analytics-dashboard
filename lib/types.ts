// Firestore Document Types based on the collections

export interface User {
  id: string
  email: string
  username?: string
  displayName?: string // Added fallback field for last login
  phone?: string
  createdAt: Date
  updatedAt: Date
  birthDate?: string // ISO date string
  onboardingCompletedAt?: Date
  metadata: {
    lastLoginAt?: Date
    lastLoginDate?: Date // Added fallback field for last login
    platform?: string
    appVersion?: string
    accountCreatedDate?: Date // Added fallback for created date
  }
  flags: {
    onboardingCompleted?: boolean
    registrationCompleted?: boolean
    registrationStep?: number
    profileCompletion?: number
  }
  subscriptionStatus?: {
    // Added subscription status for payment info
    isPremium?: boolean
    source?: string
  }
  consents?: {
    // Onboarding consent checkboxes; `marketing` = accepted to receive offer emails
    marketing?: boolean
  }
  registrationData?: {
    age?: string
    birthDate?: string
    email?: string
    name?: string
    firstName?: string
    lastName?: string
    username?: string
    phone?: string
    acquisitionSource?: string
    deviceInfo?: {
      platform?: string
    }
    [key: string]: unknown
  }
}

// ============= Admin outreach (stored in the dashboard-owned Firestore DB) =============

export type ContactChannel = "email" | "phone"

export const CONTACT_CHANNEL_LABELS: Record<ContactChannel, string> = {
  email: "Email",
  phone: "Téléphone",
}

// One outreach attempt logged by an admin (user_contacts/{userId}/entries/{id}).
export interface ContactEntry {
  id: string
  contactedAt: Date
  channel: ContactChannel
  note: string
  contactedBy: string // admin email, stamped server-side
  createdAt: Date
}

// Denormalized latest-contact summary (user_contacts/{userId} doc).
export interface UserContactSummary {
  lastContactedAt: Date
  lastChannel: ContactChannel
  lastContactedBy: string
  contactCount: number
}

// ── Saved history (dashboard-owned DB) ──────────────────────────────────────
// Both the Ask page and the campaign simulator persist each run so it can be
// found again later. Stored in the "dashboard" database (see CLAUDE.md).

// A single cited message backing an Ask answer (mirrors the LLM output shape).
export interface AskCitation {
  conversationId: string
  messageId: string
  userId: string
  snippet: string
  reason: string
}

export interface AskMeta {
  conversationsAnalyzed: number
  onboardingExcluded: number
  truncated: boolean
  hallucinationsFiltered: number
}

// One saved Ask run (ask_history/{id}).
export interface AskHistoryEntry {
  id: string
  question: string
  answer: string
  citations: AskCitation[]
  meta: AskMeta
  createdBy: string // admin email, stamped server-side
  createdAt: Date
}

// Numeric inputs of a campaign simulation, replayable into the form.
export interface CampaignHistoryInputs {
  views: number
  costMode: "cpm" | "fixed"
  cpm: number
  fixedPrice: number
  viewToInstallPct: number
  installToPaidPct: number
  arpu: number
}

// Headline results kept alongside the inputs for at-a-glance history rows.
export interface CampaignHistoryResults {
  cost: number
  revenue: number
  profit: number
  roas: number | null
}

// One saved campaign simulation (campaign_history/{id}).
export interface CampaignHistoryEntry {
  id: string
  influencerName: string
  platform: string
  inputs: CampaignHistoryInputs
  results: CampaignHistoryResults
  createdBy: string // admin email, stamped server-side
  createdAt: Date
}

export interface TrackingEntry {
  id: string
  userId: string
  date: string // userId_date format
  completeness: number
  entryMethod?: "manual" | "routine" | "auto"
  sections?: string[]
  symptoms?: string[]
  sleep?: {
    duration: number
    quality: number
  }
  meals?: {
    calories: number
    water: number
  }
  sport?: {
    totalDuration: number
    totalCalories: number
  }
  digestive?: {
    morningBloated?: number
    eveningBloated?: number
    morningPain?: number
    eveningPain?: number
    bloated?: number
    pain?: number
    time?: "morning" | "evening"
  }
  period?: {
    active: boolean
    pain: number
    flow: number
  }
  stress?: number
  createdAt: Date
  updatedAt: Date
}

export interface TrackingSession {
  id: string
  userId: string
  startedAt: Date
  completedAt?: Date
  durationMs: number
  sections: string[]
  entryPoint?: string
  hasExistingRecord: boolean
  entryMethod?: "manual" | "routine" | "auto"
  createdAt?: Date
}

export interface Photo {
  id: string
  userId: string
  pain?: number
  bloated?: boolean | number
  time?: string
  viewCount?: number
  notes?: string
  downloadURL?: string
  storagePath?: string
  photoId?: string
  timestamp?: Date
  createdAt: Date
}

export interface ChatConversation {
  id: string
  userId: string
  messageCount: number
  title?: string
  topics?: string[]
  topic?: string
  entryPoint?: string
  startedAt?: Date
  createdAt: Date
  updatedAt: Date
  lastMessageAt?: Date
  lastMessage?: string
  lastMessageSnippet?: string
}

export interface ChatMessage {
  id: string
  conversationId: string
  role: "user" | "assistant" | "system" | "endora"
  agent?: string
  content: string
  status?: "success" | "error" | "pending"
  errorMessage?: string
  latencyMs?: number
  retryCount?: number
  createdAt: Date
  createdAtMissing?: boolean
}

// 👍/👎 left by users on the assistant's chat answers (messages.feedback).
export interface ChatFeedbackStats {
  likes: number
  dislikes: number
  // Conversations holding at least one rated answer.
  ratedConversations: number
  // One row per week, from the first rating to today, weeks without a rating
  // included. `weekStart` = its Monday (yyyy-MM-dd, Europe/Paris days);
  // `total` = likes + dislikes.
  weekly: { weekStart: string; likes: number; dislikes: number; total: number }[]
}

export interface AppEvent {
  id: string
  userId: string
  name: string
  screen?: string
  platform?: string
  appVersion?: string
  params?: Record<string, unknown>
  createdAt: Date
}

export interface BubbleEvent {
  id: string
  userId: string
  event: string
  screen?: string
  viewDurationMs?: number
  platform?: string
  appVersion?: string
  createdAt: Date
}

export interface LastActivity {
  timestamp: Date
  type: "tracking" | "photo" | "chat" | "session" | "event" | "bubble"
  description: string
}

// API Response Types
export interface ApiResponse<T> {
  data: T
  generatedAt: string
  sourceReadsEstimate?: number
}

export interface PaginatedResponse<T> {
  data: T[]
  cursor?: string
  hasMore: boolean
  generatedAt: string
  sourceReadsEstimate?: number
}

// Metrics Types
export interface OverviewMetrics {
  dau: number
  wau: number
  mau: number
  newUsers: number
  returningUsers: number
  retention: {
    d1: number
    d7: number
    d30: number
  }
  sessions: {
    count: number
    avgDurationMs: number
  }
  onboardingCompleted: number
  registrationCompleted: number
  topEvents: Array<{ name: string; count: number }>
  dailyActiveUsers: Array<{ date: string; count: number }>
  platformShare: Array<{ platform: string; count: number }>
  appVersionShare: Array<{ version: string; count: number }>
}

export interface DateRange {
  from: string
  to: string
}

/**
 * A single `{ name, count }` slice for a chart (name is the display label).
 * A type alias, not an interface: the chart components take
 * `Record<string, unknown>[]`, which an interface is not assignable to.
 */
export type CountSlice = {
  name: string
  count: number
}

/**
 * Acquisition analytics — where signups came from ("How did you hear about
 * Endora?", registrationData.acquisitionSource) over a date window.
 */
export interface AcquisitionMetrics {
  // One row per day for the stacked chart: { date, total, [sourceLabel]: count }
  daily: Array<Record<string, number | string>>
  // Source totals over the window, ordered by count desc
  sources: CountSlice[]
  // Number of users in the window who answered the acquisition question
  answered: number
  // Signups per day by country (derived from users.deviceTimeZone), all users:
  // { date, total, [countryLabel]: count }. Countries beyond the top ones fold into "Other".
  countryDaily: Array<Record<string, number | string>>
  // Country totals over the window, ordered by count desc ("Other"/"Unknown" last)
  countries: CountSlice[]
  // Countries folded into "Other countries", ordered by count desc
  otherCountries: CountSlice[]
  // Signups in the window (with or without a known time zone)
  signups: number
}

/**
 * Acquisition sources of current premium users (subscriptionStatus.isPremium),
 * regardless of signup date — the premium view of the Overview "Sources" pie.
 */
export interface PremiumAcquisitionMetrics {
  // Source totals, ordered by count desc
  sources: CountSlice[]
  // Premium users who answered the acquisition question
  answered: number
  // All current premium users (answered or not)
  premiumTotal: number
}

/**
 * Daily unique active users split by app version (app_events.appVersion) over
 * a date window. A user who updates mid-day counts once per version that day,
 * so a day's `total` (sum of segments) can slightly exceed true daily uniques.
 */
export interface ActiveUsersByVersion {
  // One row per day for the stacked chart: { date, total, [versionLabel]: uniqueUsers }
  daily: Array<Record<string, number | string>>
  // Range-wide unique users per version, count desc; fold bucket "Other" last
  versions: CountSlice[]
  // Unique active users over the whole window
  totalActiveUsers: number
  // Set instead of data when the requested range is too wide to scan
  error?: string
}

/**
 * Pre-aggregated onboarding analytics returned by `/api/metrics/onboarding`.
 * Every selection field is an array of `{ name, count }` ready to chart, with
 * `name` already decoded to a human-readable label (see lib/onboarding-labels).
 */
export interface OnboardingAnalytics {
  totalUsers: number
  usersWithRegistration: number
  completionRate: number
  avgAge: number
  hasEndoPercent: number

  // What users want (V4 intent / preference selections)
  objective: CountSlice[]
  situation: CountSlice[]
  appExpectations: CountSlice[]
  trackingPriorities: CountSlice[]
  reminderPreferences: CountSlice[]
  cycleTrackingGoals: CountSlice[]
  mainSymptoms: CountSlice[]
  whatWeighsMost: CountSlice[]
  symptomTiming: CountSlice[]

  // Health profile (legacy + V4)
  healthGoals: CountSlice[]
  lifeStage: CountSlice[]
  symptoms: CountSlice[]
  medicalConditions: CountSlice[]
  endoStatus: CountSlice[]
  endoTypes: CountSlice[]
  diagnosisYear: CountSlice[]
  periodsStatus: CountSlice[]
  periodFrequency: CountSlice[]
  periodSymptoms: CountSlice[]
  menstrualPain: CountSlice[]

  // Demographics
  ageBuckets: CountSlice[]
  country: CountSlice[]
  topCities: CountSlice[]
  platform: CountSlice[]
  notifications: CountSlice[]

  generatedAt: string
}

export interface TrackingMetrics {
  totalEntries: number
  totalSessions: number
  avgCompleteness: number
  avgSessionDuration: number
  completenessDistribution: Array<{ range: string; count: number }>
  entryMethodDistribution: Array<{ method: string; count: number }>
  topSymptoms: Array<{ name: string; count: number }>
  sleepMetrics: { avgDuration: number; avgQuality: number }
  digestiveMetrics: { avgBloated: number; avgPain: number }
  sportMetrics: { avgDuration: number }
  dailyEntries: Array<{ date: string; count: number }>
}


export interface RevenueCatMetricsSummary {
  /** Inclusive period, YYYY-MM-DD (one full calendar month). */
  startDate: string
  endDate: string
  currency: string
  /** Proceeds: revenue net of taxes and store commission. */
  netRevenue: number
  /**
   * ARPPU net: realized LTV per paying customer (RevenueCat chart, gross)
   * scaled by the observed proceeds/gross ratio. Complete cohorts only.
   */
  arppu: number | null
  /** Same figure before the net scaling (as returned by RevenueCat, EUR). */
  arppuGross: number | null
  /** Paying customers in the complete cohorts used for the ARPPU. */
  arppuPayingCustomers: number | null
  /** Realized-LTV window, e.g. "3_months". */
  arppuLifetime: string
  /** Observed proceeds / gross revenue ratio; null when unavailable. */
  netRatio: number | null
  /** New customers first seen during the period (~ installs). */
  newCustomers: number | null
  /** New customers who made a paid purchase within the conversion window. */
  payingCustomers: number | null
  /** Conversion new -> paying in percent points (e.g. 4.43); null when unavailable. */
  installToPaidPct: number | null
  /** Conversion window used, e.g. "30_days". */
  conversionTimeframe: string
  warning?: string
  /** A RevenueCat call failed (figures left empty): the server doesn't cache this result. */
  degraded: boolean
}

// Overview KPIs — today's active subscriptions per plan (GET /api/revenuecat/subscriptions).
export interface PlanSubscriptions {
  active: number
  /** Still active, but auto-renew is off: won't be charged again. */
  setToCancel: number
}

export interface ActiveSubscriptionsByPlan {
  total: number
  monthly: PlanSubscriptions
  annual: PlanSubscriptions
  activeTrials: number
}

// ============= Finance (store payouts) =============

export type PayoutStore = "apple" | "google"

export const PAYOUT_STORE_LABELS: Record<PayoutStore, string> = { apple: "Apple", google: "Google" }

/**
 * How a payout amount is known:
 * - confirmed: Apple's financial report for the period (what Apple owes);
 * - measured: period over, sum of its recorded sales;
 * - inProgress: sales so far + the recent pace for the days left;
 * - projected: future period at the recent pace.
 */
export type PayoutBasis = "confirmed" | "measured" | "inProgress" | "projected"

/** One store transfer to the bank account, amounts in EUR net of commission and taxes. */
export interface StorePayout {
  store: PayoutStore
  periodStart: string // yyyy-MM-dd
  periodEnd: string
  /** Estimated: Apple ≈ 33 days after its fiscal month, Google around the 15th of the next month. */
  payDate: string
  amount: number
  basis: PayoutBasis
  /** inProgress only: what the period has already earned. */
  earnedSoFar?: number
}

export interface FinanceForecast {
  /** Europe/Paris day the forecast was computed for. */
  today: string
  /** Transfers not paid yet, by date, through December 31 of next year. */
  payouts: StorePayout[]
  /** Net EUR per month at the pace of the last 3 closed months; null: store unavailable. */
  monthlyRate: Record<PayoutStore, number | null>
  warnings: string[]
  /** A store failed to load: the forecast is partial. */
  degraded: boolean
}
