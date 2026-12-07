import { describe, expect, it } from 'vitest'
import { buildImpactReport, stripImpactForExcom } from './impact'
import type { AskRow, EventRow, GroupMemberRow, GroupRow, IssuedLicenseRow, PulseRow, SeatRow, SessionRow } from './store'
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
      vault: [{ id: 'k1', provider: 'anthropic', label: 'Anthropic', last4: '1234', status: 'active', createdAt: NOW - DAY, rotatedAt: null, revokedAt: null }],
      valueSettings: { hourlyRate: 100, currency: 'EUR', replacedToolName: 'Demodesk', replacedToolMonthlyPerSeat: 39 }
    })

    const rawChange = JSON.stringify(changeReport)
    expect(rawChange).not.toContain('SECRET_CIPHER_SENTINEL')
    expect(rawChange).not.toContain('SECRET_IV_SENTINEL')
    expect(rawChange).not.toContain('TOP_SECRET_USER_QUESTION_BODY')
    expect(rawChange).not.toContain('CONFIDENTIAL_MEETING_TEXT_SENTINEL')
    expect(changeReport.zeroContentGuaranteed).toBe(true)
    expect(changeReport.users).toHaveLength(1)

    const excomReport = stripImpactForExcom(changeReport)
    const rawExcom = JSON.stringify(excomReport)
    expect(excomReport.privacyMode).toBe('excom-aggregated')
    expect(excomReport.users).toEqual([])
    expect(rawExcom).not.toContain('alice@example.com')
    expect(rawExcom).not.toContain('mac-dev-1')
    expect(rawExcom).not.toContain('dev-1')
  })

  it('deduplicates multi-device users, excludes synthetic usage-* seats, and computes funnel + cohorts + ROI honestly', () => {
    const groups: GroupRow[] = [
      { id: 'g-sales', name: 'Pre-Sales', tier: 'metis', notes: null, created_at: NOW - 40 * DAY, created_by: 'owner@example.test' },
      { id: 'g-deliv', name: 'Delivery', tier: 'metis', notes: null, created_at: NOW - 40 * DAY, created_by: 'owner@example.test' }
    ]
    const groupMembers: GroupMemberRow[] = [
      { group_id: 'g-sales', member: 'champ@example.com', kind: 'email', added_at: NOW - 30 * DAY, added_by: 'owner@example.test' },
      { group_id: 'g-sales', member: 'habit@example.com', kind: 'email', added_at: NOW - 30 * DAY, added_by: 'owner@example.test' },
      { group_id: 'g-deliv', member: 'dormant@example.com', kind: 'email', added_at: NOW - 30 * DAY, added_by: 'owner@example.test' },
      { group_id: 'g-deliv', member: 'invited@example.com', kind: 'email', added_at: NOW - 10 * DAY, added_by: 'owner@example.test' }
    ]
    const seats: SeatRow[] = [
      // Same person on 2 devices -> counts as 1 Champion user
      makeSeat({ device_id: 'dev-c1', sso_verified_email: 'champ@example.com', first_seen: NOW - 21 * DAY, last_seen: NOW - HOUR, country: 'FR' }),
      makeSeat({ device_id: 'dev-c2', sso_verified_email: 'champ@example.com', first_seen: NOW - 10 * DAY, last_seen: NOW - 2 * HOUR, country: 'FR', os: 'win32' }),
      // Habitual user (active in last 7d, not last 24h)
      makeSeat({ device_id: 'dev-h1', sso_verified_email: 'habit@example.com', first_seen: NOW - 14 * DAY, last_seen: NOW - 2 * DAY, country: 'CA' }),
      // Dormant user (silent > 7d)
      makeSeat({ device_id: 'dev-d1', sso_verified_email: 'dormant@example.com', first_seen: NOW - 25 * DAY, last_seen: NOW - 12 * DAY, country: 'US' }),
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
        asks.push(makeAsk({ id: `a-h-${d}-${m}`, device_id: 'dev-h1', ts: ts + m * 1000, provider: 'claude-cli', model: 'claude-sonnet-4-5-20250929' }))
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
        id: 'crm-1', device_id: 'dev-c1', ts: NOW - 2 * DAY, status: 'success', title: 'Deal',
        connector: 'hubspot', meeting_file: null, meeting_hash: null, last_error: null, retry_requested: 0,
        attempt: 1, latency_ms: 210, remote_id: 'r1', remote_url: null, action: 'note'
      },
      {
        id: 'crm-2', device_id: 'dev-h1', ts: NOW - 3 * DAY, status: 'failed', title: 'Deal 2',
        connector: 'hubspot', meeting_file: null, meeting_hash: null, last_error: 'timeout', retry_requested: 0,
        attempt: 1, latency_ms: 500, remote_id: null, remote_url: null, action: 'note'
      }
    ]
    const sessions: SessionRow[] = [
      {
        id: 's-1', device_id: 'dev-c1', started_at: NOW - 2 * DAY, last_pulse_at: NOW - 2 * DAY + 30 * 60_000,
        ended_at: NOW - 2 * DAY + 30 * 60_000, pulses: 30, asks: 4, recaps: 1, country: 'FR', city: 'Paris', os: 'darwin', app_version: '2.1.0'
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
      vault: [{ id: 'k1', provider: 'anthropic', label: 'Anthropic', last4: '1234', status: 'active', createdAt: NOW - DAY, rotatedAt: null, revokedAt: null }],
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
})
