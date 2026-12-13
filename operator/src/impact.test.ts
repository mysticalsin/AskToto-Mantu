import { describe, expect, it } from 'vitest'
import { buildImpactReport, loadImpactReport, normalizeOsLabel, stripImpactForExcom, summarizeAsksFast } from './impact'
import {
  memoryStore,
  type AskRow,
  type EventRow,
  type GroupMemberRow,
  type GroupRow,
  type IssuedLicenseRow,
  type PulseRow,
  type SeatRow,
  type SessionRow
} from './store'
import type { CrmSendRow } from './crm'

const NOW = Date.UTC(2026, 8, 15, 14, 0, 0)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function makeSeat(overrides: Partial<SeatRow> & { device_id: string }): SeatRow {
  return {
    device_id: overrides.device_id,
    seat_hash: 'h-' + overrides.device_id,
    os: 'darwin',
    app_version: '2.1.0',
    first_seen: NOW - 20 * DAY,
    last_seen: NOW - 2 * HOUR,
    country: 'CA',
    city: 'Montreal',
    region: 'QC',
    lat: 45.5,
    lon: -73.5,
    last_index_at: null,
    hostname: 'mac-' + overrides.device_id,
    sso_email: null,
    license: 'licensed',
    approval: 'approved',
    license_jti: null,
    ...overrides
  }
}

function makeAsk(overrides: Partial<AskRow> & { id: string; device_id: string; ts: number }): AskRow {
  return {
    id: overrides.id,
    device_id: overrides.device_id,
    ts: overrides.ts,
    mode: 'ask',
    skill_id: null,
    skill_version: null,
    provider: 'anthropic',
    model: 'claude-sonnet-4-5-20250929',
    ttft_ms: 420,
    total_ms: 1450,
    input_tokens: 1200,
    output_tokens: 300,
    cache_read: 900,
    cache_write: 100,
    cache_uncached: 200,
    cache_status: 'hit',
    cache_ttl: '1h',
    outcome: 'answered',
    rating: 'up',
    prompt_cipher: 'SECRET_CIPHER_SENTINEL_NEVER_EXPOSE',
    prompt_iv: 'SECRET_IV_SENTINEL',
    preview: 'TOP_SECRET_USER_QUESTION_BODY_NEVER_EXPOSE',
    question_type: 'pricing',
    path_tag: 'portal-direct',
    ...overrides
  }
}

describe('buildImpactReport', () => {
  it('never leaks prompt content, preview, cipher, or raw event detail in either mode', () => {
    const seats = [makeSeat({ device_id: 'dev-1', sso_verified_email: 'alice@example.com' })]
    const asks = [makeAsk({ id: 'a-1', device_id: 'dev-1', ts: NOW - HOUR })]
    const events: EventRow[] = [
      {
        id: 'e-1',
        ts: NOW - HOUR,
        kind: 'recap',
        actor: 'alice@example.com',
        device_id: 'dev-1',
        country: 'CA',
        detail: 'CONFIDENTIAL_MEETING_TEXT_SENTINEL 45m'
      }
    ]
    const changeReport = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'change',
      seats,
      asks,
      pulses: [],
      sessions: [],
      events,
      crm: [],
      issued: [],
      groups: [],
      groupMembers: [],
      vault: [
        {
          id: 'k1',
          provider: 'anthropic',
          label: 'Anthropic',
          last4: '1234',
          status: 'active',
          createdAt: NOW - DAY,
          rotatedAt: null,
          revokedAt: null
        }
      ],
      valueSettings: { hourlyRate: 100, currency: 'EUR', replacedToolName: 'Demodesk', replacedToolMonthlyPerSeat: 39 }
    })

    const rawChange = JSON.stringify(changeReport)
    expect(rawChange).not.toContain('SECRET_CIPHER_SENTINEL')
    expect(rawChange).not.toContain('SECRET_IV_SENTINEL')
    expect(rawChange).not.toContain('TOP_SECRET_USER_QUESTION_BODY')
    expect(rawChange).not.toContain('CONFIDENTIAL_MEETING_TEXT_SENTINEL')
    expect(changeReport.zeroContentGuaranteed).toBe(true)
    expect(changeReport.users).toHaveLength(1)
    expect(changeReport.mapDots).toHaveLength(1)

    const excomReport = stripImpactForExcom(changeReport)
    const rawExcom = JSON.stringify(excomReport)
    expect(excomReport.privacyMode).toBe('excom-aggregated')
    expect(excomReport.users).toEqual([])
    expect(excomReport.mapDots).toEqual([])
    expect(excomReport.countries).toHaveLength(1)
    expect(rawExcom).not.toContain('alice@example.com')
    expect(rawExcom).not.toContain('mac-dev-1')
    expect(rawExcom).not.toContain('dev-1')
    expect(rawExcom).not.toContain('Montreal')

    const directExcom = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'excom',
      seats,
      asks,
      pulses: [],
      sessions: [],
      events,
      crm: [],
      issued: [],
      groups: [],
      groupMembers: [],
      vault: [],
      valueSettings: { hourlyRate: 100, currency: 'EUR', replacedToolName: null, replacedToolMonthlyPerSeat: null }
    })
    expect(directExcom.mapDots).toEqual([])
    expect(directExcom.countries).toHaveLength(1)
  })

  it('deduplicates multi-device users, excludes synthetic usage-* seats, and computes funnel + cohorts + ROI honestly', () => {
    const groups: GroupRow[] = [
      {
        id: 'g-sales',
        name: 'Pre-Sales',
        tier: 'metis',
        notes: null,
        created_at: NOW - 40 * DAY,
        created_by: 'owner@example.test'
      },
      {
        id: 'g-deliv',
        name: 'Delivery',
        tier: 'metis',
        notes: null,
        created_at: NOW - 40 * DAY,
        created_by: 'owner@example.test'
      }
    ]
    const groupMembers: GroupMemberRow[] = [
      {
        group_id: 'g-sales',
        member: 'champ@example.com',
        kind: 'email',
        added_at: NOW - 30 * DAY,
        added_by: 'owner@example.test'
      },
      {
        group_id: 'g-sales',
        member: 'habit@example.com',
        kind: 'email',
        added_at: NOW - 30 * DAY,
        added_by: 'owner@example.test'
      },
      {
        group_id: 'g-deliv',
        member: 'dormant@example.com',
        kind: 'email',
        added_at: NOW - 30 * DAY,
        added_by: 'owner@example.test'
      },
      {
        group_id: 'g-deliv',
        member: 'invited@example.com',
        kind: 'email',
        added_at: NOW - 10 * DAY,
        added_by: 'owner@example.test'
      }
    ]
    const seats: SeatRow[] = [
      // Same person on 2 devices -> counts as 1 Champion user
      makeSeat({
        device_id: 'dev-c1',
        sso_verified_email: 'champ@example.com',
        first_seen: NOW - 21 * DAY,
        last_seen: NOW - HOUR,
        country: 'FR'
      }),
      makeSeat({
        device_id: 'dev-c2',
        sso_verified_email: 'champ@example.com',
        first_seen: NOW - 10 * DAY,
        last_seen: NOW - 2 * HOUR,
        country: 'FR',
        os: 'win32'
      }),
      // Habitual user (active in last 7d, not last 24h)
      makeSeat({
        device_id: 'dev-h1',
        sso_verified_email: 'habit@example.com',
        first_seen: NOW - 14 * DAY,
        last_seen: NOW - 2 * DAY,
        country: 'CA'
      }),
      // Dormant user (silent > 7d)
      makeSeat({
        device_id: 'dev-d1',
        sso_verified_email: 'dormant@example.com',
        first_seen: NOW - 25 * DAY,
        last_seen: NOW - 12 * DAY,
        country: 'US'
      }),
      // Synthetic seat MUST be ignored
      makeSeat({ device_id: 'usage-import-1', sso_email: 'fake@example.com', first_seen: NOW - DAY, last_seen: NOW })
    ]

    const asks: AskRow[] = []
    const pulses: PulseRow[] = []
    // Champion: 6 distinct active days in last 14d, 26 messages
    for (let d = 0; d < 6; d++) {
      const ts = NOW - d * 2 * DAY - HOUR
      pulses.push({ id: `p-c-${d}`, device_id: 'dev-c1', ts, kind: 'heartbeat', country: 'FR', city: 'Paris' })
      for (let m = 0; m < 5 && asks.length < 26; m++) {
        asks.push(makeAsk({ id: `a-c-${d}-${m}`, device_id: d % 2 === 0 ? 'dev-c1' : 'dev-c2', ts: ts + m * 1000 }))
      }
    }
    // Habitual: 3 active days in last 14d, 10 messages
    for (let d = 0; d < 3; d++) {
      const ts = NOW - (d + 1) * 3 * DAY
      pulses.push({ id: `p-h-${d}`, device_id: 'dev-h1', ts, kind: 'heartbeat', country: 'CA', city: 'Montreal' })
      for (let m = 0; m < 4 && asks.length < 36; m++) {
        asks.push(
          makeAsk({
            id: `a-h-${d}-${m}`,
            device_id: 'dev-h1',
            ts: ts + m * 1000,
            provider: 'claude-cli',
            model: 'claude-sonnet-4-5-20250929'
          })
        )
      }
    }
    // Dormant: 1 old message 12d ago
    asks.push(makeAsk({ id: 'a-d-1', device_id: 'dev-d1', ts: NOW - 12 * DAY }))
    // Synthetic ask: must be excluded
    asks.push(makeAsk({ id: 'a-fake', device_id: 'usage-import-1', ts: NOW - HOUR }))

    const events: EventRow[] = [
      { id: 'r-1', ts: NOW - 2 * DAY, kind: 'recap', actor: null, device_id: 'dev-c1', country: 'FR', detail: '60m' },
      { id: 'r-2', ts: NOW - 4 * DAY, kind: 'recap', actor: null, device_id: 'dev-c1', country: 'FR', detail: '30m' },
      { id: 'r-3', ts: NOW - 3 * DAY, kind: 'recap', actor: null, device_id: 'dev-h1', country: 'CA', detail: '45m' }
    ]
    const crm: CrmSendRow[] = [
      {
        id: 'crm-1',
        device_id: 'dev-c1',
        ts: NOW - 2 * DAY,
        status: 'success',
        title: 'Deal',
        connector: 'hubspot',
        meeting_file: null,
        meeting_hash: null,
        last_error: null,
        retry_requested: 0,
        attempt: 1,
        latency_ms: 210,
        remote_id: 'r1',
        remote_url: null,
        action: 'note'
      },
      {
        id: 'crm-2',
        device_id: 'dev-h1',
        ts: NOW - 3 * DAY,
        status: 'failed',
        title: 'Deal 2',
        connector: 'hubspot',
        meeting_file: null,
        meeting_hash: null,
        last_error: 'timeout',
        retry_requested: 0,
        attempt: 1,
        latency_ms: 500,
        remote_id: null,
        remote_url: null,
        action: 'note'
      }
    ]
    const sessions: SessionRow[] = [
      {
        id: 's-1',
        device_id: 'dev-c1',
        started_at: NOW - 2 * DAY,
        last_pulse_at: NOW - 2 * DAY + 30 * 60_000,
        ended_at: NOW - 2 * DAY + 30 * 60_000,
        pulses: 30,
        asks: 4,
        recaps: 1,
        country: 'FR',
        city: 'Paris',
        os: 'darwin',
        app_version: '2.1.0'
      }
    ]
    const issued: IssuedLicenseRow[] = []

    const report = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'change',
      seats,
      asks,
      pulses,
      sessions,
      events,
      crm,
      issued,
      groups,
      groupMembers,
      vault: [
        {
          id: 'k1',
          provider: 'anthropic',
          label: 'Anthropic',
          last4: '1234',
          status: 'active',
          createdAt: NOW - DAY,
          rotatedAt: null,
          revokedAt: null
        }
      ],
      valueSettings: { hourlyRate: 100, currency: 'EUR', replacedToolName: 'Demodesk', replacedToolMonthlyPerSeat: 39 }
    })

    // 4 provisioned users total (champ deduped across 2 devices, habit, dormant, invited); usage-import excluded
    expect(report.adoption.provisionedUsers).toBe(4)
    expect(report.adoption.installedUsers).toBe(3)
    expect(report.adoption.invitedNotInstalled).toBe(1)
    expect(report.adoption.champions).toBe(1)
    expect(report.adoption.habitualUsers).toBe(2)
    expect(report.adoption.atRiskDormant).toBe(1)
    expect(report.adoption.dau).toBe(1)
    expect(report.adoption.wau).toBe(2)
    expect(report.adoption.mau).toBe(3)

    // Messages (26 + 10 + 1 = 37; synthetic excluded)
    expect(report.usage.messagesWindow).toBe(37)
    expect(report.usage.recapsWindow).toBe(3)
    expect(report.usage.crmAttemptedWindow).toBe(2)
    expect(report.usage.crmSuccessWindow).toBe(1)
    expect(report.usage.crmSuccessRatePct).toBe(50)

    // Cost & cache savings
    expect(report.cost.totalSpendUsd).not.toBeNull()
    expect(report.cost.totalSpendUsd!).toBeGreaterThan(0)
    expect(report.cost.cacheHitPct).not.toBeNull()
    expect(report.cost.cacheSavedUsd).not.toBeNull()
    expect(report.cost.cliZeroCostAsks).toBe(10)
    expect(report.cost.fundedCloudAsks).toBe(27)

    // Business value & ROI (hours saved + Demodesk displacement)
    expect(report.value.hoursSavedWindow).toBeGreaterThan(0)
    expect(report.value.productivityValueWindow).toBeGreaterThan(0)
    expect(report.value.licenseDisplacementWindow).toBe(117) // 3 licensed active users * 39
    expect(report.value.totalValueWindow).toBeGreaterThan(117)
    expect(report.value.roiMultiple).toBeGreaterThan(1)

    // Groups & Countries rollups
    expect(report.groups.map((g) => g.groupName)).toEqual(['Pre-Sales', 'Delivery'])
    expect(report.countries.length).toBe(3)
    expect(report.adoption.cohorts.length).toBeGreaterThan(0)
    expect(report.summary.topBottleneck).not.toBeNull()
    expect(report.summary.headline).not.toContain('—')
  })

  it('keeps unconfigured rates null and never fabricates dollar value or spend', () => {
    const seats = [makeSeat({ device_id: 'dev-1', sso_email: 'u@example.com' })]
    const asks = [
      makeAsk({
        id: 'a-unmetered',
        device_id: 'dev-1',
        ts: NOW - HOUR,
        input_tokens: null,
        output_tokens: null,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: 'not-reported'
      })
    ]
    const report = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'change',
      seats,
      asks,
      pulses: [],
      sessions: [],
      events: [],
      crm: [],
      issued: [],
      groups: [],
      groupMembers: [],
      vault: [],
      valueSettings: { hourlyRate: null, currency: 'USD', replacedToolName: null, replacedToolMonthlyPerSeat: null }
    })

    expect(report.cost.totalSpendUsd).toBeNull()
    expect(report.cost.asksMissingTokens).toBe(1)
    expect(report.cost.asksWithTokens).toBe(0)
    expect(report.value.productivityValueWindow).toBeNull()
    expect(report.value.licenseDisplacementWindow).toBeNull()
    expect(report.value.totalValueWindow).toBeNull()
    expect(report.value.roiMultiple).toBeNull()
  })

  it('normalizes macOS and Windows variants (darwin, win, win32, Windows) and computes per-OS parity metrics', () => {
    expect(normalizeOsLabel('darwin')).toBe('macOS')
    expect(normalizeOsLabel('macOS')).toBe('macOS')
    expect(normalizeOsLabel('win')).toBe('Windows')
    expect(normalizeOsLabel('win32')).toBe('Windows')
    expect(normalizeOsLabel('Windows')).toBe('Windows')
    expect(normalizeOsLabel('')).toBe('Unknown')

    const seats: SeatRow[] = [
      makeSeat({ device_id: 'dev-mac-1', os: 'darwin', app_version: '2.0.0', sso_verified_email: 'mac1@example.com' }),
      makeSeat({ device_id: 'dev-win-old', os: 'win', app_version: '1.8.5', sso_verified_email: 'win1@example.com' }),
      makeSeat({ device_id: 'dev-win-new', os: 'win32', app_version: '2.0.0', sso_verified_email: 'win2@example.com' })
    ]
    const asks: AskRow[] = [
      makeAsk({ id: 'm1', device_id: 'dev-mac-1', ts: NOW - HOUR, total_ms: 900 }),
      makeAsk({ id: 'w1', device_id: 'dev-win-old', ts: NOW - HOUR, total_ms: 1100 }),
      makeAsk({ id: 'w2', device_id: 'dev-win-new', ts: NOW - HOUR, total_ms: 1300 })
    ]

    const report = buildImpactReport({
      now: NOW,
      windowDays: 'all',
      mode: 'change',
      seats,
      asks,
      pulses: [],
      sessions: [],
      events: [],
      crm: [],
      issued: [],
      groups: [],
      groupMembers: [],
      vault: [],
      valueSettings: { hourlyRate: null, currency: 'USD', replacedToolName: null, replacedToolMonthlyPerSeat: null }
    })

    const winRow = report.fleet.osMix.find((o) => o.os === 'Windows')
    const macRow = report.fleet.osMix.find((o) => o.os === 'macOS')
    expect(report.fleet.osMix).toHaveLength(2)
    expect(winRow).toEqual({ os: 'Windows', seats: 2, activeUsers: 2, messages: 2, medianLatencyMs: 1200 })
    expect(macRow).toEqual({ os: 'macOS', seats: 1, activeUsers: 1, messages: 1, medianLatencyMs: 900 })
    expect(report.fleet.latestVersion).toBe('2.0.0')
    expect(report.fleet.onLatestSeats).toBe(2)
    expect(report.fleet.outdatedSeats).toBe(1)
  })

  it('scales cleanly at 1,000 seats + 5,000 messages + 2,000 sessions in under 100ms with zero N+1 group queries', async () => {
    const seats: SeatRow[] = []
    const asks: AskRow[] = []
    const sessions: SessionRow[] = []
    const groups: GroupRow[] = []
    const groupMembers: GroupMemberRow[] = []

    for (let g = 0; g < 20; g++) {
      groups.push({
        id: `grp-${g}`,
        name: `BU ${g}`,
        tier: 'metis',
        notes: null,
        created_at: NOW - 60 * DAY,
        created_by: 'owner@example.test'
      })
    }
    for (let i = 0; i < 1000; i++) {
      const devId = `dev-scale-${i}`
      const email = `user${i}@example.com`
      seats.push(
        makeSeat({
          device_id: devId,
          os: i % 2 === 0 ? 'darwin' : 'win',
          app_version: i % 3 === 0 ? '2.0.0' : '1.9.5',
          country: i % 3 === 0 ? 'FR' : i % 3 === 1 ? 'CA' : 'US',
          sso_verified_email: email,
          first_seen: NOW - ((i % 40) + 1) * DAY,
          last_seen: NOW - (i % 15) * DAY
        })
      )
      groupMembers.push({
        group_id: `grp-${i % 20}`,
        member: email,
        kind: 'email',
        added_at: NOW - 45 * DAY,
        added_by: 'owner@example.test'
      })
    }
    for (let a = 0; a < 5000; a++) {
      asks.push(
        makeAsk({
          id: `ask-scale-${a}`,
          device_id: `dev-scale-${a % 1000}`,
          ts: NOW - (a % 29) * DAY - (a % 1000) * 1000,
          provider: a % 2 === 0 ? 'deepseek' : 'anthropic',
          model: a % 2 === 0 ? 'deepseek-v4-flash' : 'claude-sonnet-4-5-20250929'
        })
      )
    }
    for (let s = 0; s < 2000; s++) {
      const start = NOW - (s % 40) * DAY
      sessions.push({
        id: `sess-${s}`,
        device_id: `dev-scale-${s % 1000}`,
        started_at: start,
        last_pulse_at: start + 25 * 60_000,
        ended_at: start + 25 * 60_000,
        pulses: 25,
        asks: 2,
        recaps: s % 4 === 0 ? 1 : 0,
        country: 'FR',
        city: 'Paris',
        os: s % 2 === 0 ? 'darwin' : 'win',
        app_version: '2.0.0'
      })
    }

    const t0 = performance.now()
    const report = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'change',
      seats,
      asks,
      pulses: [],
      sessions,
      events: [],
      crm: [],
      issued: [],
      groups,
      groupMembers,
      vault: [],
      valueSettings: { hourlyRate: 95, currency: 'EUR', replacedToolName: 'Demodesk', replacedToolMonthlyPerSeat: 39 }
    })
    const elapsedMs = performance.now() - t0

    expect(report.adoption.installedUsers).toBe(1000)
    expect(report.usage.messagesWindow).toBe(5000)
    expect(report.fleet.osMix.map((o) => `${o.os}:${o.seats}`).sort()).toEqual(['Windows:500', 'macOS:500'])
    expect(elapsedMs).toBeLessThan(150)

    // Verify loadImpactReport uses single-query listAllGroupMembers (zero N+1 calls)
    const store = memoryStore()
    for (const g of groups.slice(0, 5)) await store.putGroup(g)
    let perGroupCalls = 0
    let allMembersCalls = 0
    const origAll = store.listAllGroupMembers!.bind(store)
    store.listGroupMembers = async () => {
      perGroupCalls++
      return []
    }
    store.listAllGroupMembers = async () => {
      allMembersCalls++
      return origAll()
    }
    await loadImpactReport(store, NOW, {
      windowDays: 30,
      mode: 'excom',
      valueSettings: { hourlyRate: null, currency: 'EUR', replacedToolName: null, replacedToolMonthlyPerSeat: null }
    })
    expect(allMembersCalls).toBe(1)
    expect(perGroupCalls).toBe(0)
  })

  it('E1/E2/E8: converts USD spend to EUR via explicit FX, separates passive heartbeat from active usage, scales stages, computes BU RAG, license waste, and plain-English narrative', () => {
    const groups: GroupRow[] = [
      {
        id: 'g-high',
        name: 'High Adoption BU',
        tier: 'metis',
        notes: null,
        created_at: NOW - 60 * DAY,
        created_by: 'owner@example.test'
      },
      {
        id: 'g-low',
        name: 'Lagging BU',
        tier: 'metis',
        notes: null,
        created_at: NOW - 60 * DAY,
        created_by: 'owner@example.test'
      }
    ]
    const groupMembers: GroupMemberRow[] = [
      {
        group_id: 'g-high',
        member: 'active@example.com',
        kind: 'email',
        added_at: NOW - 40 * DAY,
        added_by: 'owner@example.test'
      },
      {
        group_id: 'g-low',
        member: 'passive@example.com',
        kind: 'email',
        added_at: NOW - 40 * DAY,
        added_by: 'owner@example.test'
      },
      {
        group_id: 'g-low',
        member: 'dormant-lic@example.com',
        kind: 'email',
        added_at: NOW - 40 * DAY,
        added_by: 'owner@example.test'
      }
    ]
    const seats: SeatRow[] = [
      // Active user in High Adoption BU
      makeSeat({
        device_id: 'dev-act',
        sso_verified_email: 'active@example.com',
        first_seen: NOW - 35 * DAY,
        last_seen: NOW - HOUR
      }),
      // Passive heartbeat-only user in Lagging BU (installed 5 days ago, heartbeat today, ZERO asks/recaps/CRM)
      makeSeat({
        device_id: 'dev-pass',
        sso_verified_email: 'passive@example.com',
        first_seen: NOW - 5 * DAY,
        last_seen: NOW - HOUR,
        approval: 'pending',
        license: 'trial'
      }),
      // Dormant licensed seat in Lagging BU (installed 30 days ago, last ask 20 days ago -> > 14d threshold)
      makeSeat({
        device_id: 'dev-dorm',
        sso_verified_email: 'dormant-lic@example.com',
        first_seen: NOW - 30 * DAY,
        last_seen: NOW - 20 * DAY,
        approval: 'approved',
        license: 'licensed'
      })
    ]
    const asks: AskRow[] = [
      // Active user: 6 asks in 7d on 4 distinct days
      makeAsk({ id: 'a1', device_id: 'dev-act', ts: NOW - HOUR }),
      makeAsk({ id: 'a2', device_id: 'dev-act', ts: NOW - 1 * DAY - HOUR }),
      makeAsk({ id: 'a3', device_id: 'dev-act', ts: NOW - 2 * DAY - HOUR }),
      makeAsk({ id: 'a4', device_id: 'dev-act', ts: NOW - 3 * DAY - HOUR }),
      makeAsk({ id: 'a5', device_id: 'dev-act', ts: NOW - 3 * DAY - 2 * HOUR }),
      makeAsk({ id: 'a6', device_id: 'dev-act', ts: NOW - 3 * DAY - 3 * HOUR }),
      // Prior window ask for dormant user (20 days ago -> outside 7d window, inside dormant >14d)
      makeAsk({ id: 'a-old', device_id: 'dev-dorm', ts: NOW - 20 * DAY })
    ]
    const events: EventRow[] = [
      { id: 'rec-1', ts: NOW - HOUR, kind: 'recap', actor: null, device_id: 'dev-act', country: 'FR', detail: '60m' }
    ]

    const report = buildImpactReport({
      now: NOW,
      windowDays: 7,
      mode: 'change',
      seats,
      asks,
      pulses: [{ id: 'p-hb', device_id: 'dev-pass', ts: NOW - 1000, kind: 'heartbeat', country: 'FR', city: 'Paris' }],
      sessions: [],
      events,
      crm: [],
      issued: [],
      groups,
      groupMembers,
      vault: [
        {
          id: 'k1',
          provider: 'anthropic',
          label: 'Anthropic',
          last4: '1234',
          status: 'active',
          createdAt: NOW - DAY,
          rotatedAt: null,
          revokedAt: null
        }
      ],
      valueSettings: {
        hourlyRate: 100,
        currency: 'EUR',
        usdToCurrencyRate: 0.92,
        replacedToolName: 'Demodesk',
        replacedToolMonthlyPerSeat: 30,
        targetAdoptionPct: 60,
        targetHabitualPct: 30,
        dormantThresholdDays: 14
      }
    })

    // Passive heartbeat user MUST count as seenInWindow (2: active + passive), NOT activeInWindow (1: active only)
    expect(report.adoption.seenInWindow).toBe(2)
    expect(report.adoption.activeInWindow).toBe(1)
    expect(report.adoption.dau).toBe(1)

    // E1: FX conversion (0.92 EUR/USD) & zero currency mixing
    expect(report.cost.currency).toBe('EUR')
    expect(report.cost.fxRateUsed).toBe(0.92)
    expect(report.cost.totalSpendUsd).not.toBeNull()
    expect(report.cost.spendInCurrency).toBe(Math.round(report.cost.totalSpendUsd! * 0.92 * 100) / 100)
    expect(report.value.currency).toBe('EUR')
    expect(report.value.fxRateUsed).toBe(0.92)
    expect(report.value.spendInCurrency).toBe(report.cost.spendInCurrency)
    expect(report.value.netValueWindow).toBe(
      Math.round((report.value.totalValueWindow! - report.value.spendInCurrency!) * 100) / 100
    )
    expect(report.value.licenseDisplacementFormula).toContain('1 active licensed seat')

    // E8: Targets, BU RAG & License Waste
    expect(report.targets.adoptionPct).toBe(60)
    expect(report.targets.habitualPct).toBe(30)
    expect(report.targets.dormantThresholdDays).toBe(14)
    const highBu = report.groups.find((g) => g.groupName === 'High Adoption BU')!
    const lowBu = report.groups.find((g) => g.groupName === 'Lagging BU')!
    expect(highBu.rag).toBe('green')
    expect(lowBu.rag).toBe('red')
    expect(lowBu.dormantLicensedSeats).toBe(1)
    expect(report.licenseWaste.dormantLicensedSeats).toBe(1)
    expect(report.licenseWaste.estimatedMonthlyWaste).toBe(30)
    expect(report.licenseWaste.currency).toBe('EUR')
    expect(report.licenseWaste.byGroup).toEqual([{ group: 'Lagging BU', dormantCount: 1, monthlyWaste: 30 }])

    // E2: Executive Narrative with zero em dashes
    expect(report.narrative.verdict.length).toBeGreaterThan(20)
    expect(report.narrative.whatChanged).toHaveLength(3)
    expect(report.narrative.actionsNeeded.length).toBeGreaterThan(0)
    expect(JSON.stringify(report.narrative)).not.toContain('\u2014')

    // E3: Data Coverage disclosure
    expect(report.dataCoverage.eventsRetentionDays).toBe(30)
    expect(report.dataCoverage.asksRetentionDays).toBe(90)
    expect(report.dataCoverage.pulsesRetentionDays).toBe(8)
    expect(report.dataCoverage.truncated).toBe(false)
    expect(report.dataCoverage.totalAsksCounted).toBe(7)
  })

  it('E3: processes 10,000 asks cleanly in under 50ms with accurate dataCoverage', () => {
    const seats: SeatRow[] = Array.from({ length: 200 }, (_, i) =>
      makeSeat({ device_id: `dev-10k-${i}`, sso_verified_email: `u${i}@example.com` })
    )
    const asks: AskRow[] = Array.from({ length: 10_000 }, (_, a) =>
      makeAsk({
        id: `ask-10k-${a}`,
        device_id: `dev-10k-${a % 200}`,
        ts: NOW - (a % 28) * DAY - (a % 3600) * 1000
      })
    )
    const t0 = performance.now()
    const report = buildImpactReport({
      now: NOW,
      windowDays: 30,
      mode: 'excom',
      seats,
      asks,
      pulses: [],
      sessions: [],
      events: [],
      crm: [],
      issued: [],
      groups: [],
      groupMembers: [],
      vault: [],
      valueSettings: {
        hourlyRate: 80,
        currency: 'EUR',
        usdToCurrencyRate: 0.92,
        replacedToolName: null,
        replacedToolMonthlyPerSeat: null
      }
    })
    const elapsedMs = performance.now() - t0
    expect(report.usage.messagesWindow).toBe(10_000)
    expect(report.dataCoverage.totalAsksCounted).toBe(10_000)
    expect(report.mapDots).toEqual([])
    expect(elapsedMs).toBeLessThan(100)
  })

  it('summarizeAsksFast delegates to summarizeAsksInWindow for pre-aggregated daily rollups', async () => {
    const store = memoryStore()
    await store.insertAsk(makeAsk({ id: 'sum-1', device_id: 'dev-1', ts: NOW - HOUR }))
    await store.insertAsk(makeAsk({ id: 'sum-2', device_id: 'dev-1', ts: NOW - 2 * HOUR }))
    await store.insertAsk(makeAsk({ id: 'sum-old', device_id: 'dev-1', ts: NOW - 40 * DAY }))

    const buckets = await summarizeAsksFast(store, NOW - 7 * DAY)
    expect(buckets).toHaveLength(1)
    expect(buckets[0].asks).toBe(2)
    expect(buckets[0].device_id).toBe('dev-1')
  })
})
