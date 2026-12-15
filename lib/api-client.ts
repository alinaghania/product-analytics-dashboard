"use client"

import { recordCacheStatus, shouldForceFresh } from "./data-freshness"
import { getFirebaseAuth } from "./firebase"
import type { OnboardingDataset } from "./onboarding-journal/types"
// Type-only import: erased at build time, so the "server-only" guard inside
// agent.ts is never evaluated in the browser bundle.
import type { AgentResult as RevenueAgentResult } from "./revenue-agent/agent"
import type { DeepProgress, DeepReport } from "./revenue-agent/deep-analysis"
import type {
  AcquisitionMetrics,
  ActiveUsersByVersion,
  AskCitation,
  AskHistoryEntry,
  AskMeta,
  CampaignHistoryEntry,
  CampaignHistoryInputs,
  CampaignHistoryResults,
  ChatFeedbackStats,
  ContactChannel,
  ContactEntry,
  FinanceForecast,
  OnboardingAnalytics,
  PremiumAcquisitionMetrics,
  RevenueCatMetricsSummary,
  ActiveSubscriptionsByPlan,
  UserContactSummary,
} from "./types"

async function getAuthToken(): Promise<string> {
  const auth = getFirebaseAuth()
  const user = auth.currentUser
  if (!user) throw new Error("Not authenticated")
  return user.getIdToken()
}

interface RequestOptions {
  /**
   * true: skip the server cache (lib/server-cache.ts) and recompute, e.g. the
   * Overview's live data or "Régénérer". false: always accept a cached answer.
   * Unset: recompute only when a reload button re-sends data already on display.
   */
  fresh?: boolean
}

// Sends a request to an API route and remembers, for the page that made it, how
// the server cache answered (lib/data-freshness.ts). `fresh` is decided before
// the first await, while a reload button's handler is still running.
async function apiRequest(
  path: string,
  params: Record<string, string | undefined> | undefined,
  init: RequestInit,
  options?: RequestOptions,
): Promise<Response> {
  const page = window.location.pathname
  const url = new URL(path, window.location.origin)
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  const request = url.pathname + url.search
  if (options?.fresh ?? shouldForceFresh(page, request)) url.searchParams.set("fresh", "1")

  const headers = new Headers(init.headers)
  headers.set("Authorization", `Bearer ${await getAuthToken()}`)
  const response = await fetch(url.toString(), { ...init, headers })

  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }))
    throw new Error(body.error || `API error: ${response.status}`)
  }

  recordCacheStatus(page, request, url.pathname, response.headers)
  return response
}

async function apiFetch<T>(path: string, params?: Record<string, string | undefined>, options?: RequestOptions): Promise<T> {
  return (await apiRequest(path, params, {}, options)).json()
}

// POST twin of apiFetch (JSON body, same auth + error handling).
async function apiPost<T>(path: string, body: unknown, options?: RequestOptions): Promise<T> {
  const response = await apiRequest(
    path,
    undefined,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    options,
  )
  return response.json()
}

// DELETE twin of apiPost (no body).
async function apiDelete<T>(path: string): Promise<T> {
  return (await apiRequest(path, undefined, { method: "DELETE" })).json()
}

// ============= Auth =============

// Resolves if the signed-in user is a dashboard admin (checked server-side), throws otherwise.
export async function fetchAdminSession(): Promise<{ email: string }> {
  return apiFetch("/api/auth/me")
}

// ============= Users =============

export async function fetchUsers(options: {
  limitCount?: number
  search?: string
  startAfter?: string
  from?: string
  to?: string
  platform?: "ios" | "android"
  premium?: boolean
  contacted?: boolean
  churned?: boolean
  inactive?: boolean
}, requestOptions?: RequestOptions): Promise<{ data: any[]; hasMore: boolean; lastCreatedAt?: string }> {
  const result = await apiFetch<any>(
    "/api/users",
    {
      limit: options.limitCount?.toString(),
      search: options.search,
      startAfter: options.startAfter,
      from: options.from,
      to: options.to,
      platform: options.platform,
      premium: options.premium === undefined ? undefined : String(options.premium),
      contacted: options.contacted === undefined ? undefined : String(options.contacted),
      churned: options.churned ? "true" : undefined,
      inactive: options.inactive ? "true" : undefined,
    },
    requestOptions,
  )
  return {
    data: (result.data || []).map((u: any) => ({
      ...u,
      createdAt: u.createdAt ? new Date(u.createdAt) : new Date(),
      metadata: u.metadata
        ? reviveDates(u.metadata, ["lastLoginAt", "lastLoginDate", "accountCreatedDate"])
        : u.metadata,
    })),
    hasMore: result.hasMore,
    lastCreatedAt: result.lastCreatedAt,
  }
}

export async function fetchUserById(userId: string) {
  const result = await apiFetch<any>(`/api/users/${userId}`)
  return result.data
}

// ============= Admin outreach (relances) =============

function reviveSummary(raw: any): UserContactSummary | null {
  if (!raw) return null
  return { ...raw, lastContactedAt: new Date(raw.lastContactedAt) }
}

function reviveEntry(raw: any): ContactEntry {
  return { ...raw, contactedAt: new Date(raw.contactedAt), createdAt: new Date(raw.createdAt) }
}

export async function fetchContactsForUsers(
  userIds: string[],
): Promise<Record<string, UserContactSummary | null>> {
  if (userIds.length === 0) return {}
  const result = await apiFetch<{ data: Record<string, any> }>("/api/users/contacts", {
    userIds: userIds.join(","),
  })
  return Object.fromEntries(
    Object.entries(result.data || {}).map(([id, raw]) => [id, reviveSummary(raw)]),
  )
}

export async function fetchUserContacts(
  userId: string,
): Promise<{ data: ContactEntry[]; error: string | null }> {
  const result = await apiFetch<{ data: any[]; error: string | null }>(
    `/api/users/${userId}/contacts`,
  )
  return { data: (result.data || []).map(reviveEntry), error: result.error ?? null }
}

export async function addUserContact(
  userId: string,
  input: { channel: ContactChannel; note: string; contactedAt?: string },
): Promise<{ entry: ContactEntry; summary: UserContactSummary }> {
  const result = await apiPost<{ data: { entry: any; summary: any } }>(
    `/api/users/${userId}/contacts`,
    input,
  )
  return {
    entry: reviveEntry(result.data.entry),
    summary: reviveSummary(result.data.summary)!,
  }
}

export async function deleteUserContact(
  userId: string,
  entryId: string,
): Promise<{ summary: UserContactSummary | null }> {
  const result = await apiDelete<{ data: { summary: any } }>(
    `/api/users/${userId}/contacts/${entryId}`,
  )
  return { summary: reviveSummary(result.data.summary) }
}

export interface ConversationInsights {
  summary: string
  bestConversation: { conversationId: string; userId: string; reason: string } | null
  // Unit = conversation (a userId may repeat); deduped by conversationId, ≤ 30.
  interestingConversations: { conversationId: string; userId: string; reason: string }[]
  meta: {
    conversationsAnalyzed: number
    onboardingExcluded: number
    truncated: boolean
    hallucinationsFiltered: number
  }
}

// Cached server-side for the day: `generatedAt` dates the analysis shown;
// `fresh` ("Régénérer") runs a new one.
export async function generateConversationInsights(
  requestOptions?: RequestOptions,
): Promise<ConversationInsights & { generatedAt: Date }> {
  const result = await apiPost<{ data: ConversationInsights; generatedAt: string }>(
    "/api/users/conversation-insights",
    {},
    requestOptions,
  )
  return { ...result.data, generatedAt: new Date(result.generatedAt) }
}

export interface Citation {
  conversationId: string
  messageId: string
  userId: string
  snippet: string
  reason: string
}

export interface AskResult {
  answer: string
  // Each citation has been verified server-side against the analyzed corpus, so
  // its (conversationId, messageId) deep-link always points to a real message.
  citations: Citation[]
  meta: {
    conversationsAnalyzed: number
    onboardingExcluded: number
    truncated: boolean
    hallucinationsFiltered: number
  }
}

export async function askConversations(question: string): Promise<AskResult> {
  const result = await apiPost<{ data: AskResult }>("/api/conversations/ask", { question })
  return result.data
}

// 👍/👎 left by users on the assistant's chat answers.
export async function fetchChatFeedback(): Promise<ChatFeedbackStats> {
  const result = await apiFetch<{ data: ChatFeedbackStats }>("/api/chats/feedback")
  return result.data
}

export type { RevenueAgentResult }

export async function askRevenueAgent(
  messages: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<RevenueAgentResult> {
  const result = await apiPost<{ data: RevenueAgentResult }>("/api/revenue-agent", { messages })
  return result.data
}

export type { DeepProgress, DeepReport }

/**
 * Deep analysis: reads the NDJSON stream, reporting progress until the report
 * arrives. A report already produced today for the same question comes back at
 * once with its `cachedAt`; `fresh` forces a new run.
 */
export async function runDeepAnalysis(
  question: string | null,
  onProgress: (p: DeepProgress) => void,
  requestOptions?: RequestOptions,
): Promise<{ report: DeepReport; cachedAt: Date | null }> {
  const response = await apiRequest(
    "/api/revenue-agent/deep",
    undefined,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(question ? { question } : {}),
    },
    requestOptions,
  )
  if (!response.body) throw new Error("Analyse interrompue avant la fin.")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      if (event.type === "progress") onProgress(event as DeepProgress)
      else if (event.type === "result") {
        return { report: event.data as DeepReport, cachedAt: event.cachedAt ? new Date(event.cachedAt) : null }
      } else if (event.type === "error") throw new Error(event.error)
    }
  }
  throw new Error("Analyse interrompue avant la fin.")
}

// ── Saved history (Ask + campaign simulator) ────────────────────────────────

function reviveAskHistory(raw: any): AskHistoryEntry {
  return { ...raw, createdAt: new Date(raw.createdAt) }
}

export async function fetchAskHistory(): Promise<{ data: AskHistoryEntry[]; error: string | null }> {
  const result = await apiFetch<{ data: any[]; error: string | null }>("/api/history/ask")
  return { data: (result.data || []).map(reviveAskHistory), error: result.error ?? null }
}

export async function addAskHistory(input: {
  question: string
  answer: string
  citations: AskCitation[]
  meta: AskMeta
}): Promise<AskHistoryEntry> {
  const result = await apiPost<{ data: any }>("/api/history/ask", input)
  return reviveAskHistory(result.data)
}

export async function deleteAskHistory(id: string): Promise<void> {
  await apiDelete<{ data: { id: string } }>(`/api/history/ask/${id}`)
}

function reviveCampaignHistory(raw: any): CampaignHistoryEntry {
  return { ...raw, createdAt: new Date(raw.createdAt) }
}

export async function fetchCampaignHistory(): Promise<{
  data: CampaignHistoryEntry[]
  error: string | null
}> {
  const result = await apiFetch<{ data: any[]; error: string | null }>("/api/history/campaign")
  return { data: (result.data || []).map(reviveCampaignHistory), error: result.error ?? null }
}

export async function addCampaignHistory(input: {
  influencerName: string
  platform: string
  inputs: CampaignHistoryInputs
  results: CampaignHistoryResults
}): Promise<CampaignHistoryEntry> {
  const result = await apiPost<{ data: any }>("/api/history/campaign", input)
  return reviveCampaignHistory(result.data)
}

export async function deleteCampaignHistory(id: string): Promise<void> {
  await apiDelete<{ data: { id: string } }>(`/api/history/campaign/${id}`)
}

export async function fetchTotalUserCount(): Promise<number> {
  const result = await apiFetch<{ count: number }>("/api/users/count")
  return result.count
}

export async function fetchActivityMetrics(opts: {
  from: string
  to: string
}): Promise<{ avgDau: number; wau: number; mau: number; stickiness: number }> {
  const result = await apiFetch<{ data: { avgDau: number; wau: number; mau: number; stickiness: number } }>(
    "/api/metrics/activity",
    { from: opts.from, to: opts.to },
  )
  return result.data
}

export async function fetchAvgAge(): Promise<{ avgAge: number; sampleSize: number }> {
  const result = await apiFetch<{ data: { avgAge: number; sampleSize: number } }>("/api/metrics/avg-age")
  return result.data
}

export async function fetchOnboardingAnalytics(): Promise<OnboardingAnalytics> {
  const result = await apiFetch<{ data: OnboardingAnalytics }>("/api/metrics/onboarding")
  return result.data
}

// Onboarding journeys started between two Europe/Paris days (yyyy-MM-dd, inclusive).
export async function fetchOnboardingJournal(from: string, to: string): Promise<OnboardingDataset> {
  const result = await apiFetch<{ data: OnboardingDataset }>("/api/onboarding/journal", { from, to })
  return result.data
}

export async function fetchAcquisitionMetrics(opts: {
  from: string
  to: string
}): Promise<AcquisitionMetrics> {
  const result = await apiFetch<{ data: AcquisitionMetrics }>("/api/metrics/acquisition", {
    from: opts.from,
    to: opts.to,
  })
  return result.data
}

export async function fetchPremiumAcquisitionMetrics(): Promise<PremiumAcquisitionMetrics> {
  const result = await apiFetch<{ data: PremiumAcquisitionMetrics }>(
    "/api/metrics/acquisition-premium",
  )
  return result.data
}

export async function fetchActiveUsersByVersion(opts: {
  from: string
  to: string
}): Promise<ActiveUsersByVersion> {
  const result = await apiFetch<{ data: ActiveUsersByVersion }>(
    "/api/metrics/active-users-by-version",
    { from: opts.from, to: opts.to },
  )
  return result.data
}

export async function fetchDailySignups(opts: {
  from: string
  to: string
}): Promise<Array<{ date: string; count: number }>> {
  const result = await apiFetch<{ data: Array<{ date: string; count: number }> }>(
    "/api/metrics/daily-signups",
    { from: opts.from, to: opts.to },
  )
  return result.data
}

export async function fetchMonthlySignups(): Promise<Array<{ month: string; count: number }>> {
  const result = await apiFetch<{ data: Array<{ month: string; count: number }> }>(
    "/api/metrics/monthly-signups",
  )
  return result.data
}

export interface Ga4ActivityMetricsResponse {
  active1Day: number
  active7Day: number
  active28Day: number
  stickiness: number
  asOfDate: string
}

// Returns null when GA4 is unavailable (not configured, missing permissions,
// API not enabled). The caller can then fall back to legacy metrics.
export async function fetchGa4ActivityMetrics(): Promise<Ga4ActivityMetricsResponse | null> {
  try {
    const result = await apiFetch<{ data: Ga4ActivityMetricsResponse }>("/api/metrics/ga4-activity")
    return result.data
  } catch {
    return null
  }
}

export interface Ga4DailyActivityRow {
  date: string
  dau: number
  // Rolling 7-day active users as of that day (GA4 active7DayUsers)
  wau: number
  sessions: number
  newUsers: number
}

export async function fetchGa4DailyActivity(opts: {
  from: string
  to: string
}): Promise<Ga4DailyActivityRow[] | null> {
  try {
    const result = await apiFetch<{ data: Ga4DailyActivityRow[] }>("/api/metrics/ga4-daily", {
      from: opts.from,
      to: opts.to,
    })
    return result.data
  } catch {
    return null
  }
}

function reviveDates<T extends Record<string, any>>(obj: T, keys: string[]): T {
  const out: any = { ...obj }
  for (const key of keys) {
    if (out[key]) out[key] = new Date(out[key])
  }
  return out
}

export interface UserFullProfile {
  user: any
  raw: { userDoc: Record<string, unknown> | null }
  sections: {
    trackingEntries: { data: any[]; error: string | null }
    trackingSessions: { data: any[]; error: string | null }
    conversations: { data: any[]; error: string | null }
    photos: { data: any[]; error: string | null }
    appEvents: { data: any[]; error: string | null }
    bubbleEvents: { data: any[]; error: string | null }
    routines: { data: any[]; error: string | null }
    foodTrials: { data: any[]; error: string | null }
    lastActivity: { data: { timestamp: Date; type: string; description: string } | null; error: string | null }
  }
}

export async function fetchUserFullProfile(userId: string): Promise<UserFullProfile> {
  const result = await apiFetch<any>(`/api/users/${userId}/full`)
  const d = result.data

  const user = d.user
    ? reviveDates(d.user, ["createdAt", "updatedAt", "onboardingCompletedAt"])
    : d.user
  if (user?.metadata) {
    user.metadata = reviveDates(user.metadata, [
      "lastLoginAt",
      "lastLoginDate",
      "accountCreatedDate",
    ])
  }

  const wrap = (section: any, dateKeys: string[]) => ({
    data: (section?.data || []).map((row: any) => reviveDates(row, dateKeys)),
    error: section?.error ?? null,
  })

  return {
    user,
    raw: { userDoc: d.raw?.userDoc ?? null },
    sections: {
      trackingEntries: wrap(d.sections?.trackingEntries, ["createdAt", "updatedAt"]),
      trackingSessions: wrap(d.sections?.trackingSessions, [
        "startedAt",
        "completedAt",
        "createdAt",
      ]),
      conversations: wrap(d.sections?.conversations, [
        "createdAt",
        "updatedAt",
        "startedAt",
        "lastMessageAt",
      ]),
      photos: wrap(d.sections?.photos, ["timestamp", "createdAt"]),
      appEvents: wrap(d.sections?.appEvents, ["createdAt"]),
      bubbleEvents: wrap(d.sections?.bubbleEvents, ["createdAt"]),
      routines: wrap(d.sections?.routines, ["createdAt", "updatedAt", "lastUsed"]),
      foodTrials: wrap(d.sections?.foodTrials, ["createdAt", "startedAt", "endedAt", "updatedAt"]),
      lastActivity: {
        data: d.sections?.lastActivity?.data
          ? {
              ...d.sections.lastActivity.data,
              timestamp: new Date(d.sections.lastActivity.data.timestamp),
            }
          : null,
        error: d.sections?.lastActivity?.error ?? null,
      },
    },
  }
}

// ============= User activities =============

export async function fetchLastActivitiesForUsers(
  userIds: string[],
): Promise<Record<string, { timestamp: Date; type: string; description: string } | null>> {
  if (userIds.length === 0) return {}
  const result = await apiFetch<any>("/api/users/activities", {
    userIds: userIds.join(","),
  })
  const data: Record<string, any> = {}
  for (const [key, value] of Object.entries(result.data)) {
    if (value && (value as any).timestamp) {
      data[key] = { ...(value as any), timestamp: new Date((value as any).timestamp) }
    } else {
      data[key] = null
    }
  }
  return data
}

export async function fetchUserDailySessionTimes(
  userIds: string[],
): Promise<Record<string, { avgDailyTimeMinutes: number; totalSessions: number }>> {
  if (userIds.length === 0) return {}
  const result = await apiFetch<any>("/api/users/sessions", {
    userIds: userIds.join(","),
  })
  return result.data
}

// ============= User chats =============

export async function checkUserHasChats(userId: string): Promise<boolean> {
  const result = await apiFetch<any>("/api/users/chats", {
    userId,
    mode: "check",
  })
  return result.data
}

export async function fetchUserChatSessions(userId: string) {
  const result = await apiFetch<any>("/api/users/chats", {
    userId,
    mode: "sessions",
  })
  // Convert date strings back to Date objects
  return (result.data || []).map((session: any) => ({
    ...session,
    createdAt: session.createdAt ? new Date(session.createdAt) : new Date(),
    updatedAt: session.updatedAt ? new Date(session.updatedAt) : new Date(),
    startedAt: session.startedAt ? new Date(session.startedAt) : undefined,
    lastMessageAt: session.lastMessageAt ? new Date(session.lastMessageAt) : undefined,
  }))
}

export async function fetchChatSessionMessages(conversationId: string) {
  const result = await apiFetch<any>("/api/users/chats", {
    userId: "_", // not used in messages mode
    mode: "messages",
    conversationId,
  })
  return (result.data || []).map((msg: any) => ({
    ...msg,
    createdAt: msg.createdAt ? new Date(msg.createdAt) : new Date(),
  }))
}

// ============= Sessions & Activity =============

export async function fetchSessionsForActivity(from: string, to: string) {
  const result = await apiFetch<any>("/api/sessions", { from, to })
  return (result.data || []).map((s: any) => ({
    ...s,
    startedAt: s.startedAt ? new Date(s.startedAt) : new Date(),
  }))
}

// ============= Conversations =============

export async function fetchConversations(options: {
  from?: string
  to?: string
  limitCount?: number
}): Promise<{ data: any[]; hasMore: boolean }> {
  const result = await apiFetch<any>("/api/chats", {
    from: options.from,
    to: options.to,
    limit: options.limitCount?.toString(),
    mode: "list",
  })
  return {
    data: (result.data || []).map((c: any) => ({
      ...c,
      createdAt: c.createdAt ? new Date(c.createdAt) : new Date(),
      updatedAt: c.updatedAt ? new Date(c.updatedAt) : new Date(),
    })),
    hasMore: result.hasMore,
  }
}

export async function fetchChatConversations(dateRange?: { from?: string; to?: string }) {
  const result = await apiFetch<any>("/api/chats", {
    from: dateRange?.from,
    to: dateRange?.to,
    mode: "analytics",
  })
  return {
    conversations: (result.data || []).map((c: any) => ({
      ...c,
      createdAt: c.createdAt ? new Date(c.createdAt) : new Date(),
      updatedAt: c.updatedAt ? new Date(c.updatedAt) : new Date(),
    })),
    totalMessages: result.totalMessages || 0,
  }
}

export async function fetchConversationData(conversationId: string) {
  const result = await apiFetch<any>(`/api/chats/${conversationId}/messages`)
  const conversation = result.conversation
    ? {
        ...result.conversation,
        createdAt: new Date(result.conversation.createdAt),
        updatedAt: new Date(result.conversation.updatedAt),
      }
    : null
  const messages = (result.messages || []).map((msg: any) => ({
    ...msg,
    createdAt: msg.createdAt ? new Date(msg.createdAt) : new Date(),
  }))
  return { conversation, messages }
}

// ============= Events =============

export async function fetchAppEvents(options: {
  from: string
  to: string
  name?: string
  platform?: string
  version?: string
  limitCount?: number
}): Promise<{ data: any[]; hasMore: boolean }> {
  const result = await apiFetch<any>("/api/events/app", {
    from: options.from,
    to: options.to,
    name: options.name,
    platform: options.platform,
    version: options.version,
    limit: options.limitCount?.toString(),
  })
  return {
    data: (result.data || []).map((e: any) => ({
      ...e,
      createdAt: e.createdAt ? new Date(e.createdAt) : new Date(),
    })),
    hasMore: result.hasMore,
  }
}

export async function fetchBubbleEvents(options: {
  from: string
  to: string
  event?: string
  screen?: string
  limitCount?: number
}): Promise<{ data: any[]; hasMore: boolean }> {
  const result = await apiFetch<any>("/api/events/bubbles", {
    from: options.from,
    to: options.to,
    event: options.event,
    screen: options.screen,
    limit: options.limitCount?.toString(),
  })
  return {
    data: (result.data || []).map((e: any) => ({
      ...e,
      createdAt: e.createdAt ? new Date(e.createdAt) : new Date(),
    })),
    hasMore: result.hasMore,
  }
}

// ============= Tracking =============

export async function fetchTrackingMetrics(dateRange: { from: string; to: string }) {
  const result = await apiFetch<any>("/api/tracking", {
    from: dateRange.from,
    to: dateRange.to,
    mode: "metrics",
  })
  return result.data
}

export async function fetchTrackingEntries(options: {
  from: string
  to: string
  userId?: string
  limitCount?: number
}): Promise<{ data: any[]; hasMore: boolean }> {
  const result = await apiFetch<any>("/api/tracking", {
    from: options.from,
    to: options.to,
    mode: "entries",
    userId: options.userId,
    limit: options.limitCount?.toString(),
  })
  return {
    data: (result.data || []).map((e: any) => ({
      ...e,
      createdAt: e.createdAt ? new Date(e.createdAt) : new Date(),
      updatedAt: e.updatedAt ? new Date(e.updatedAt) : new Date(),
    })),
    hasMore: result.hasMore,
  }
}

// ============= Photos =============

export async function fetchPhotos(from?: string, to?: string, requestOptions?: RequestOptions) {
  const result = await apiFetch<any>("/api/photos", { from, to }, requestOptions)
  return (result.data || []).map((p: any) => ({
    ...p,
    timestamp: p.timestamp ? new Date(p.timestamp) : new Date(),
  }))
}

export async function fetchPhotoCount(
  options?: {
    from?: string
    to?: string
    time?: "morning" | "evening"
    bloated?: boolean
  },
  requestOptions?: RequestOptions,
): Promise<number> {
  const result = await apiFetch<{ count: number }>(
    "/api/photos/count",
    {
      from: options?.from,
      to: options?.to,
      time: options?.time,
      bloated: options?.bloated === undefined ? undefined : String(options.bloated),
    },
    requestOptions,
  )
  return result.count
}

// ============= Retention =============

export interface RetentionCurvePoint {
  week: number
  retentionPct: number
  retainedCount: number
}

export interface RetentionCurveResult {
  curve: RetentionCurvePoint[]
  cohortSize: number
  periodStart: string
  periodEnd: string
  error?: string
}

export async function calculateRetentionCurve(
  cohortStart: string,
  cohortEnd: string,
  maxWeeks?: number,
  requestOptions?: RequestOptions,
): Promise<RetentionCurveResult> {
  const result = await apiFetch<{ data: RetentionCurveResult }>(
    "/api/retention",
    { cohortStart, cohortEnd, maxWeeks: maxWeeks?.toString() },
    requestOptions,
  )
  return result.data
}

// ============= Event date helpers =============

function mapEventDates(events: any[]): any[] {
  return (events || []).map((e: any) => ({
    ...e,
    createdAt: e.createdAt ? new Date(e.createdAt) : new Date(),
  }))
}

// ============= Tracking Behavior Events =============

export async function fetchTrackingBehaviorEvents(from: string, to: string): Promise<{
  started: any[]
  sectionSaved: any[]
  completed: any[]
}> {
  const result = await apiFetch<any>("/api/events/tracking-behavior", { from, to })
  return {
    started: mapEventDates(result.started),
    sectionSaved: mapEventDates(result.sectionSaved),
    completed: mapEventDates(result.completed),
  }
}

// ============= Endora AI Events =============

export async function fetchEndoraEvents(from: string, to: string): Promise<{
  sent: any[]
  received: any[]
  failed: any[]
  screenOpened: any[]
  conversationStarted: any[]
  limitReached: any[]
}> {
  const result = await apiFetch<any>("/api/events/endora", { from, to })
  return {
    sent: mapEventDates(result.sent),
    received: mapEventDates(result.received),
    failed: mapEventDates(result.failed),
    screenOpened: mapEventDates(result.screenOpened),
    conversationStarted: mapEventDates(result.conversationStarted),
    limitReached: mapEventDates(result.limitReached),
  }
}

// ============= Meal AI Events =============

export async function fetchMealAiEvents(from: string, to: string): Promise<{
  started: any[]
  completed: any[]
}> {
  const result = await apiFetch<any>("/api/events/meal-ai", { from, to })
  return {
    started: mapEventDates(result.started),
    completed: mapEventDates(result.completed),
  }
}

// ============= Routines =============

export async function fetchRoutines(from: string, to: string) {
  const result = await apiFetch<any>("/api/routines", { from, to })
  return (result.data || []).map((r: any) => ({
    ...r,
    createdAt: r.createdAt ? new Date(r.createdAt) : new Date(),
    lastUsed: r.lastUsed ? new Date(r.lastUsed) : undefined,
  }))
}

// ============= RevenueCat =============

export async function fetchRevenueCatMetrics(month?: string): Promise<RevenueCatMetricsSummary> {
  return apiFetch<RevenueCatMetricsSummary>("/api/revenuecat/metrics", { month })
}

export async function fetchActiveSubscriptionsByPlan(): Promise<ActiveSubscriptionsByPlan> {
  return apiFetch<ActiveSubscriptionsByPlan>("/api/revenuecat/subscriptions")
}

// ============= Finance =============

export async function fetchFinanceForecast(): Promise<FinanceForecast> {
  return apiFetch<FinanceForecast>("/api/finance/forecast")
}
