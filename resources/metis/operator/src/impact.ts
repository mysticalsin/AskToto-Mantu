/**
 * ExCom Value, Cost & Change Management analytics engine (`#impact`, `GET /v1/admin/impact.json`).
 *
 * Hard privacy & honesty invariants:
 *  - ZERO message content: never reads, returns, or renders `prompt_cipher`, `prompt_iv`,
 *    `preview`, or raw event `detail` text. Only counts, timestamps, token meters, closed
 *    taxonomy labels (`question_type`), outcomes, ratings, and CRM delivery statuses.
 *  - Dual privacy boundary: `mode = 'change'` includes named adoption rows for enablement;
 *    `mode = 'excom'` strips all individual user PII (`users: []`, `privacyMode: 'excom-aggregated'`).
 *  - Honest zero vs null: unconfigured rates (`hourlyRate`, `replacedToolMonthlyPerSeat`) stay null;
 *    unpriced/unmetered asks never silently become 0.00.
 *  - Explicit FX conversion: USD AI provider spend converts to reporting currency (default EUR)
 *    via `usdToCurrencyRate` before computing Net Value, ROI Multiple, and per-BU economics.
 *  - Active usage vs passive heartbeat: `activeInWindow` (and DAU/WAU/MAU) counts real product
 *    activity (asks, recaps/sessions with recaps or asks, dictation/voice actions, CRM sends),
 *    while `seenInWindow` tracks passive heartbeats / installs separately.
 *  - Synthetic seats (`usage-*`, `usage-import`) are excluded via `isRealSeat`.
 */
import {
  estimateCacheCost,
  estimateListPrice,
  type AskLogLine
} from '../../src/shared/operator'
import { aggregateQuestionTypes, type QuestionTypeMix } from '../../src/shared/question-type'
import { DEFAULT_TIME_SAVED_ASSUMPTIONS, perMeetingSaved, timeSavedFromMeetings } from '../../src/shared/time-saved'
import { normalizeCrmRow, type CrmSendRow } from './crm'
import { isApprovedSeat, issuedLicenseActive, isRealSeat, parseLicenseId } from './fleet'
import { resolveSeatGroup } from './groups-resolve'
import { looksLikeSecret } from './redact'
import { defaultFxRate } from './routes/settings-store'
import type {
  AskRow,
  AskSummaryBucketRow,
  EventRow,
  GroupMemberRow,
  GroupRow,
  IssuedLicenseRow,
  OperatorStore,
  PulseRow,
  SeatRow,
  SessionRow,
  VaultKeyMeta
} from './store'

export type ImpactWindowDays = 7 | 30 | 90 | 'all'
export type ImpactPrivacyMode = 'change' | 'excom'

export type AdoptionStage =
  | 'champion'
  | 'habitual'
  | 'activated'
  | 'installed'
  | 'dormant'
  | 'invited'

export type RagStatus = 'green' | 'amber' | 'red'

export interface ImpactValueSettings {
  hourlyRate: number | null
  currency: string
  usdToCurrencyRate?: number | null
  replacedToolName: string | null
  replacedToolMonthlyPerSeat: number | null
  targetAdoptionPct?: number | null
  targetHabitualPct?: number | null
  dormantThresholdDays?: number | null
}

export interface ImpactDailyPoint {
  dayTs: number
  label: string
  activeUsers: number
  messages: number
  recaps: number
  spendUsd: number
  spendInCurrency: number
}

export interface ImpactFunnelStage {
  id: 'provisioned' | 'installed' | 'activated' | 'habitual' | 'champion'
  label: string
  count: number
  pctOfProvisioned: number | null
  stepConversionPct: number | null
  description: string
}

export interface ImpactCohortRow {
  weekStartTs: number
  weekLabel: string
  size: number
  /** Percentage of cohort active in W0, W+1, W+2, W+3, W+4; null when that week is in the future. */
  retentionPct: (number | null)[]
}

export interface ImpactProviderRow {
  provider: string
  model: string
  messages: number
  reportedTokens: number | null
  cacheHitPct: number | null
  spendUsd: number | null
  spendInCurrency: number | null
  costPerMessageUsd: number | null
  costPerMessageInCurrency: number | null
  cacheSavedUsd: number | null
  cacheSavedInCurrency: number | null
  funded: boolean
}

export interface ImpactGroupRow {
  groupId: string
  groupName: string
  tier: string
  provisioned: number
  installed: number
  seenUsers: number
  activeUsers: number
  adoptionPct: number | null
  deltaAdoptionPts: number | null
  rag: RagStatus
  habitualUsers: number
  habitualPct: number | null
  champions: number
  messages: number
  messagesPerActiveUser: number | null
  recaps: number
  crmLanded: number
  hoursSaved: number
  monetizedValue: number
  dormantLicensedSeats: number
  spendUsd: number | null
  spendInCurrency: number | null
  costPerActiveUserUsd: number | null
  costPerActiveUserInCurrency: number | null
}

export interface ImpactCountryRow {
  country: string
  installed: number
  activeUsers: number
  adoptionPct: number | null
  messages: number
  recaps: number
  hoursSaved: number
  spendUsd: number | null
  spendInCurrency: number | null
  costPerActiveUserUsd: number | null
  costPerActiveUserInCurrency: number | null
}

export interface ImpactVersionRow {
  version: string
  seats: number
  activeUsers: number
  messages: number
  osList: string[]
  isLatest: boolean
}

export interface ImpactOsRow {
  os: string
  seats: number
  activeUsers: number
  messages: number
  medianLatencyMs: number | null
}

export interface ImpactFleetSummary {
  totalInstalledSeats: number
  latestVersion: string | null
  onLatestSeats: number
  outdatedSeats: number
  versions: ImpactVersionRow[]
  osMix: ImpactOsRow[]
}

export interface ImpactUserRow {
  /** Stable anonymous-safe key used for client sorting/filtering (never raw secret). */
  userKey: string
  displayName: string
  email: string | null
  hostname: string | null
  groupName: string
  tier: string
  country: string | null
  os: string | null
  appVersion: string | null
  stage: AdoptionStage
  devices: number
  licensed: boolean
  messages7d: number
  messagesWindow: number
  activeDaysWindow: number
  activeDays14d: number
  recapsWindow: number
  crmSuccessWindow: number
  spendUsd: number | null
  spendInCurrency: number | null
  lastActiveTs: number | null
  lastSeenTs: number | null
  firstSeenTs: number | null
  nextAction: string
}

export interface ImpactNarrativeAction {
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  filterBu?: string
}

export interface ImpactNarrative {
  verdict: string
  whatChanged: string[]
  actionsNeeded: ImpactNarrativeAction[]
}

export interface ImpactTargets {
  adoptionPct: number
  habitualPct: number
  dormantThresholdDays: number
  adoptionProgressPct: number
  habitualProgressPct: number
}

export interface ImpactLicenseWasteGroup {
  group: string
  dormantCount: number
  monthlyWaste: number
}

export interface ImpactLicenseWaste {
  dormantLicensedSeats: number
  dormantThresholdDays: number
  estimatedMonthlyWaste: number
  currency: string
  byGroup: ImpactLicenseWasteGroup[]
}

export interface ImpactDataCoverage {
  eventsRetentionDays: number
  asksRetentionDays: number
  pulsesRetentionDays: number
  truncated: boolean
  truncatedSources: string[]
  totalAsksCounted: number
}

export interface ImpactReport {
  generatedAt: number
  windowDays: ImpactWindowDays
  privacyMode: 'change-management' | 'excom-aggregated'
  zeroContentGuaranteed: true
  summary: {
    headline: string
    subline: string
    topBottleneck: string | null
  }
  narrative: ImpactNarrative
  targets: ImpactTargets
  licenseWaste: ImpactLicenseWaste
  dataCoverage: ImpactDataCoverage
  adoption: {
    provisionedUsers: number
    installedUsers: number
    licensedUsers: number
    seenInWindow: number
    dau: number
    wau: number
    mau: number
    activeInWindow: number
    priorWindowActive: number
    activeDeltaPct: number | null
    dauMauStickinessPct: number | null
    wauMauStickinessPct: number | null
    adoptionRatePct: number | null
    habitualUsers: number
    champions: number
    needsEnablement: number
    atRiskDormant: number
    invitedNotInstalled: number
    funnel: ImpactFunnelStage[]
    cohorts: ImpactCohortRow[]
  }
  usage: {
    messagesWindow: number
    messagesPriorWindow: number
    messagesDeltaPct: number | null
    messages7d: number
    messagesPerActiveUser: number | null
    avgMessagesPerDay: number
    recapsWindow: number
    crmAttemptedWindow: number
    crmSuccessWindow: number
    crmSuccessRatePct: number | null
    sessionsWindow: number
    avgSessionMin: number | null
    modeMix: { label: string; count: number; sharePct: number }[]
    questionTypes: QuestionTypeMix
    quality: {
      answerSuccessPct: number | null
      positiveRatingPct: number | null
      ratedCount: number
      medianTotalMs: number | null
      medianTtftMs: number | null
    }
    daily: ImpactDailyPoint[]
  }
  cost: {
    currency: string
    fxRateUsed: number
    totalSpendUsd: number | null
    spendInCurrency: number | null
    priorSpendUsd: number | null
    priorSpendInCurrency: number | null
    spendDeltaPct: number | null
    costPerActiveUserUsd: number | null
    costPerActiveUserInCurrency: number | null
    costPerMessageUsd: number | null
    costPerMessageInCurrency: number | null
    cacheHitPct: number | null
    cacheSavedUsd: number | null
    cacheSavedInCurrency: number | null
    totalTokensReported: number | null
    asksWithTokens: number
    asksMissingTokens: number
    meteringCoveragePct: number | null
    cliZeroCostAsks: number
    fundedCloudAsks: number
    cliZeroCostSharePct: number | null
    byProvider: ImpactProviderRow[]
  }
  value: {
    currency: string
    fxRateUsed: number
    spendInCurrency: number | null
    hourlyRate: number | null
    replacedToolName: string | null
    replacedToolMonthlyPerSeat: number | null
    licensedActiveUsers: number
    licenseDisplacementFormula: string | null
    savedMinutesWindow: number
    hoursSavedWindow: number
    annualizedHoursSaved: number
    perMeetingAvgMin: number
    productivityValueWindow: number | null
    annualizedProductivityValue: number | null
    licenseDisplacementWindow: number | null
    annualizedLicenseDisplacement: number | null
    totalValueWindow: number | null
    annualizedTotalValue: number | null
    netValueWindow: number | null
    roiMultiple: number | null
  }
  groups: ImpactGroupRow[]
  countries: ImpactCountryRow[]
  /** Aggregated city-level seat coordinates for Change Management mode; stripped (empty) in ExCom / Viewer mode so single-user city pins cannot deanonymize individuals. */
  mapDots: { country: string; city: string | null; lat: number; lon: number; count: number }[]
  /** Breakdown across all already-deployed desktop app versions and OS platforms (zero PII). */
  fleet: ImpactFleetSummary
  /** Empty in `excom` mode so zero individual PII leaves the server or renders on screen. */
  users: ImpactUserRow[]
}

export interface BuildImpactInput {
  now: number
  windowDays?: ImpactWindowDays
  mode?: ImpactPrivacyMode
  seats: SeatRow[]
  asks: AskRow[]
  pulses: PulseRow[]
  sessions: SessionRow[]
  events: EventRow[]
  crm: CrmSendRow[]
  issued: IssuedLicenseRow[]
  groups: GroupRow[]
  groupMembers: GroupMemberRow[]
  vault: VaultKeyMeta[]
  valueSettings: ImpactValueSettings
  /** Optional truncation metadata from `loadImpactData`. */
  coverageMeta?: {
    truncatedSources: string[]
    totalAsksInStore?: number
  }
}

export interface ImpactLoadedData {
  seats: SeatRow[]
  asks: AskRow[]
  pulses: PulseRow[]
  sessions: SessionRow[]
  events: EventRow[]
  crm: CrmSendRow[]
  issued: IssuedLicenseRow[]
  groups: GroupRow[]
  groupMembers: GroupMemberRow[]
  vault: VaultKeyMeta[]
  coverageMeta: {
    truncatedSources: string[]
    totalAsksInStore: number
  }
}

export interface DormantSeatCandidate {
  deviceId: string
  email: string | null
  hostname: string | null
  groupName: string
  lastActiveTs: number | null
  lastSeenTs: number
  daysInactive: number
  licenseJti: string | null
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const CLI_ASK_PROVIDERS = new Set(['claude-cli', 'codex-cli', 'local', 'apple-fm'])
const PRODUCT_EVENT_KINDS = new Set(['recap', 'listen', 'voice_action'])
const EVENTS_RETENTION_DAYS = 30
const ASKS_RETENTION_DAYS = 90
const PULSES_RETENTION_DAYS = 8

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

function pct(part: number, whole: number): number | null {
  if (whole <= 0) return null
  return round1((part / whole) * 100)
}

function deltaPct(curr: number, prev: number): number | null {
  if (prev <= 0) return null
  return round1(((curr - prev) / prev) * 100)
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/** Fast integer UTC day floor (avoids Date allocation in hot loops). */
function utcDayFloor(ts: number): number {
  return Math.floor(ts / DAY) * DAY
}

/** Fast integer UTC Monday floor (1970-01-01 was Thursday, offset 3 days from Monday). */
function utcWeekFloor(ts: number): number {
  const days = Math.floor(ts / DAY)
  const diffToMon = (((days + 3) % 7) + 7) % 7
  return (days - diffToMon) * DAY
}

function shortDate(ts: number): string {
  const d = new Date(ts)
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${m}-${day}`
}

function currencySymbol(currency: string): string {
  switch (currency) {
    case 'EUR':
      return '€'
    case 'GBP':
      return '£'
    case 'CAD':
      return 'C$'
    case 'CHF':
      return 'CHF '
    default:
      return '$'
  }
}

export function formatCurrencyAmount(amount: number, currency: string, decimals = 0): string {
  const sym = currencySymbol(currency)
  const abs = Math.abs(amount)
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })
  return amount < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`
}

function cleanIdentity(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || looksLikeSecret(trimmed)) return null
  return trimmed
}

function seatUserKey(seat: SeatRow): string {
  const verified = cleanIdentity(seat.sso_verified_email)?.toLowerCase()
  if (verified) return verified
  const sso = cleanIdentity(seat.sso_email)?.toLowerCase()
  if (sso) return sso
  return `device:${seat.device_id}`
}

function askTokenTotal(a: AskRow): number | null {
  if (a.input_tokens != null || a.output_tokens != null) {
    return (a.input_tokens ?? 0) + (a.output_tokens ?? 0)
  }
  if (a.cache_read != null || a.cache_write != null || a.cache_uncached != null) {
    return (a.cache_read ?? 0) + (a.cache_write ?? 0) + (a.cache_uncached ?? 0)
  }
  return null
}

function askCostEstimate(a: AskRow): { usd: number; savedUsd: number } | null {
  if (
    a.cache_read == null &&
    a.cache_write == null &&
    a.cache_uncached == null &&
    a.input_tokens == null &&
    a.output_tokens == null
  ) {
    return null
  }
  const cacheEst = estimateCacheCost(
    {
      cacheRead: a.cache_read ?? undefined,
      cacheWrite: a.cache_write ?? undefined,
      cacheUncached: a.cache_uncached ?? undefined,
      cacheStatus: (a.cache_status as AskLogLine['cacheStatus']) ?? undefined,
      cacheTtl: (a.cache_ttl as AskLogLine['cacheTtl']) ?? undefined,
      outputTokens: a.output_tokens ?? undefined
    },
    a.model || '',
    a.provider || undefined
  )
  if (cacheEst) return { usd: cacheEst.usd, savedUsd: Math.max(0, cacheEst.savedUsd) }
  const listEst = estimateListPrice(a.model || '', a.input_tokens, a.output_tokens, a.cache_read)
  if (listEst) return { usd: listEst.usd, savedUsd: 0 }
  return null
}

/** Extract only the numeric meeting duration (minutes) from a recap event. Never returns raw text. */
function recapDurationMin(e: EventRow): number {
  const raw = e.detail || ''
  const m = /(\d+)\s*(?:min|m)\b/i.exec(raw)
  const parsed = m ? Number(m[1]) : 30
  if (!Number.isFinite(parsed) || parsed <= 0) return 30
  return Math.min(240, parsed)
}

function nextActionForStage(stage: AdoptionStage, recaps: number, crm: number, messages: number): string {
  switch (stage) {
    case 'champion':
      return 'Nominate as peer coach and collect ExCom testimonial'
    case 'habitual':
      return recaps === 0
        ? 'Introduce meeting recap and CRM push workflow'
        : crm === 0
          ? 'Enable 1-click CRM push to multiply time saved'
          : 'Sustained habit; invite to champion guild'
    case 'activated':
      return messages < 3
        ? 'Run 15-min workflow coaching to build a regular habit'
        : 'Prompt weekly recap usage to lock in habit'
    case 'installed':
      return 'Installed without first Ask; send quick-start guide'
    case 'dormant':
      return 'Silent >7d; check friction and schedule 1:1 re-engagement'
    case 'invited':
      return 'License or group seat pending install; follow up on onboarding'
  }
}

function stageThresholds(windowDays: ImpactWindowDays, effectiveDays: number): {
  habitualDays: number
  habitualMsgs: number
  championDays: number
  championMsgs: number
  championWorkflows: number
  habitualDesc: string
  championDesc: string
} {
  if (windowDays === 7) {
    return {
      habitualDays: 2,
      habitualMsgs: 5,
      championDays: 4,
      championMsgs: 12,
      championWorkflows: 2,
      habitualDesc: 'Active 2+ days or 5+ messages in the last 7 days',
      championDesc: 'Active 4+ days in 7d with 12+ messages or 2+ recaps/CRM'
    }
  }
  if (windowDays === 30) {
    return {
      habitualDays: 3,
      habitualMsgs: 10,
      championDays: 5,
      championMsgs: 25,
      championWorkflows: 3,
      habitualDesc: 'Active 3+ days or 10+ messages in the last 30 days',
      championDesc: 'Active 5+ days in 30d with 25+ messages or 3+ recaps/CRM'
    }
  }
  if (windowDays === 90) {
    return {
      habitualDays: 8,
      habitualMsgs: 25,
      championDays: 15,
      championMsgs: 60,
      championWorkflows: 6,
      habitualDesc: 'Active 8+ days or 25+ messages in the last 90 days',
      championDesc: 'Active 15+ days in 90d with 60+ messages or 6+ recaps/CRM'
    }
  }
  const weeks = Math.max(1, effectiveDays / 7)
  const habitualDays = Math.max(3, Math.round(weeks * 0.75))
  const habitualMsgs = Math.max(10, Math.round(weeks * 2.5))
  const championDays = Math.max(5, Math.round(weeks * 1.25))
  const championMsgs = Math.max(25, Math.round(weeks * 6))
  const championWorkflows = Math.max(3, Math.round(weeks * 0.75))
  return {
    habitualDays,
    habitualMsgs,
    championDays,
    championMsgs,
    championWorkflows,
    habitualDesc: `Active ${habitualDays}+ days or ${habitualMsgs}+ messages across all time`,
    championDesc: `Active ${championDays}+ days with ${championMsgs}+ messages or ${championWorkflows}+ recaps/CRM`
  }
}

export function stripImpactForExcom(report: ImpactReport): ImpactReport {
  return {
    ...report,
    privacyMode: 'excom-aggregated',
    mapDots: [],
    users: []
  }
}

export function normalizeOsLabel(raw: string | null | undefined): string {
  const v = (raw || '').trim().toLowerCase()
  if (!v) return 'Unknown'
  if (v === 'darwin' || v === 'macos' || v === 'mac' || v.startsWith('mac')) return 'macOS'
  if (v === 'win' || v === 'win32' || v === 'windows' || v.startsWith('win')) return 'Windows'
  if (v === 'linux') return 'Linux'
  return v
}

export function normalizeWindowDays(raw: string | number | null | undefined): ImpactWindowDays {
  if (raw === 'all') return 'all'
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (n === 7) return 7
  if (n === 90) return 90
  return 30
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number(x))
  const pb = b.split('.').map((x) => Number(x))
  const aSem = pa.length >= 2 && pa.every((n) => Number.isFinite(n))
  const bSem = pb.length >= 2 && pb.every((n) => Number.isFinite(n))
  if (aSem && !bSem) return -1
  if (!aSem && bSem) return 1
  if (aSem && bSem) {
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pb[i] ?? 0) - (pa[i] ?? 0)
      if (diff !== 0) return diff
    }
  }
  return b.localeCompare(a)
}

export function buildImpactReport(input: BuildImpactInput): ImpactReport {
  const now = input.now
  const windowDays: ImpactWindowDays = input.windowDays ?? 30
  const mode: ImpactPrivacyMode = input.mode ?? 'change'
  const isAllTime = windowDays === 'all'
  const seats = input.seats.filter(isRealSeat)
  const earliestTs = seats.reduce<number>(
    (min, s) => (s.first_seen > 0 && s.first_seen < min ? s.first_seen : min),
    now - 90 * DAY
  )
  const effectiveDays = isAllTime ? Math.max(1, Math.min(365, Math.ceil((now - earliestTs) / DAY))) : windowDays
  const windowStart = isAllTime ? 0 : now - windowDays * DAY
  const priorStart = isAllTime ? -1 : windowStart - windowDays * DAY
  const day1Start = now - DAY
  const day7Start = now - 7 * DAY
  const day14Start = now - 14 * DAY
  const day30Start = now - 30 * DAY

  const currency = input.valueSettings.currency || 'EUR'
  const fxRateUsed =
    input.valueSettings.usdToCurrencyRate != null &&
    Number.isFinite(input.valueSettings.usdToCurrencyRate) &&
    input.valueSettings.usdToCurrencyRate > 0
      ? input.valueSettings.usdToCurrencyRate
      : defaultFxRate(currency)
  const targetAdoptionPct =
    input.valueSettings.targetAdoptionPct != null &&
    Number.isFinite(input.valueSettings.targetAdoptionPct) &&
    input.valueSettings.targetAdoptionPct >= 1 &&
    input.valueSettings.targetAdoptionPct <= 100
      ? Math.round(input.valueSettings.targetAdoptionPct)
      : 60
  const targetHabitualPct =
    input.valueSettings.targetHabitualPct != null &&
    Number.isFinite(input.valueSettings.targetHabitualPct) &&
    input.valueSettings.targetHabitualPct >= 1 &&
    input.valueSettings.targetHabitualPct <= 100
      ? Math.round(input.valueSettings.targetHabitualPct)
      : 30
  const dormantThresholdDays =
    input.valueSettings.dormantThresholdDays != null &&
    Number.isFinite(input.valueSettings.dormantThresholdDays) &&
    input.valueSettings.dormantThresholdDays >= 7 &&
    input.valueSettings.dormantThresholdDays <= 90
      ? Math.round(input.valueSettings.dormantThresholdDays)
      : 14

  const toCurrency2 = (usd: number | null): number | null => (usd == null ? null : round2(usd * fxRateUsed))
  const toCurrency4 = (usd: number | null): number | null => (usd == null ? null : round4(usd * fxRateUsed))

  const realDeviceIds = new Set(seats.map((s) => s.device_id))

  // Filter telemetry strictly to real seats (no usage-* synthetic records)
  const asksAll = input.asks.filter((a) => realDeviceIds.has(a.device_id))
  const pulsesAll = input.pulses.filter((p) => realDeviceIds.has(p.device_id))
  const sessionsAll = input.sessions.filter((s) => realDeviceIds.has(s.device_id))
  const eventsAll = input.events.filter((e) => !e.device_id || realDeviceIds.has(e.device_id))
  const crmAll = input.crm.map(normalizeCrmRow).filter((c) => realDeviceIds.has(c.device_id))

  const groupsById = new Map(input.groups.map((g) => [g.id, g]))
  const issuedByJti = new Map(input.issued.map((l) => [l.jti, l]))
  const activeIssued = input.issued.filter((l) => issuedLicenseActive(l, now))
  const activeJtiSet = new Set(activeIssued.map((l) => l.jti))

  // Member -> Group lookup (lowercase email or exact device id)
  const memberToGroup = new Map<string, GroupRow>()
  for (const gm of input.groupMembers) {
    const grp = groupsById.get(gm.group_id)
    if (!grp) continue
    const key = gm.kind === 'email' ? gm.member.trim().toLowerCase() : gm.member.trim()
    if (key && !memberToGroup.has(key)) memberToGroup.set(key, grp)
  }

  function resolveGroupForSeat(seat: SeatRow): { groupId: string; groupName: string; tier: string } {
    const jti = parseLicenseId(seat.license_jti)
    const lic = jti ? (issuedByJti.get(jti) ?? null) : null
    const viaLic = resolveSeatGroup(seat, lic, now)
    if (viaLic) {
      const g = groupsById.get(viaLic.groupId)
      return {
        groupId: viaLic.groupId,
        groupName: g?.name ?? viaLic.groupId,
        tier: viaLic.tier || g?.tier || 'metis'
      }
    }
    const email = (cleanIdentity(seat.sso_verified_email) || cleanIdentity(seat.sso_email))?.toLowerCase()
    const viaEmail = email ? memberToGroup.get(email) : undefined
    if (viaEmail) return { groupId: viaEmail.id, groupName: viaEmail.name, tier: viaEmail.tier }
    const viaDev = memberToGroup.get(seat.device_id)
    if (viaDev) return { groupId: viaDev.id, groupName: viaDev.name, tier: viaDev.tier }
    return { groupId: '__unassigned__', groupName: 'Unassigned', tier: 'standard' }
  }

  function seatIsLicensed(seat: SeatRow): boolean {
    if ((seat.approval || '').trim().toLowerCase() === 'revoked') return false
    if (isApprovedSeat(seat)) return true
    const jti = parseLicenseId(seat.license_jti)
    return Boolean(jti && activeJtiSet.has(jti))
  }

  // Canonical user registry (combines multi-device seats + invited-not-installed members/licenses)
  interface UserAcc {
    userKey: string
    displayName: string
    email: string | null
    hostname: string | null
    groupId: string
    groupName: string
    tier: string
    country: string | null
    os: string | null
    appVersion: string | null
    devices: Set<string>
    installed: boolean
    licensed: boolean
    firstSeenTs: number | null
    lastSeenTs: number | null
    lastActiveTs: number | null
    seenInWindow: boolean
    activeDaysWindow: Set<number>
    activeDays14d: Set<number>
    activeDaysPrior: Set<number>
    activeWeeks: Set<number>
    activeIn24h: boolean
    activeIn7d: boolean
    activeIn30d: boolean
    messages7d: number
    messagesWindow: number
    messagesEver: number
    recapsWindow: number
    sessionRecapsWindow: number
    recapsEver: number
    voiceActionsWindow: number
    voiceActionsEver: number
    savedMinutesWindow: number
    crmSuccessWindow: number
    spendUsd: number
    hasPricedSpend: boolean
  }

  const users = new Map<string, UserAcc>()
  const deviceToUserKey = new Map<string, string>()

  function getOrCreateUser(key: string, seed: Partial<UserAcc>): UserAcc {
    const existing = users.get(key)
    if (existing) return existing
    const created: UserAcc = {
      userKey: key,
      displayName: seed.displayName || key,
      email: seed.email ?? null,
      hostname: seed.hostname ?? null,
      groupId: seed.groupId ?? '__unassigned__',
      groupName: seed.groupName ?? 'Unassigned',
      tier: seed.tier ?? 'standard',
      country: seed.country ?? null,
      os: seed.os ?? null,
      appVersion: seed.appVersion ?? null,
      devices: new Set<string>(),
      installed: seed.installed ?? false,
      licensed: seed.licensed ?? false,
      firstSeenTs: seed.firstSeenTs ?? null,
      lastSeenTs: seed.lastSeenTs ?? null,
      lastActiveTs: seed.lastActiveTs ?? null,
      seenInWindow: false,
      activeDaysWindow: new Set<number>(),
      activeDays14d: new Set<number>(),
      activeDaysPrior: new Set<number>(),
      activeWeeks: new Set<number>(),
      activeIn24h: false,
      activeIn7d: false,
      activeIn30d: false,
      messages7d: 0,
      messagesWindow: 0,
      messagesEver: 0,
      recapsWindow: 0,
      sessionRecapsWindow: 0,
      recapsEver: 0,
      voiceActionsWindow: 0,
      voiceActionsEver: 0,
      savedMinutesWindow: 0,
      crmSuccessWindow: 0,
      spendUsd: 0,
      hasPricedSpend: false
    }
    users.set(key, created)
    return created
  }

  /** Records passive presence (heartbeat / seat check-in). Never inflates active usage or DAU/WAU/MAU. */
  function recordSeen(u: UserAcc, ts: number): void {
    if (ts <= 0 || ts > now + HOUR) return
    if (u.lastSeenTs == null || ts > u.lastSeenTs) u.lastSeenTs = ts
    if (ts >= windowStart && ts <= now) u.seenInWindow = true
  }

  /** Records real product usage (Ask, meeting recap/session with asks/recaps, dictation/voice action, CRM send). */
  function recordProductActivity(u: UserAcc, ts: number): void {
    if (ts <= 0 || ts > now + HOUR) return
    recordSeen(u, ts)
    if (u.lastActiveTs == null || ts > u.lastActiveTs) u.lastActiveTs = ts
    const day = utcDayFloor(ts)
    if (ts >= day1Start) u.activeIn24h = true
    if (ts >= day7Start) u.activeIn7d = true
    if (ts >= day30Start) u.activeIn30d = true
    if (ts >= day14Start) u.activeDays14d.add(day)
    if (ts >= windowStart) u.activeDaysWindow.add(day)
    else if (priorStart >= 0 && ts >= priorStart) u.activeDaysPrior.add(day)
    u.activeWeeks.add(utcWeekFloor(ts))
  }

  // 1. Ingest installed real seats (passive presence only: heartbeats do NOT count as active usage)
  for (const seat of seats) {
    const key = seatUserKey(seat)
    deviceToUserKey.set(seat.device_id, key)
    const email = cleanIdentity(seat.sso_verified_email) || cleanIdentity(seat.sso_email)
    const hostname = cleanIdentity(seat.hostname)
    const grp = resolveGroupForSeat(seat)
    const u = getOrCreateUser(key, {
      displayName: email || hostname || seat.device_id,
      email,
      hostname,
      groupId: grp.groupId,
      groupName: grp.groupName,
      tier: grp.tier,
      country: seat.country,
      os: normalizeOsLabel(seat.os),
      appVersion: seat.app_version || null,
      installed: true
    })
    u.installed = true
    u.devices.add(seat.device_id)
    if (email && !u.email) {
      u.email = email
      u.displayName = email
    }
    if (hostname && !u.hostname) u.hostname = hostname
    if (grp.groupId !== '__unassigned__' && u.groupId === '__unassigned__') {
      u.groupId = grp.groupId
      u.groupName = grp.groupName
      u.tier = grp.tier
    }
    if (seat.country && !u.country) u.country = seat.country
    if (seat.os && (!u.os || u.os === 'Unknown')) u.os = normalizeOsLabel(seat.os)
    if (seat.app_version && (!u.appVersion || compareSemverDesc(seat.app_version, u.appVersion) < 0)) {
      u.appVersion = seat.app_version
    }
    if (seatIsLicensed(seat)) u.licensed = true
    if (u.firstSeenTs == null || seat.first_seen < u.firstSeenTs) u.firstSeenTs = seat.first_seen
    recordSeen(u, seat.first_seen)
    recordSeen(u, seat.last_seen)
  }

  // 2. Add invited-not-installed users from active issued licenses & group members
  for (const lic of activeIssued) {
    if (lic.activated_device && deviceToUserKey.has(lic.activated_device)) continue
    const member = cleanIdentity(lic.member)
    if (!member) continue
    const key = member.includes('@') ? member.toLowerCase() : `invite:${member}`
    if (users.has(key)) {
      users.get(key)!.licensed = true
      continue
    }
    const g = lic.group_id ? groupsById.get(lic.group_id) : undefined
    getOrCreateUser(key, {
      displayName: member,
      email: member.includes('@') ? member : null,
      groupId: g?.id ?? '__unassigned__',
      groupName: g?.name ?? 'Unassigned',
      tier: lic.tier || g?.tier || 'metis',
      installed: false,
      licensed: true,
      firstSeenTs: lic.created_at
    })
  }
  for (const gm of input.groupMembers) {
    const member = cleanIdentity(gm.member)
    if (!member) continue
    const key = gm.kind === 'email' ? member.toLowerCase() : `device:${member}`
    if (users.has(key)) continue
    if (gm.kind !== 'email' && deviceToUserKey.has(member)) continue
    const g = groupsById.get(gm.group_id)
    getOrCreateUser(key, {
      displayName: member,
      email: gm.kind === 'email' ? member : null,
      groupId: g?.id ?? '__unassigned__',
      groupName: g?.name ?? 'Unassigned',
      tier: g?.tier ?? 'standard',
      installed: false,
      licensed: false,
      firstSeenTs: gm.added_at
    })
  }

  // 3. Daily series buckets for the selected window (capped at 90 days for all-time readability)
  const chartDays = isAllTime ? Math.min(90, effectiveDays) : windowDays
  const todayFloor = utcDayFloor(now)
  const dailyBuckets: ImpactDailyPoint[] = []
  const dailyBucketIndex = new Map<number, number>()
  const dailyActiveSets: Set<string>[] = []
  for (let i = chartDays - 1; i >= 0; i--) {
    const dayTs = todayFloor - i * DAY
    dailyBucketIndex.set(dayTs, dailyBuckets.length)
    dailyActiveSets.push(new Set<string>())
    dailyBuckets.push({
      dayTs,
      label: shortDate(dayTs),
      activeUsers: 0,
      messages: 0,
      recaps: 0,
      spendUsd: 0,
      spendInCurrency: 0
    })
  }

  // 4. Ingest pulses and sessions (heartbeats -> seen only; ask pulses & sessions with asks/recaps -> active)
  for (const p of pulsesAll) {
    const key = deviceToUserKey.get(p.device_id)
    if (!key) continue
    const u = users.get(key)
    if (!u) continue
    if (p.kind === 'ask') {
      recordProductActivity(u, p.ts)
      if (p.ts >= windowStart && p.ts <= now) {
        const idx = dailyBucketIndex.get(utcDayFloor(p.ts))
        if (idx != null) dailyActiveSets[idx].add(key)
      }
    } else {
      recordSeen(u, p.ts)
    }
  }

  let sessionsWindow = 0
  const sessionDurationsMin: number[] = []
  for (const s of sessionsAll) {
    const key = deviceToUserKey.get(s.device_id)
    const u = key ? users.get(key) : undefined
    const hasProductActivity = s.asks > 0 || s.recaps > 0
    if (u) {
      if (hasProductActivity) {
        recordProductActivity(u, s.started_at)
        recordProductActivity(u, s.last_pulse_at)
      } else {
        recordSeen(u, s.started_at)
        recordSeen(u, s.last_pulse_at)
      }
      if (s.recaps > 0) u.recapsEver += s.recaps
    }
    if (s.started_at >= windowStart && s.started_at <= now) {
      sessionsWindow++
      if (u && s.recaps > 0) u.sessionRecapsWindow += s.recaps
      if (hasProductActivity && key) {
        const idx = dailyBucketIndex.get(utcDayFloor(s.started_at))
        if (idx != null) dailyActiveSets[idx].add(key)
      }
      const end = s.ended_at ?? s.last_pulse_at
      const durMs = Math.max(0, end - s.started_at)
      if (durMs > 0) sessionDurationsMin.push(durMs / 60_000)
    }
  }

  // 5. Ingest Asks (single pass: ZERO message content; counts, modes, tokens, cost, outcomes, ratings only)
  const fundedProviders = new Set(input.vault.filter((v) => v.status === 'active').map((v) => v.provider))
  const windowQuestionTypes: (string | null)[] = []
  let windowAskCount = 0
  let priorAskCount = 0

  let messages7d = 0
  let totalSpendWindow = 0
  let anyPricedWindow = false
  let totalCacheSavedWindow = 0
  let anyCacheSavedWindow = false
  let priorSpend = 0
  let anyPricedPrior = false
  let asksWithTokens = 0
  let asksMissingTokens = 0
  let totalTokensReported = 0
  let cliZeroCostAsks = 0
  let fundedCloudAsks = 0
  let answeredCount = 0
  let ratedCount = 0
  let thumbsUpCount = 0
  let fleetCacheRead = 0
  let fleetCacheTotal = 0
  const totalMsList: number[] = []
  const ttftMsList: number[] = []
  const modeCounts = new Map<string, number>()
  const deviceMsgsWindow = new Map<string, number>()
  const deviceLatencies = new Map<string, number[]>()

  interface ProviderAcc {
    provider: string
    model: string
    messages: number
    tokens: number
    hasTokens: boolean
    cacheRead: number
    cacheTotal: number
    spendUsd: number
    hasSpend: boolean
    cacheSavedUsd: number
    hasSaved: boolean
    funded: boolean
  }
  const providerMap = new Map<string, ProviderAcc>()

  for (const a of asksAll) {
    const key = deviceToUserKey.get(a.device_id)
    const u = key ? users.get(key) : undefined
    if (u) {
      u.messagesEver++
      recordProductActivity(u, a.ts)
    }

    if (a.ts >= day7Start && a.ts <= now) {
      messages7d++
      if (u) u.messages7d++
    }

    const est = askCostEstimate(a)

    if (a.ts >= windowStart && a.ts <= now) {
      windowAskCount++
      windowQuestionTypes.push(a.question_type)
      deviceMsgsWindow.set(a.device_id, (deviceMsgsWindow.get(a.device_id) ?? 0) + 1)

      if (u) {
        u.messagesWindow++
        if (est) {
          u.spendUsd += est.usd
          u.hasPricedSpend = true
        }
      }

      const idx = dailyBucketIndex.get(utcDayFloor(a.ts))
      if (idx != null) {
        dailyBuckets[idx].messages++
        if (key) dailyActiveSets[idx].add(key)
        if (est) {
          dailyBuckets[idx].spendUsd = round4(dailyBuckets[idx].spendUsd + est.usd)
        }
      }

      const tok = askTokenTotal(a)
      if (tok != null) {
        asksWithTokens++
        totalTokensReported += tok
      } else {
        asksMissingTokens++
      }

      const provider = a.provider || 'unknown'
      const model = a.model || 'unknown'
      const isFunded = !CLI_ASK_PROVIDERS.has(provider) && fundedProviders.has(provider)
      if (isFunded) fundedCloudAsks++
      else cliZeroCostAsks++

      if (est) {
        anyPricedWindow = true
        totalSpendWindow += est.usd
        if (est.savedUsd > 0) {
          anyCacheSavedWindow = true
          totalCacheSavedWindow += est.savedUsd
        }
      }

      const modeName = (a.mode || 'ask').trim() || 'ask'
      modeCounts.set(modeName, (modeCounts.get(modeName) ?? 0) + 1)

      if (a.outcome === 'answered') answeredCount++
      if (a.rating === 'up' || a.rating === 'down') {
        ratedCount++
        if (a.rating === 'up') thumbsUpCount++
      }
      if (a.total_ms != null && a.total_ms > 0) {
        totalMsList.push(a.total_ms)
        const arr = deviceLatencies.get(a.device_id)
        if (arr) arr.push(a.total_ms)
        else deviceLatencies.set(a.device_id, [a.total_ms])
      }
      if (a.ttft_ms != null && a.ttft_ms > 0) ttftMsList.push(a.ttft_ms)

      const hasCacheNums = a.cache_read != null || a.cache_write != null || a.cache_uncached != null
      const cacheExcluded = a.cache_status === 'n/a' || a.cache_status === 'not-reported'
      if (hasCacheNums && !cacheExcluded) {
        fleetCacheRead += a.cache_read ?? 0
        fleetCacheTotal += (a.cache_read ?? 0) + (a.cache_write ?? 0) + (a.cache_uncached ?? 0)
      }

      const pKey = `${provider}\0${model}`
      let pAcc = providerMap.get(pKey)
      if (!pAcc) {
        pAcc = {
          provider,
          model,
          messages: 0,
          tokens: 0,
          hasTokens: false,
          cacheRead: 0,
          cacheTotal: 0,
          spendUsd: 0,
          hasSpend: false,
          cacheSavedUsd: 0,
          hasSaved: false,
          funded: isFunded
        }
        providerMap.set(pKey, pAcc)
      }
      pAcc.messages++
      if (tok != null) {
        pAcc.tokens += tok
        pAcc.hasTokens = true
      }
      if (hasCacheNums) {
        pAcc.cacheRead += a.cache_read ?? 0
        pAcc.cacheTotal += (a.cache_read ?? 0) + (a.cache_write ?? 0) + (a.cache_uncached ?? 0)
      }
      if (est) {
        pAcc.spendUsd += est.usd
        pAcc.hasSpend = true
        if (est.savedUsd > 0) {
          pAcc.cacheSavedUsd += est.savedUsd
          pAcc.hasSaved = true
        }
      }
    } else if (priorStart >= 0 && a.ts >= priorStart && a.ts < windowStart) {
      priorAskCount++
      if (est) {
        anyPricedPrior = true
        priorSpend += est.usd
      }
    }
  }

  // 6. Ingest Recap, Listen, and Dictation/Voice-Action events & CRM pushes
  const recapMeetingsWindow: { durationMin: number }[] = []
  for (const e of eventsAll) {
    if (!PRODUCT_EVENT_KINDS.has(e.kind)) continue
    const key = e.device_id ? deviceToUserKey.get(e.device_id) : undefined
    const u = key ? users.get(key) : undefined
    if (u) recordProductActivity(u, e.ts)

    if (e.kind === 'recap') {
      if (u) u.recapsEver++
      if (e.ts >= windowStart && e.ts <= now) {
        const dur = recapDurationMin(e)
        recapMeetingsWindow.push({ durationMin: dur })
        if (u) {
          u.recapsWindow++
          u.savedMinutesWindow += perMeetingSaved(dur, DEFAULT_TIME_SAVED_ASSUMPTIONS)
        }
        const idx = dailyBucketIndex.get(utcDayFloor(e.ts))
        if (idx != null) {
          dailyBuckets[idx].recaps++
          if (key) dailyActiveSets[idx].add(key)
        }
      }
    } else if (e.kind === 'voice_action' || e.kind === 'listen') {
      if (u && e.kind === 'voice_action') u.voiceActionsEver++
      if (e.ts >= windowStart && e.ts <= now) {
        if (u && e.kind === 'voice_action') u.voiceActionsWindow++
        const idx = dailyBucketIndex.get(utcDayFloor(e.ts))
        if (idx != null && key) dailyActiveSets[idx].add(key)
      }
    }
  }

  let crmAttemptedWindow = 0
  let crmSuccessWindow = 0
  for (const c of crmAll) {
    if (c.ts < windowStart || c.ts > now) continue
    crmAttemptedWindow++
    const key = deviceToUserKey.get(c.device_id)
    const u = key ? users.get(key) : undefined
    if (u) recordProductActivity(u, c.ts)
    const idx = dailyBucketIndex.get(utcDayFloor(c.ts))
    if (idx != null && key) dailyActiveSets[idx].add(key)
    if (c.status === 'success') {
      crmSuccessWindow++
      if (u) u.crmSuccessWindow++
    }
  }

  // Reconcile legacy deployed apps where events aged out of 30d retention but sessions.recaps survived
  const defaultRecapSaved = perMeetingSaved(30, DEFAULT_TIME_SAVED_ASSUMPTIONS)
  for (const u of users.values()) {
    if (u.sessionRecapsWindow > u.recapsWindow) {
      const extra = u.sessionRecapsWindow - u.recapsWindow
      u.recapsWindow += extra
      u.savedMinutesWindow += extra * defaultRecapSaved
      for (let i = 0; i < extra; i++) recapMeetingsWindow.push({ durationMin: 30 })
    }
  }

  // Finalize daily active counts (strictly real product activity) and converted daily spend
  for (let i = 0; i < dailyBuckets.length; i++) {
    dailyBuckets[i].activeUsers = dailyActiveSets[i].size
    dailyBuckets[i].spendInCurrency = round4(dailyBuckets[i].spendUsd * fxRateUsed)
  }

  // 7. Classify every user into Change Management adoption stages (scaled to windowDays)
  const thresholds = stageThresholds(windowDays, effectiveDays)
  const dormantCutoffMs = dormantThresholdDays * DAY

  let dau = 0
  let wau = 0
  let mau = 0
  let seenInWindow = 0
  let activeInWindow = 0
  let priorWindowActive = 0
  let installedUsers = 0
  let licensedUsers = 0
  let licensedActiveUsers = 0
  let activatedUsers = 0
  let habitualUsers = 0
  let champions = 0
  let needsEnablement = 0
  let atRiskDormant = 0
  let invitedNotInstalled = 0
  let totalDormantLicensedSeats = 0

  const userRows: ImpactUserRow[] = []

  // Group & Country accumulators
  interface GroupAcc {
    groupId: string
    groupName: string
    tier: string
    provisioned: number
    installed: number
    seenUsers: number
    activeUsers: number
    priorActiveUsers: number
    licensedActiveUsers: number
    dormantLicensedSeats: number
    habitualUsers: number
    champions: number
    messages: number
    recaps: number
    crmLanded: number
    savedMinutes: number
    spendUsd: number
    hasSpend: boolean
  }
  const groupStats = new Map<string, GroupAcc>()
  for (const g of input.groups) {
    groupStats.set(g.id, {
      groupId: g.id,
      groupName: g.name,
      tier: g.tier,
      provisioned: 0,
      installed: 0,
      seenUsers: 0,
      activeUsers: 0,
      priorActiveUsers: 0,
      licensedActiveUsers: 0,
      dormantLicensedSeats: 0,
      habitualUsers: 0,
      champions: 0,
      messages: 0,
      recaps: 0,
      crmLanded: 0,
      savedMinutes: 0,
      spendUsd: 0,
      hasSpend: false
    })
  }

  interface CountryAcc {
    country: string
    installed: number
    activeUsers: number
    messages: number
    recaps: number
    savedMinutes: number
    spendUsd: number
    hasSpend: boolean
  }
  const countryStats = new Map<string, CountryAcc>()

  for (const u of users.values()) {
    const isActiveWindow = u.activeDaysWindow.size > 0
    const isActivePrior = u.activeDaysPrior.size > 0
    if (u.installed) installedUsers++
    if (u.licensed) licensedUsers++
    if (u.seenInWindow) seenInWindow++
    if (u.licensed && isActiveWindow) licensedActiveUsers++
    if (u.activeIn24h) dau++
    if (u.activeIn7d) wau++
    if (u.activeIn30d) mau++
    if (isActiveWindow) activeInWindow++
    if (isActivePrior) priorWindowActive++

    const everActivated =
      u.messagesWindow > 0 ||
      u.recapsWindow > 0 ||
      u.voiceActionsWindow > 0 ||
      u.crmSuccessWindow > 0 ||
      u.messagesEver > 0 ||
      u.recapsEver > 0 ||
      u.voiceActionsEver > 0
    const activeEngagement =
      u.messagesWindow > 0 || u.recapsWindow > 0 || u.voiceActionsWindow > 0 || u.crmSuccessWindow > 0 || isActiveWindow

    const isChampion =
      u.installed &&
      isActiveWindow &&
      u.activeDaysWindow.size >= thresholds.championDays &&
      (u.messagesWindow >= thresholds.championMsgs || u.recapsWindow + u.crmSuccessWindow >= thresholds.championWorkflows)
    const isHabitual =
      u.installed &&
      isActiveWindow &&
      (isChampion || u.activeDaysWindow.size >= thresholds.habitualDays || u.messagesWindow >= thresholds.habitualMsgs)

    const silentOver7d = u.lastActiveTs == null || now - u.lastActiveTs > 7 * DAY
    const installedOldEnough = u.firstSeenTs != null && now - u.firstSeenTs > 14 * DAY

    // Dormant licensed seat for License Waste (E8): licensed user inactive >= dormantThresholdDays
    const oldEnoughForDormancy = u.firstSeenTs != null && now - u.firstSeenTs >= dormantCutoffMs
    const inactivePastThreshold = u.lastActiveTs == null ? oldEnoughForDormancy : now - u.lastActiveTs >= dormantCutoffMs
    const isDormantLicensed = u.licensed && inactivePastThreshold
    if (isDormantLicensed) totalDormantLicensedSeats++

    let stage: AdoptionStage
    if (!u.installed) {
      stage = 'invited'
      invitedNotInstalled++
    } else if (isChampion) {
      stage = 'champion'
      champions++
      habitualUsers++
      activatedUsers++
    } else if (isHabitual) {
      stage = 'habitual'
      habitualUsers++
      activatedUsers++
    } else if (silentOver7d && (everActivated || installedOldEnough)) {
      stage = 'dormant'
      atRiskDormant++
      if (activeEngagement) activatedUsers++
    } else if (activeEngagement) {
      stage = 'activated'
      activatedUsers++
      needsEnablement++
    } else {
      stage = 'installed'
      needsEnablement++
    }

    const gAcc = groupStats.get(u.groupId) ?? {
      groupId: u.groupId,
      groupName: u.groupName,
      tier: u.tier,
      provisioned: 0,
      installed: 0,
      seenUsers: 0,
      activeUsers: 0,
      priorActiveUsers: 0,
      licensedActiveUsers: 0,
      dormantLicensedSeats: 0,
      habitualUsers: 0,
      champions: 0,
      messages: 0,
      recaps: 0,
      crmLanded: 0,
      savedMinutes: 0,
      spendUsd: 0,
      hasSpend: false
    }
    gAcc.provisioned++
    if (u.installed) gAcc.installed++
    if (u.seenInWindow) gAcc.seenUsers++
    if (isActiveWindow) gAcc.activeUsers++
    if (isActivePrior) gAcc.priorActiveUsers++
    if (u.licensed && isActiveWindow) gAcc.licensedActiveUsers++
    if (isDormantLicensed) gAcc.dormantLicensedSeats++
    if (isHabitual) gAcc.habitualUsers++
    if (isChampion) gAcc.champions++
    gAcc.messages += u.messagesWindow
    gAcc.recaps += u.recapsWindow
    gAcc.crmLanded += u.crmSuccessWindow
    gAcc.savedMinutes += u.savedMinutesWindow
    if (u.hasPricedSpend) {
      gAcc.spendUsd += u.spendUsd
      gAcc.hasSpend = true
    }
    groupStats.set(u.groupId, gAcc)

    if (u.country && u.installed) {
      const iso = u.country.toUpperCase()
      const cAcc = countryStats.get(iso) ?? {
        country: iso,
        installed: 0,
        activeUsers: 0,
        messages: 0,
        recaps: 0,
        savedMinutes: 0,
        spendUsd: 0,
        hasSpend: false
      }
      cAcc.installed++
      if (isActiveWindow) cAcc.activeUsers++
      cAcc.messages += u.messagesWindow
      cAcc.recaps += u.recapsWindow
      cAcc.savedMinutes += u.savedMinutesWindow
      if (u.hasPricedSpend) {
        cAcc.spendUsd += u.spendUsd
        cAcc.hasSpend = true
      }
      countryStats.set(iso, cAcc)
    }

    const userSpendUsd = u.hasPricedSpend ? round2(u.spendUsd) : null
    userRows.push({
      userKey: u.userKey,
      displayName: u.displayName,
      email: u.email,
      hostname: u.hostname,
      groupName: u.groupName,
      tier: u.tier,
      country: u.country,
      os: u.os,
      appVersion: u.appVersion,
      stage,
      devices: u.devices.size,
      licensed: u.licensed,
      messages7d: u.messages7d,
      messagesWindow: u.messagesWindow,
      activeDaysWindow: u.activeDaysWindow.size,
      activeDays14d: u.activeDays14d.size,
      recapsWindow: u.recapsWindow,
      crmSuccessWindow: u.crmSuccessWindow,
      spendUsd: userSpendUsd,
      spendInCurrency: toCurrency2(userSpendUsd),
      lastActiveTs: u.lastActiveTs,
      lastSeenTs: u.lastSeenTs,
      firstSeenTs: u.firstSeenTs,
      nextAction: nextActionForStage(stage, u.recapsWindow, u.crmSuccessWindow, u.messagesWindow)
    })
  }

  userRows.sort((a, b) => b.messagesWindow - a.messagesWindow || (b.lastActiveTs ?? 0) - (a.lastActiveTs ?? 0))

  // 8. 5-Stage Change Management Funnel & Bottleneck Detection
  const provisionedUsers = users.size
  const funnelRaw: Omit<ImpactFunnelStage, 'pctOfProvisioned' | 'stepConversionPct'>[] = [
    {
      id: 'provisioned',
      label: 'Provisioned',
      count: provisionedUsers,
      description: 'Invited, licensed, or enrolled users across all groups'
    },
    {
      id: 'installed',
      label: 'Installed',
      count: installedUsers,
      description: 'Desktop app installed and reported at least one heartbeat'
    },
    {
      id: 'activated',
      label: 'Activated',
      count: activatedUsers,
      description: isAllTime
        ? 'Completed at least 1 message, recap, dictation, or CRM push across all time'
        : `Completed at least 1 message, recap, dictation, or CRM push in the last ${windowDays} days`
    },
    {
      id: 'habitual',
      label: 'Habitual',
      count: habitualUsers,
      description: thresholds.habitualDesc
    },
    {
      id: 'champion',
      label: 'Champion',
      count: champions,
      description: thresholds.championDesc
    }
  ]

  const funnel: ImpactFunnelStage[] = funnelRaw.map((stage, i) => {
    const prevCount = i === 0 ? stage.count : funnelRaw[i - 1].count
    return {
      ...stage,
      pctOfProvisioned: pct(stage.count, provisionedUsers),
      stepConversionPct: i === 0 ? (provisionedUsers > 0 ? 100 : null) : pct(stage.count, prevCount)
    }
  })

  let topBottleneck: string | null = null
  let worstDropPct = 101
  for (let i = 1; i < funnel.length; i++) {
    const prev = funnel[i - 1]
    const cur = funnel[i]
    if (prev.count === 0) continue
    const conv = cur.stepConversionPct ?? 100
    if (conv < worstDropPct && prev.count - cur.count > 0) {
      worstDropPct = conv
      const dropped = prev.count - cur.count
      topBottleneck = `Biggest drop: ${prev.label} to ${cur.label} (${conv}% conversion, ${dropped} user${dropped === 1 ? '' : 's'} to enable)`
    }
  }

  // 9. Weekly Retention Cohort Matrix (up to 6 most recent active cohorts, W0..W+4)
  const currentWeek = utcWeekFloor(now)
  const cohortBuckets = new Map<number, UserAcc[]>()
  for (const u of users.values()) {
    if (!u.installed || u.firstSeenTs == null) continue
    const w = utcWeekFloor(u.firstSeenTs)
    const list = cohortBuckets.get(w) ?? []
    list.push(u)
    cohortBuckets.set(w, list)
  }
  const cohorts: ImpactCohortRow[] = [...cohortBuckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 6)
    .sort((a, b) => a[0] - b[0])
    .map(([weekStartTs, members]) => {
      const retentionPct: (number | null)[] = []
      for (let offset = 0; offset < 5; offset++) {
        const targetWeek = weekStartTs + offset * WEEK
        if (targetWeek > currentWeek) {
          retentionPct.push(null)
          continue
        }
        const active = members.filter((m) => m.activeWeeks.has(targetWeek)).length
        retentionPct.push(pct(active, members.length))
      }
      return {
        weekStartTs,
        weekLabel: `Wk ${shortDate(weekStartTs)}`,
        size: members.length,
        retentionPct
      }
    })

  // 10. Cost, Cache & Unit Economics (USD + Explicit Reporting Currency via FX)
  const totalMessagesWindow = windowAskCount
  const totalSpendUsd = anyPricedWindow ? round2(totalSpendWindow) : totalMessagesWindow === 0 ? 0 : null
  const spendInCurrency = toCurrency2(totalSpendUsd)
  const priorSpendUsd = anyPricedPrior ? round2(priorSpend) : priorAskCount === 0 ? 0 : null
  const priorSpendInCurrency = toCurrency2(priorSpendUsd)
  const spendDeltaPct =
    totalSpendUsd != null && priorSpendUsd != null && priorSpendUsd > 0
      ? deltaPct(totalSpendUsd, priorSpendUsd)
      : null
  const costPerActiveUserUsd =
    totalSpendUsd != null && activeInWindow > 0 ? round2(totalSpendUsd / activeInWindow) : null
  const costPerActiveUserInCurrency =
    spendInCurrency != null && activeInWindow > 0 ? round2(spendInCurrency / activeInWindow) : null
  const costPerMessageUsd =
    totalSpendUsd != null && totalMessagesWindow > 0 ? round4(totalSpendUsd / totalMessagesWindow) : null
  const costPerMessageInCurrency =
    spendInCurrency != null && totalMessagesWindow > 0 ? round4(spendInCurrency / totalMessagesWindow) : null
  const cacheHitPct = fleetCacheTotal > 0 ? pct(fleetCacheRead, fleetCacheTotal) : null
  const cacheSavedUsd = anyCacheSavedWindow ? round2(totalCacheSavedWindow) : null
  const cacheSavedInCurrency = toCurrency2(cacheSavedUsd)

  const byProvider: ImpactProviderRow[] = [...providerMap.values()]
    .map((p) => {
      const pSpendUsd = p.hasSpend ? round2(p.spendUsd) : null
      const pCostPerMsgUsd = p.hasSpend && p.messages > 0 ? round4(p.spendUsd / p.messages) : null
      const pSavedUsd = p.hasSaved ? round2(p.cacheSavedUsd) : null
      return {
        provider: p.provider,
        model: p.model,
        messages: p.messages,
        reportedTokens: p.hasTokens ? p.tokens : null,
        cacheHitPct: p.cacheTotal > 0 ? pct(p.cacheRead, p.cacheTotal) : null,
        spendUsd: pSpendUsd,
        spendInCurrency: toCurrency2(pSpendUsd),
        costPerMessageUsd: pCostPerMsgUsd,
        costPerMessageInCurrency: toCurrency4(pCostPerMsgUsd),
        cacheSavedUsd: pSavedUsd,
        cacheSavedInCurrency: toCurrency2(pSavedUsd),
        funded: p.funded
      }
    })
    .sort((a, b) => (b.spendUsd ?? -1) - (a.spendUsd ?? -1) || b.messages - a.messages)

  // 11. Business Value & ROI (strictly in reporting currency, zero currency mixing)
  const tsModel = timeSavedFromMeetings(recapMeetingsWindow)
  const hoursSavedWindow = round1(tsModel.savedMinutes / 60)
  const annualFactor = 365 / effectiveDays
  const annualizedHoursSaved = round1(hoursSavedWindow * annualFactor)

  const hourlyRate = input.valueSettings.hourlyRate
  const replacedMonthly = input.valueSettings.replacedToolMonthlyPerSeat
  const productivityValueWindow = hourlyRate != null ? round2(hoursSavedWindow * hourlyRate) : null
  const annualizedProductivityValue = hourlyRate != null ? round2(annualizedHoursSaved * hourlyRate) : null

  const licenseDisplacementWindow =
    replacedMonthly != null ? round2(licensedActiveUsers * replacedMonthly * (effectiveDays / 30)) : null
  const annualizedLicenseDisplacement =
    replacedMonthly != null ? round2(licensedActiveUsers * replacedMonthly * 12) : null
  const licenseDisplacementFormula =
    replacedMonthly != null
      ? `${licensedActiveUsers} active licensed seat${licensedActiveUsers === 1 ? '' : 's'} x ${formatCurrencyAmount(replacedMonthly, currency, 0)}/mo x (${effectiveDays}d / 30d)`
      : null

  const hasAnyValue = productivityValueWindow != null || licenseDisplacementWindow != null
  const totalValueWindow = hasAnyValue
    ? round2((productivityValueWindow ?? 0) + (licenseDisplacementWindow ?? 0))
    : null
  const annualizedTotalValue = hasAnyValue
    ? round2((annualizedProductivityValue ?? 0) + (annualizedLicenseDisplacement ?? 0))
    : null
  const netValueWindow =
    totalValueWindow != null && spendInCurrency != null ? round2(totalValueWindow - spendInCurrency) : null
  const roiMultiple =
    totalValueWindow != null && spendInCurrency != null && spendInCurrency > 0
      ? round1(totalValueWindow / spendInCurrency)
      : null

  // 12. Mode Mix, Question Types, Groups (with RAG, delta, monetizedValue, dormant seats) & Countries
  const modeMix = [...modeCounts.entries()]
    .map(([label, count]) => ({
      label,
      count,
      sharePct: totalMessagesWindow > 0 ? round1((count / totalMessagesWindow) * 100) : 0
    }))
    .sort((a, b) => b.count - a.count)

  const questionTypes = aggregateQuestionTypes(windowQuestionTypes)

  const amberFloor = Math.round(targetAdoptionPct * 0.5)
  const groups: ImpactGroupRow[] = [...groupStats.values()]
    .filter((g) => g.provisioned > 0)
    .map((g) => {
      const spendUsd = g.hasSpend ? round2(g.spendUsd) : g.messages === 0 ? 0 : null
      const spendCurr = toCurrency2(spendUsd)
      const gAdoptionPct = pct(g.activeUsers, g.provisioned)
      const gPriorAdoptionPct = pct(g.priorActiveUsers, g.provisioned)
      const deltaAdoptionPts =
        isAllTime || (priorWindowActive === 0 && g.priorActiveUsers === 0)
          ? null
          : round1((gAdoptionPct ?? 0) - (gPriorAdoptionPct ?? 0))
      const rag: RagStatus =
        gAdoptionPct != null && gAdoptionPct >= targetAdoptionPct
          ? 'green'
          : gAdoptionPct != null && gAdoptionPct >= amberFloor && g.activeUsers > 0
            ? 'amber'
            : 'red'
      const gHoursSaved = round1(Math.round(g.savedMinutes) / 60)
      const gProdVal = hourlyRate != null ? gHoursSaved * hourlyRate : 0
      const gLicVal = replacedMonthly != null ? g.licensedActiveUsers * replacedMonthly * (effectiveDays / 30) : 0
      const monetizedValue = round2(gProdVal + gLicVal)
      return {
        groupId: g.groupId,
        groupName: g.groupName,
        tier: g.tier,
        provisioned: g.provisioned,
        installed: g.installed,
        seenUsers: g.seenUsers,
        activeUsers: g.activeUsers,
        adoptionPct: gAdoptionPct,
        deltaAdoptionPts,
        rag,
        habitualUsers: g.habitualUsers,
        habitualPct: pct(g.habitualUsers, g.provisioned),
        champions: g.champions,
        messages: g.messages,
        messagesPerActiveUser: g.activeUsers > 0 ? round1(g.messages / g.activeUsers) : null,
        recaps: g.recaps,
        crmLanded: g.crmLanded,
        hoursSaved: gHoursSaved,
        monetizedValue,
        dormantLicensedSeats: g.dormantLicensedSeats,
        spendUsd,
        spendInCurrency: spendCurr,
        costPerActiveUserUsd: spendUsd != null && g.activeUsers > 0 ? round2(spendUsd / g.activeUsers) : null,
        costPerActiveUserInCurrency: spendCurr != null && g.activeUsers > 0 ? round2(spendCurr / g.activeUsers) : null
      }
    })
    .sort((a, b) => b.activeUsers - a.activeUsers || b.messages - a.messages)

  const countries: ImpactCountryRow[] = [...countryStats.values()]
    .map((c) => {
      const spendUsd = c.hasSpend ? round2(c.spendUsd) : c.messages === 0 ? 0 : null
      const spendCurr = toCurrency2(spendUsd)
      return {
        country: c.country,
        installed: c.installed,
        activeUsers: c.activeUsers,
        adoptionPct: pct(c.activeUsers, c.installed),
        messages: c.messages,
        recaps: c.recaps,
        hoursSaved: round1(Math.round(c.savedMinutes) / 60),
        spendUsd,
        spendInCurrency: spendCurr,
        costPerActiveUserUsd: spendUsd != null && c.activeUsers > 0 ? round2(spendUsd / c.activeUsers) : null,
        costPerActiveUserInCurrency: spendCurr != null && c.activeUsers > 0 ? round2(spendCurr / c.activeUsers) : null
      }
    })
    .sort((a, b) => b.activeUsers - a.activeUsers || b.messages - a.messages)

  // 12b. Deployed Fleet & App Versions (normalizes macOS vs Windows across all deployed builds)
  const versionMap = new Map<
    string,
    { seats: number; activeUserKeys: Set<string>; messages: number; osSet: Set<string> }
  >()
  const osMap = new Map<
    string,
    { seats: number; activeUserKeys: Set<string>; messages: number; latencies: number[] }
  >()
  for (const seat of seats) {
    const ver = (seat.app_version || '').trim() || 'unknown'
    const osNorm = normalizeOsLabel(seat.os)
    const uKey = deviceToUserKey.get(seat.device_id)
    const u = uKey ? users.get(uKey) : undefined
    const isAct = Boolean(u && u.activeDaysWindow.size > 0)
    const devMsgs = deviceMsgsWindow.get(seat.device_id) ?? 0
    const vAcc = versionMap.get(ver) ?? {
      seats: 0,
      activeUserKeys: new Set<string>(),
      messages: 0,
      osSet: new Set<string>()
    }
    vAcc.seats++
    vAcc.osSet.add(osNorm)
    vAcc.messages += devMsgs
    if (isAct && uKey) vAcc.activeUserKeys.add(uKey)
    versionMap.set(ver, vAcc)

    const oAcc = osMap.get(osNorm) ?? {
      seats: 0,
      activeUserKeys: new Set<string>(),
      messages: 0,
      latencies: []
    }
    oAcc.seats++
    oAcc.messages += devMsgs
    const lats = deviceLatencies.get(seat.device_id)
    if (lats) {
      for (const ms of lats) oAcc.latencies.push(ms)
    }
    if (isAct && uKey) oAcc.activeUserKeys.add(uKey)
    osMap.set(osNorm, oAcc)
  }
  const semverCandidates = [...versionMap.keys()].filter((v) => /^\d+\.\d+/.test(v)).sort(compareSemverDesc)
  const latestVersion = semverCandidates[0] ?? null
  const versions: ImpactVersionRow[] = [...versionMap.entries()]
    .map(([version, acc]) => ({
      version,
      seats: acc.seats,
      activeUsers: acc.activeUserKeys.size,
      messages: acc.messages,
      osList: [...acc.osSet].sort(),
      isLatest: latestVersion != null && version === latestVersion
    }))
    .sort((a, b) => compareSemverDesc(a.version, b.version) || b.seats - a.seats)
  const onLatestSeats = latestVersion ? (versionMap.get(latestVersion)?.seats ?? 0) : 0
  const fleet: ImpactFleetSummary = {
    totalInstalledSeats: seats.length,
    latestVersion,
    onLatestSeats,
    outdatedSeats: Math.max(0, seats.length - onLatestSeats),
    versions,
    osMix: [...osMap.entries()]
      .map(([os, acc]) => ({
        os,
        seats: acc.seats,
        activeUsers: acc.activeUserKeys.size,
        messages: acc.messages,
        medianLatencyMs: median(acc.latencies)
      }))
      .sort((a, b) => b.seats - a.seats)
  }

  // 13. Targets & License Waste (E8)
  const adoptionRatePct = pct(activeInWindow, provisionedUsers)
  const habitualRatePct = pct(habitualUsers, provisionedUsers)
  const targets: ImpactTargets = {
    adoptionPct: targetAdoptionPct,
    habitualPct: targetHabitualPct,
    dormantThresholdDays,
    adoptionProgressPct:
      adoptionRatePct != null && targetAdoptionPct > 0
        ? round1(Math.min(100, (adoptionRatePct / targetAdoptionPct) * 100))
        : 0,
    habitualProgressPct:
      habitualRatePct != null && targetHabitualPct > 0
        ? round1(Math.min(100, (habitualRatePct / targetHabitualPct) * 100))
        : 0
  }

  const wasteRate = replacedMonthly ?? 0
  const licenseWasteByGroup: ImpactLicenseWasteGroup[] = groups
    .filter((g) => g.dormantLicensedSeats > 0)
    .map((g) => ({
      group: g.groupName,
      dormantCount: g.dormantLicensedSeats,
      monthlyWaste: round2(g.dormantLicensedSeats * wasteRate)
    }))
    .sort((a, b) => b.dormantCount - a.dormantCount || b.monthlyWaste - a.monthlyWaste)

  const licenseWaste: ImpactLicenseWaste = {
    dormantLicensedSeats: totalDormantLicensedSeats,
    dormantThresholdDays,
    estimatedMonthlyWaste: round2(totalDormantLicensedSeats * wasteRate),
    currency,
    byGroup: licenseWasteByGroup
  }

  // 14. Data Coverage Disclosure (E3)
  const truncatedSources = input.coverageMeta?.truncatedSources ? [...input.coverageMeta.truncatedSources] : []
  const dataCoverage: ImpactDataCoverage = {
    eventsRetentionDays: EVENTS_RETENTION_DAYS,
    asksRetentionDays: ASKS_RETENTION_DAYS,
    pulsesRetentionDays: PULSES_RETENTION_DAYS,
    truncated: truncatedSources.length > 0,
    truncatedSources,
    totalAsksCounted:
      truncatedSources.includes('asks') && (input.coverageMeta?.totalAsksInStore ?? 0) > asksAll.length
        ? (input.coverageMeta?.totalAsksInStore ?? asksAll.length)
        : asksAll.length
  }

  // 15. Executive Narrative & Summary (strictly data-grounded, plain English, zero em dashes, zero PII)
  const winLabel = isAllTime ? 'all time' : `${windowDays}d`
  const activeDelta = deltaPct(activeInWindow, priorWindowActive)
  const messagesDelta = deltaPct(totalMessagesWindow, priorAskCount)

  const headline =
    provisionedUsers === 0
      ? 'No active Métis seats reported yet'
      : `${activeInWindow} of ${provisionedUsers} provisioned users active (${adoptionRatePct ?? 0}%) with ${totalMessagesWindow.toLocaleString('en-US')} messages sent (${winLabel})`

  const subParts: string[] = []
  if (hoursSavedWindow > 0) subParts.push(`${hoursSavedWindow}h meeting write-up saved`)
  if (crmSuccessWindow > 0) subParts.push(`${crmSuccessWindow} CRM pushes landed`)
  if (spendInCurrency != null) subParts.push(`est. AI spend ${formatCurrencyAmount(spendInCurrency, currency, 2)}`)
  if (roiMultiple != null) subParts.push(`${roiMultiple}x estimated ROI`)
  subParts.push('zero message content stored or displayed')
  const subline = subParts.join(' · ')

  const verdict = (() => {
    if (provisionedUsers === 0) {
      return 'Rollout has not started yet: no seats or provisioned users have reported telemetry.'
    }
    const statusLabel =
      (adoptionRatePct ?? 0) >= targetAdoptionPct
        ? 'On track'
        : (adoptionRatePct ?? 0) >= amberFloor
          ? 'Building momentum'
          : 'Needs enablement focus'
    const valueClause =
      netValueWindow != null
        ? ` generating ${formatCurrencyAmount(netValueWindow, currency, 0)} net value${roiMultiple != null ? ` (${roiMultiple}x ROI)` : ''}`
        : hoursSavedWindow > 0
          ? ` saving ${hoursSavedWindow}h of meeting write-up time (set hourly rate in Settings to monetize)`
          : ''
    return `${statusLabel}: ${adoptionRatePct ?? 0}% active adoption (${activeInWindow} of ${provisionedUsers} users vs ${targetAdoptionPct}% target)${valueClause} over ${winLabel}.`
  })()

  const whatChanged: string[] = []
  const passiveOnly = Math.max(0, seenInWindow - activeInWindow)
  if (activeDelta != null) {
    const dir = activeDelta >= 0 ? `up ${activeDelta}%` : `down ${Math.abs(activeDelta)}%`
    whatChanged.push(
      `Active users ${dir} to ${activeInWindow} (${priorWindowActive} prior period)${passiveOnly > 0 ? `, with ${passiveOnly} additional passive heartbeat-only install${passiveOnly === 1 ? '' : 's'}` : ''}.`
    )
  } else {
    whatChanged.push(
      `${activeInWindow} active user${activeInWindow === 1 ? '' : 's'} completed product actions (${dau} daily, ${wau} weekly, ${mau} monthly)${passiveOnly > 0 ? `, excluding ${passiveOnly} passive install${passiveOnly === 1 ? '' : 's'}` : ''}.`
    )
  }

  if (messagesDelta != null) {
    const dir = messagesDelta >= 0 ? `up ${messagesDelta}%` : `down ${Math.abs(messagesDelta)}%`
    whatChanged.push(
      `Usage reached ${totalMessagesWindow.toLocaleString('en-US')} asks (${dir} vs prior) and ${recapMeetingsWindow.length} meeting recap${recapMeetingsWindow.length === 1 ? '' : 's'} (${hoursSavedWindow}h saved).`
    )
  } else {
    whatChanged.push(
      `Teams ran ${totalMessagesWindow.toLocaleString('en-US')} asks and ${recapMeetingsWindow.length} meeting recap${recapMeetingsWindow.length === 1 ? '' : 's'} (${hoursSavedWindow}h estimated time saved).`
    )
  }

  if (spendInCurrency != null) {
    const spendDeltaText =
      spendDeltaPct != null
        ? ` (${spendDeltaPct >= 0 ? `+${spendDeltaPct}%` : `${spendDeltaPct}%`} vs prior)`
        : ''
    const cacheText = cacheHitPct != null ? `, ${cacheHitPct}% prompt cache hit rate` : ''
    whatChanged.push(
      `Estimated AI spend totaled ${formatCurrencyAmount(spendInCurrency, currency, 2)}${spendDeltaText} at FX ${fxRateUsed.toFixed(2)} USD/${currency}${cacheText}.`
    )
  } else {
    whatChanged.push(
      `AI spend is not reported yet (${asksMissingTokens} ask${asksMissingTokens === 1 ? '' : 's'} missing token counts); ${cliZeroCostAsks} local or CLI asks ran at zero cloud spend.`
    )
  }

  const actionsNeeded: ImpactNarrativeAction[] = []

  // Action 1: Red or lagging BU
  const laggingBu = groups
    .filter((g) => g.rag === 'red' || (g.deltaAdoptionPts != null && g.deltaAdoptionPts < -10))
    .sort((a, b) => (a.adoptionPct ?? 0) - (b.adoptionPct ?? 0) || b.provisioned - a.provisioned)[0]
  if (laggingBu) {
    actionsNeeded.push({
      severity: 'high',
      title: `Enable ${laggingBu.groupName} (${laggingBu.adoptionPct ?? 0}% active)`,
      detail: `${laggingBu.activeUsers} of ${laggingBu.provisioned} provisioned users are active (target ${targetAdoptionPct}%). Run a targeted 20-minute workflow session.`,
      filterBu: laggingBu.groupName
    })
  }

  // Action 2: Dormant licensed seats waste
  if (licenseWaste.dormantLicensedSeats > 0) {
    const wasteStr =
      licenseWaste.estimatedMonthlyWaste > 0
        ? ` (~${formatCurrencyAmount(licenseWaste.estimatedMonthlyWaste, currency, 0)}/mo estimated waste)`
        : ''
    const topWasteGroup = licenseWaste.byGroup[0]?.group
    actionsNeeded.push({
      severity: licenseWaste.dormantLicensedSeats >= 5 ? 'high' : 'medium',
      title: `Review ${licenseWaste.dormantLicensedSeats} dormant licensed seat${licenseWaste.dormantLicensedSeats === 1 ? '' : 's'}`,
      detail: `Licensed seats inactive for ${dormantThresholdDays}+ days${wasteStr}. Nudge users or reclaim unused licenses.`,
      ...(topWasteGroup ? { filterBu: topWasteGroup } : {})
    })
  }

  // Action 3: Invited not installed OR outdated fleet OR unconfigured value rate
  if (actionsNeeded.length < 3 && invitedNotInstalled > 0) {
    actionsNeeded.push({
      severity: 'medium',
      title: `Complete install for ${invitedNotInstalled} invited user${invitedNotInstalled === 1 ? '' : 's'}`,
      detail: `${invitedNotInstalled} provisioned user${invitedNotInstalled === 1 ? ' has' : 's have'} not installed the desktop app yet. Follow up with onboarding links.`
    })
  }
  if (actionsNeeded.length < 3 && fleet.outdatedSeats > 0 && fleet.totalInstalledSeats > 0) {
    const outdatedPct = Math.round((fleet.outdatedSeats / fleet.totalInstalledSeats) * 100)
    if (outdatedPct >= 20) {
      actionsNeeded.push({
        severity: 'medium',
        title: `Update ${fleet.outdatedSeats} seat${fleet.outdatedSeats === 1 ? '' : 's'} to ${fleet.latestVersion ?? 'latest'}`,
        detail: `${outdatedPct}% of installed seats are running older versions. Prompt auto-update to keep telemetry and features aligned.`
      })
    }
  }
  if (actionsNeeded.length < 3 && hourlyRate == null) {
    actionsNeeded.push({
      severity: 'low',
      title: `Configure ${currency} hourly value rate in Settings`,
      detail: `Set a blended hourly rate and optional replaced-tool benchmark in Settings to unlock Net Value and ROI Multiple.`
    })
  }

  const narrative: ImpactNarrative = {
    verdict,
    whatChanged: whatChanged.slice(0, 3),
    actionsNeeded: actionsNeeded.slice(0, 3)
  }

  const report: ImpactReport = {
    generatedAt: now,
    windowDays,
    privacyMode: mode === 'excom' ? 'excom-aggregated' : 'change-management',
    zeroContentGuaranteed: true,
    summary: {
      headline,
      subline,
      topBottleneck
    },
    narrative,
    targets,
    licenseWaste,
    dataCoverage,
    adoption: {
      provisionedUsers,
      installedUsers,
      licensedUsers,
      seenInWindow,
      dau,
      wau,
      mau,
      activeInWindow,
      priorWindowActive,
      activeDeltaPct: activeDelta,
      dauMauStickinessPct: pct(dau, mau),
      wauMauStickinessPct: pct(wau, mau),
      adoptionRatePct,
      habitualUsers,
      champions,
      needsEnablement,
      atRiskDormant,
      invitedNotInstalled,
      funnel,
      cohorts
    },
    usage: {
      messagesWindow: totalMessagesWindow,
      messagesPriorWindow: priorAskCount,
      messagesDeltaPct: messagesDelta,
      messages7d,
      messagesPerActiveUser: activeInWindow > 0 ? round1(totalMessagesWindow / activeInWindow) : null,
      avgMessagesPerDay: round1(totalMessagesWindow / effectiveDays),
      recapsWindow: recapMeetingsWindow.length,
      crmAttemptedWindow,
      crmSuccessWindow,
      crmSuccessRatePct: pct(crmSuccessWindow, crmAttemptedWindow),
      sessionsWindow,
      avgSessionMin: sessionDurationsMin.length
        ? round1(sessionDurationsMin.reduce((a, b) => a + b, 0) / sessionDurationsMin.length)
        : null,
      modeMix,
      questionTypes,
      quality: {
        answerSuccessPct: pct(answeredCount, totalMessagesWindow),
        positiveRatingPct: pct(thumbsUpCount, ratedCount),
        ratedCount,
        medianTotalMs: median(totalMsList),
        medianTtftMs: median(ttftMsList)
      },
      daily: dailyBuckets
    },
    cost: {
      currency,
      fxRateUsed,
      totalSpendUsd,
      spendInCurrency,
      priorSpendUsd,
      priorSpendInCurrency,
      spendDeltaPct,
      costPerActiveUserUsd,
      costPerActiveUserInCurrency,
      costPerMessageUsd,
      costPerMessageInCurrency,
      cacheHitPct,
      cacheSavedUsd,
      cacheSavedInCurrency,
      totalTokensReported: asksWithTokens > 0 ? totalTokensReported : null,
      asksWithTokens,
      asksMissingTokens,
      meteringCoveragePct: pct(asksWithTokens, totalMessagesWindow),
      cliZeroCostAsks,
      fundedCloudAsks,
      cliZeroCostSharePct: pct(cliZeroCostAsks, totalMessagesWindow),
      byProvider
    },
    value: {
      currency,
      fxRateUsed,
      spendInCurrency,
      hourlyRate,
      replacedToolName: input.valueSettings.replacedToolName,
      replacedToolMonthlyPerSeat: replacedMonthly,
      licensedActiveUsers,
      licenseDisplacementFormula,
      savedMinutesWindow: tsModel.savedMinutes,
      hoursSavedWindow,
      annualizedHoursSaved,
      perMeetingAvgMin: tsModel.perMeetingAvgMin,
      productivityValueWindow,
      annualizedProductivityValue,
      licenseDisplacementWindow,
      annualizedLicenseDisplacement,
      totalValueWindow,
      annualizedTotalValue,
      netValueWindow,
      roiMultiple
    },
    groups,
    countries,
    mapDots:
      mode === 'excom'
        ? []
        : (() => {
            const grouped = new Map<
              string,
              { country: string; city: string | null; lat: number; lon: number; count: number }
            >()
            for (const s of seats) {
              if (s.lat == null || s.lon == null || !s.country) continue
              const country = s.country.trim().toUpperCase()
              if (!country) continue
              const city = (s.city || '').trim() || null
              const key = `${country}:${city ?? ''}:${s.lat.toFixed(2)}:${s.lon.toFixed(2)}`
              const prev = grouped.get(key)
              if (prev) prev.count++
              else grouped.set(key, { country, city, lat: s.lat, lon: s.lon, count: 1 })
            }
            return [...grouped.values()].sort((a, b) => b.count - a.count)
          })(),
    fleet,
    users: mode === 'excom' ? [] : userRows
  }

  return mode === 'excom' ? stripImpactForExcom(report) : report
}

const IMPACT_ASK_CAP = 50_000
const IMPACT_SESSION_PAGE_LIMIT = 2000
const IMPACT_SESSION_MAX_PAGES = 10
const IMPACT_EVENT_PAGE_LIMIT = 2000
const IMPACT_EVENT_MAX_PAGES = 10
const IMPACT_CRM_CAP = 5000
const IMPACT_ISSUED_CAP = 5000

async function loadAllSessions(
  store: OperatorStore,
  since: number
): Promise<{ rows: SessionRow[]; truncated: boolean }> {
  const rows: SessionRow[] = []
  let cursor: string | undefined
  for (let page = 0; page < IMPACT_SESSION_MAX_PAGES; page++) {
    const res = await store.listSessions({ since, cursor, limit: IMPACT_SESSION_PAGE_LIMIT })
    rows.push(...res.rows)
    if (!res.nextCursor) return { rows, truncated: false }
    cursor = res.nextCursor
  }
  return { rows, truncated: true }
}

async function loadActivityEvents(
  store: OperatorStore,
  since: number
): Promise<{ rows: EventRow[]; truncated: boolean }> {
  const rows: EventRow[] = []
  let cursor: string | undefined
  const kinds = ['recap', 'listen', 'voice_action']
  for (let page = 0; page < IMPACT_EVENT_MAX_PAGES; page++) {
    const res = await store.listEvents(IMPACT_EVENT_PAGE_LIMIT, {
      since,
      kinds,
      cursor,
      limit: IMPACT_EVENT_PAGE_LIMIT
    })
    rows.push(...res.rows)
    if (!res.nextCursor) return { rows, truncated: false }
    cursor = res.nextCursor
  }
  return { rows, truncated: true }
}

/** Fast pre-aggregated ask summary path delegating to SQL `GROUP BY` (`store.summarizeAsksInWindow`)
 *  when available, falling back to in-memory rollup on custom mock stores. */
export async function summarizeAsksFast(store: OperatorStore, since?: number): Promise<AskSummaryBucketRow[]> {
  if (store.summarizeAsksInWindow) {
    return store.summarizeAsksInWindow(since)
  }
  const rows = await store.listAsks(IMPACT_ASK_CAP, since)
  const map = new Map<string, AskSummaryBucketRow>()
  for (const a of rows) {
    const dayTs = utcDayFloor(a.ts)
    const provider = a.provider || 'unknown'
    const model = a.model || 'unknown'
    const key = `${dayTs}\0${provider}\0${model}\0${a.device_id}`
    const cur = map.get(key) ?? {
      day_ts: dayTs,
      provider,
      model,
      device_id: a.device_id,
      asks: 0,
      answered: 0,
      errors: 0,
      rated: 0,
      thumbs_up: 0,
      input_tokens: 0,
      output_tokens: 0,
      cache_read: 0,
      cache_write: 0,
      cache_uncached: 0,
      with_tokens: 0,
      missing_tokens: 0
    }
    cur.asks++
    if (a.outcome === 'answered') cur.answered++
    if (a.outcome === 'error') cur.errors++
    if (a.rating === 'up' || a.rating === 'down') {
      cur.rated++
      if (a.rating === 'up') cur.thumbs_up++
    }
    if (askTokenTotal(a) != null) cur.with_tokens++
    else cur.missing_tokens++
    cur.input_tokens += a.input_tokens ?? 0
    cur.output_tokens += a.output_tokens ?? 0
    cur.cache_read += a.cache_read ?? 0
    cur.cache_write += a.cache_write ?? 0
    cur.cache_uncached += a.cache_uncached ?? 0
    map.set(key, cur)
  }
  return [...map.values()]
}

/** Shared loader used by `/v1/admin/impact.json`, `buildDashboard` SSR, and exports so initial SSR
 *  and interactive window queries never drift and never silently truncate asks or activity events. */
export async function loadImpactData(
  store: OperatorStore,
  now: number,
  windowDays: ImpactWindowDays = 30
): Promise<ImpactLoadedData> {
  const lookbackStart = windowDays === 'all' ? 0 : now - Math.max(windowDays * 2, 42) * DAY
  const pulseSince = now - 7 * DAY
  const askSince = windowDays === 'all' ? undefined : lookbackStart

  const asksPromise = store.listAsksUncapped
    ? store.listAsksUncapped(askSince, IMPACT_ASK_CAP)
    : store.listAsks(IMPACT_ASK_CAP, askSince).then((rows) => ({
        rows,
        totalCount: rows.length,
        truncated: rows.length >= IMPACT_ASK_CAP
      }))

  const [seats, asksRes, pulses, sessionsRes, eventsRes, crm, issued, groups, allMembers, vault] = await Promise.all([
    store.listSeats(),
    asksPromise,
    store.listPulses(pulseSince),
    loadAllSessions(store, lookbackStart),
    loadActivityEvents(store, lookbackStart),
    store.listCrm(IMPACT_CRM_CAP),
    store.listIssuedLicenses(IMPACT_ISSUED_CAP),
    store.listGroups(),
    store.listAllGroupMembers ? store.listAllGroupMembers() : Promise.resolve(null),
    store.listVaultMeta()
  ])
  const groupMembers =
    allMembers ?? (await Promise.all(groups.map((g) => store.listGroupMembers(g.id)))).flat()

  let totalAsksInStore = asksRes.totalCount
  if (asksRes.truncated && store.summarizeAsksInWindow) {
    const summaryBuckets = await store.summarizeAsksInWindow(askSince)
    const rollupTotal = summaryBuckets.reduce((sum, b) => sum + b.asks, 0)
    if (rollupTotal > totalAsksInStore) totalAsksInStore = rollupTotal
  }

  const truncatedSources: string[] = []
  if (asksRes.truncated) truncatedSources.push('asks')
  if (sessionsRes.truncated) truncatedSources.push('sessions')
  if (eventsRes.truncated) truncatedSources.push('events')
  if (crm.length >= IMPACT_CRM_CAP) truncatedSources.push('crm')
  if (issued.length >= IMPACT_ISSUED_CAP) truncatedSources.push('issued_licenses')

  return {
    seats,
    asks: asksRes.rows,
    pulses,
    sessions: sessionsRes.rows,
    events: eventsRes.rows,
    crm,
    issued,
    groups,
    groupMembers,
    vault,
    coverageMeta: {
      truncatedSources,
      totalAsksInStore
    }
  }
}

/** Convenience helper used by both `/v1/admin/impact.json` and CSV/XLSX exports to load the
 *  exact D1 slices needed for the requested window without fetching prompt bodies. */
export async function loadImpactReport(
  store: OperatorStore,
  now: number,
  opts: {
    windowDays?: ImpactWindowDays
    mode?: ImpactPrivacyMode
    valueSettings: ImpactValueSettings
  }
): Promise<ImpactReport> {
  const windowDays = opts.windowDays ?? 30
  const data = await loadImpactData(store, now, windowDays)
  return buildImpactReport({
    now,
    windowDays,
    mode: opts.mode ?? 'change',
    seats: data.seats,
    asks: data.asks,
    pulses: data.pulses,
    sessions: data.sessions,
    events: data.events,
    crm: data.crm,
    issued: data.issued,
    groups: data.groups,
    groupMembers: data.groupMembers,
    vault: data.vault,
    valueSettings: opts.valueSettings,
    coverageMeta: data.coverageMeta
  })
}

/** Identifies licensed real seats that have been inactive for at least `thresholdDays`, used by
 *  `POST /v1/admin/impact/reclaim-dormant` (both dryRun preview and revocation). Uses pre-aggregated
 *  `summarizeAsksInWindow` buckets instead of scanning raw ask rows so large fleets stay fast. */
export async function findDormantLicensedSeats(
  store: OperatorStore,
  now: number,
  opts: { thresholdDays: number; groupName?: string; deviceIds?: string[] }
): Promise<DormantSeatCandidate[]> {
  const lookbackStart = now - Math.max(opts.thresholdDays * 2, 90) * DAY
  const [seatsRaw, askBuckets, pulses, sessionsRes, eventsRes, crm, issued, groups, allMembers] = await Promise.all([
    store.listSeats(),
    summarizeAsksFast(store, lookbackStart),
    store.listPulses(now - 7 * DAY),
    loadAllSessions(store, lookbackStart),
    loadActivityEvents(store, lookbackStart),
    store.listCrm(IMPACT_CRM_CAP),
    store.listIssuedLicenses(IMPACT_ISSUED_CAP),
    store.listGroups(),
    store.listAllGroupMembers ? store.listAllGroupMembers() : Promise.resolve(null)
  ])
  const groupMembers =
    allMembers ?? (await Promise.all(groups.map((g) => store.listGroupMembers(g.id)))).flat()
  const seats = seatsRaw.filter(isRealSeat)
  const groupsById = new Map(groups.map((g) => [g.id, g]))
  const issuedByJti = new Map(issued.map((l) => [l.jti, l]))
  const activeJtiSet = new Set(issued.filter((l) => issuedLicenseActive(l, now)).map((l) => l.jti))

  const memberToGroup = new Map<string, GroupRow>()
  for (const gm of groupMembers) {
    const grp = groupsById.get(gm.group_id)
    if (!grp) continue
    const key = gm.kind === 'email' ? gm.member.trim().toLowerCase() : gm.member.trim()
    if (key && !memberToGroup.has(key)) memberToGroup.set(key, grp)
  }

  // Latest real product activity timestamp per device
  const lastProductActive = new Map<string, number>()
  const bump = (deviceId: string | null | undefined, ts: number): void => {
    if (!deviceId || ts <= 0 || ts > now + HOUR) return
    const prev = lastProductActive.get(deviceId)
    if (prev == null || ts > prev) lastProductActive.set(deviceId, ts)
  }
  for (const b of askBuckets) {
    if (b.asks > 0) bump(b.device_id, Math.min(now, b.day_ts + DAY - 1))
  }
  for (const p of pulses) if (p.kind === 'ask') bump(p.device_id, p.ts)
  for (const s of sessionsRes.rows) if (s.asks > 0 || s.recaps > 0) bump(s.device_id, s.last_pulse_at)
  for (const e of eventsRes.rows) if (PRODUCT_EVENT_KINDS.has(e.kind)) bump(e.device_id, e.ts)
  for (const c of crm) bump(c.device_id, c.ts)

  const cutoffMs = opts.thresholdDays * DAY
  const deviceFilter = opts.deviceIds?.length ? new Set(opts.deviceIds) : null
  const groupFilter = opts.groupName?.trim().toLowerCase() || null

  const out: DormantSeatCandidate[] = []
  for (const seat of seats) {
    if ((seat.approval || '').trim().toLowerCase() === 'revoked') continue
    const jti = parseLicenseId(seat.license_jti)
    const hasActiveLicense = Boolean(jti && activeJtiSet.has(jti))
    const isLicensed = isApprovedSeat(seat) || hasActiveLicense
    if (!isLicensed) continue
    if (deviceFilter && !deviceFilter.has(seat.device_id)) continue

    const lastAct = lastProductActive.get(seat.device_id) ?? null
    const inactiveMs = lastAct != null ? now - lastAct : now - seat.first_seen
    if (inactiveMs < cutoffMs) continue

    const lic = jti ? (issuedByJti.get(jti) ?? null) : null
    const viaLic = resolveSeatGroup(seat, lic, now)
    const email = cleanIdentity(seat.sso_verified_email) || cleanIdentity(seat.sso_email)
    let groupName = 'Unassigned'
    if (viaLic) {
      groupName = groupsById.get(viaLic.groupId)?.name ?? viaLic.groupId
    } else if (email && memberToGroup.has(email.toLowerCase())) {
      groupName = memberToGroup.get(email.toLowerCase())!.name
    } else if (memberToGroup.has(seat.device_id)) {
      groupName = memberToGroup.get(seat.device_id)!.name
    }

    if (groupFilter && groupName.toLowerCase() !== groupFilter) continue

    out.push({
      deviceId: seat.device_id,
      email,
      hostname: cleanIdentity(seat.hostname),
      groupName,
      lastActiveTs: lastAct,
      lastSeenTs: seat.last_seen,
      daysInactive: Math.floor(inactiveMs / DAY),
      licenseJti: hasActiveLicense ? jti : null
    })
  }

  return out.sort((a, b) => b.daysInactive - a.daysInactive)
}
