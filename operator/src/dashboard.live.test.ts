import { describe, expect, it } from 'vitest'
import { buildDashboard, buildLiveSnapshot } from './dashboard'
import { memoryStore, type AskRow, type SeatRow } from './store'

const NOW = 1_725_000_000_000

function seat(overrides: Partial<SeatRow> & Pick<SeatRow, 'device_id'>): SeatRow {
  return {
    seat_hash: 'seat',
    os: 'darwin',
    app_version: '1.8.5',
    first_seen: NOW - 3_600_000,
    last_seen: NOW,
    country: 'CA',
    city: 'Longueuil',
    lat: 45.5,
    lon: -73.5,
    last_index_at: null,
    hostname: 'Example-MacBook-Pro',
    sso_email: 'admin@example.test',
    license: 'licensed',
    approval: 'approved',
    ...overrides
  }
}

function ask(overrides: Partial<AskRow> & Pick<AskRow, 'id'>): AskRow {
  return {
    device_id: 'dev-a',
    ts: NOW - 60_000,
    mode: 'answer',
    skill_id: null,
    skill_version: null,
    provider: 'anthropic',
    model: null,
    ttft_ms: null,
    total_ms: null,
    input_tokens: null,
    output_tokens: null,
    cache_read: null,
    cache_write: null,
    cache_uncached: null,
    cache_status: null,
    cache_ttl: null,
    outcome: null,
    rating: null,
    prompt_cipher: null,
    prompt_iv: null,
    preview: null,
    question_type: null,
    ...overrides
  }
}

describe('buildLiveSnapshot', () => {
  it('returns a compact, bounded snapshot for polling', async () => {
    const store = memoryStore()
    await store.upsertSeat(seat({ device_id: 'dev-a' }))
    await store.touchSession(
      'dev-a',
      NOW - 60_000,
      'heartbeat',
      { country: 'CA', city: 'Longueuil' },
      { os: 'darwin', app_version: '1.8.5' }
    )
    await store.insertEvent({
      id: 'e1',
      ts: NOW,
      kind: 'heartbeat',
      actor: null,
      device_id: 'dev-a',
      country: 'CA',
      detail: null
    })
    await store.insertAsk(ask({ id: 'a1' }))

    const snap = await buildLiveSnapshot(store, NOW)
    expect(snap.liveSeats).toBe(1)
    expect(snap.seats30m).toBe(1)
    expect(snap.kpis.live).toBe(1)
    expect(snap.kpis.asksToday).toBe(1)
    expect(snap.events.length).toBeGreaterThan(0)
    expect(snap.liveSeatsTable).toHaveLength(1)
    expect(snap.liveSeatsTable[0]).toMatchObject({
      deviceId: 'dev-a',
      hostname: 'Example-MacBook-Pro',
      city: 'Longueuil'
    })
    expect(snap.liveSeatsTable[0].sessionStarted).toBe(NOW - 60_000)
    expect(typeof snap.generation).toBe('number')
  })

  it('generation is stable for identical input and changes when the underlying data changes', async () => {
    const store = memoryStore()
    await store.upsertSeat(seat({ device_id: 'dev-a' }))
    const snap1 = await buildLiveSnapshot(store, NOW)
    const snap2 = await buildLiveSnapshot(store, NOW)
    expect(snap2.generation).toBe(snap1.generation)
    await store.insertAsk(ask({ id: 'a1' }))
    const snap3 = await buildLiveSnapshot(store, NOW)
    expect(snap3.generation).not.toBe(snap1.generation)
  })

  it('never touches unbounded history: an old ask outside the day window does not appear in asksToday', async () => {
    const store = memoryStore()
    await store.insertAsk(ask({ id: 'old', ts: NOW - 30 * 24 * 60 * 60 * 1000 }))
    const snap = await buildLiveSnapshot(store, NOW)
    expect(snap.kpis.asksToday).toBe(0)
    expect(snap.badges).toEqual({ licenses: 0, notifications: 0, connectors: 0 })
  })

  it('E10/E11: computes live badges and proactive dashboard anomalies (expiring licenses, outdated fleet, failing connectors, LLM error rate, speech warning)', async () => {
    const store = memoryStore()
    const DAY = 24 * 60 * 60 * 1000
    // 3 seats, 2 on older version (67% outdated > 20%)
    await store.upsertSeat(seat({ device_id: 'dev-1', app_version: '2.2.0', approval: 'pending' }))
    await store.upsertSeat(seat({ device_id: 'dev-2', app_version: '2.0.0', approval: 'approved' }))
    await store.upsertSeat(seat({ device_id: 'dev-3', app_version: '2.0.0', approval: 'approved' }))
    // 1 expiring license within 7d
    await store.putIssuedLicense({
      jti: 'lic-exp-1',
      last4: 'ab12',
      key_hash: 'h',
      days: 30,
      iat: Math.floor((NOW - 25 * DAY) / 1000),
      exp: Math.floor((NOW + 3 * DAY) / 1000),
      revoked: 0,
      created_at: NOW - 25 * DAY,
      created_by: 'owner@example.test'
    })
    // 1 failing connector
    await store.putIntegration({
      id: 'int-1',
      kind: 'hubspot',
      label: 'HubSpot CRM',
      base_url: null,
      cipher: null,
      iv: null,
      last4: 'zz99',
      scope_json: '{}',
      status: 'active',
      created_at: NOW - DAY,
      created_by: 'owner@example.test',
      rotated_at: null,
      revoked_at: null,
      last_used_at: null,
      uses: 1,
      last_test_at: NOW - 1000,
      last_test_json: JSON.stringify({ ok: false })
    } as unknown as import('./store').IntegrationRow)
    // 6 asks with 2 errors (33.3% > 5%)
    for (let i = 0; i < 4; i++) await store.insertAsk(ask({ id: `ok-${i}`, outcome: 'answered' }))
    for (let i = 0; i < 2; i++) await store.insertAsk(ask({ id: `err-${i}`, outcome: 'error' }))

    const snap = await buildLiveSnapshot(store, NOW)
    expect(snap.badges).toEqual({
      licenses: 2, // 1 pending approval + 1 expiring 7d
      notifications: 1, // 1 pending seat notice
      connectors: 1 // 1 failing connector
    })

    const dash = await buildDashboard(
      store,
      'owner@example.test',
      NOW,
      undefined,
      undefined,
      { hourlyRate: 90, currency: 'EUR', usdToCurrencyRate: 0.92 },
      undefined,
      undefined,
      { role: 'owner', speechReadinessWarning: 'Speech relay binding missing' }
    )
    const ids = dash.anomalies.map((a) => a.id)
    expect(ids).toContain('expiring-licenses-7d')
    expect(ids).toContain('outdated-fleet')
    expect(ids).toContain('failing-connectors')
    expect(ids).toContain('high-llm-error-rate')
    expect(ids).toContain('speech-readiness')
    expect(dash.role).toBe('owner')
    expect(dash.roi.currency).toBe('EUR')
    expect(dash.roi.fxRateUsed).toBe(0.92)
    expect(JSON.stringify(dash.anomalies)).not.toContain('\u2014')
  })
})

describe('DashboardPayload.questions', () => {
  it('aggregates question types overall and by mode, with honest coverage', async () => {
    const store = memoryStore()
    await store.upsertSeat(seat({ device_id: 'dev-a' }))
    await store.insertAsk(ask({ id: 'a1', mode: 'answer', question_type: 'factual' }))
    await store.insertAsk(ask({ id: 'a2', mode: 'answer', question_type: 'factual' }))
    await store.insertAsk(ask({ id: 'a3', mode: 'interview', question_type: 'behavioral' }))
    await store.insertAsk(ask({ id: 'a4', mode: 'interview', question_type: null }))

    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.questions.mix.total).toBe(4)
    expect(dash.questions.mix.classified).toBe(3)
    expect(dash.questions.coverage).toBeCloseTo(0.75)
    const answerMode = dash.questions.byMode.find((m) => m.mode === 'answer')
    expect(answerMode?.mix.bars).toEqual([{ type: 'factual', label: 'Factual', count: 2 }])
    const interviewMode = dash.questions.byMode.find((m) => m.mode === 'interview')
    expect(interviewMode?.mix.classified).toBe(1)
    expect(interviewMode?.mix.total).toBe(2)
  })

  it('reports zero/null honestly when no asks carry a type', async () => {
    const dash = await buildDashboard(memoryStore(), 'owner@example.test', NOW)
    expect(dash.questions.mix.total).toBe(0)
    expect(dash.questions.mix.coverage).toBeNull()
    expect(dash.questions.byMode).toEqual([])
    expect(dash.roi.aiSpendSub).toBe('AI requests · not reported')
    expect(dash.roi.valueSub).toBe('AI requests · not reported')
  })

  it('includeImpact: false skips listAsksUncapped 50k scan while preserving KPIs, licenses, and geo', async () => {
    const base = memoryStore()
    await base.upsertSeat(seat({ device_id: 'dev-fast-1' }))
    let uncappedCalled = 0
    const spyStore = {
      ...base,
      async listAsksUncapped(since?: number, maxRows?: number) {
        uncappedCalled++
        return base.listAsksUncapped!(since, maxRows)
      }
    }
    const dash = await buildDashboard(
      spyStore,
      'owner@example.test',
      NOW,
      undefined,
      undefined,
      { hourlyRate: 95, currency: 'USD', usdToCurrencyRate: 1.0 },
      undefined,
      undefined,
      { includeImpact: false }
    )
    expect(uncappedCalled).toBe(0)
    expect(dash.kpis.live).toBe(1)
    expect(dash.licenses.rows).toHaveLength(1)
    expect(dash.geo).toHaveLength(1)
    expect(dash.roi.currency).toBe('USD')
    expect(dash.roi.fxRateUsed).toBe(1.0)
  })
})
