import { describe, expect, it } from 'vitest'
import { buildDashboard } from './dashboard'
import { memoryStore, type AskRow } from './store'

const NOW = 1_725_000_000_000

function ask(partial: Partial<AskRow> & Pick<AskRow, 'id' | 'provider' | 'mode'>): AskRow {
  return {
    device_id: 'dev-a',
    ts: NOW - 60_000,
    skill_id: null,
    skill_version: null,
    model: 'claude-sonnet',
    ttft_ms: 200,
    total_ms: 18000,
    input_tokens: 100,
    output_tokens: 20,
    cache_read: 0,
    cache_write: 0,
    cache_uncached: 100,
    cache_status: 'write',
    cache_ttl: null,
    outcome: null,
    rating: null,
    prompt_cipher: null,
    prompt_iv: null,
    preview: 'interview ask',
    ...partial
  }
}

describe('ROI and licenses from real D1 ingest only', () => {
  it('hides usage-import seats and fails loud when no real licenses exist', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'usage-deepseek-amaris',
      seat_hash: 'import',
      os: 'unknown',
      app_version: 'usage-import',
      first_seen: NOW,
      last_seen: NOW,
      country: null,
      city: null,
      lat: null,
      lon: null,
      last_index_at: null,
      hostname: null,
      sso_email: null,
      license: null
    })
    await store.insertAsk(
      ask({
        id: 'usage-1',
        device_id: 'usage-deepseek-amaris',
        provider: 'deepseek',
        mode: 'usage-import',
        cache_read: 1000,
        cache_uncached: 40
      })
    )
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.profiles).toEqual([])
    expect(dash.licenses.empty).toBe(true)
    expect(dash.licenses.error).toBe('No licenses in D1')
    expect(dash.roi.liveSeats).toBe(0)
    expect(dash.roi.seats30m).toBe(0)
    expect(dash.roi.asksToday).toBeGreaterThanOrEqual(0)
    expect(dash.roi.source).toBe('d1.asks+d1.seats')
    expect(dash.roi.costToday).not.toBe('$0')
    expect(dash.map.empty).toBe(true)
  })

  it('lists real heartbeat seats with license + approval and real ROI', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'dev-a',
      seat_hash: 'seat',
      os: 'darwin',
      app_version: '1.8.3',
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
      approval: 'approved'
    })
    await store.insertAsk(ask({ id: 'op-1', provider: 'anthropic', mode: 'answer', cache_read: 800, cache_uncached: 40 }))
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.liveSeats).toBe(1)
    expect(dash.roi.seats30m).toBe(1)
    expect(dash.kpis.live).toBe(1)
    expect(dash.licenses.empty).toBe(false)
    expect(dash.licenses.rows[0]?.approval).toBe('approved')
    expect(dash.licenses.rows[0]?.license).toBe('licensed')
    expect(dash.profiles[0]?.hostname).toBe('Example-MacBook-Pro')
    expect(dash.profiles[0]?.email).toBe('admin@example.test')
    expect(dash.profiles[0]?.city).toBe('Longueuil')
    expect(dash.geo[0]).toMatchObject({
      country: 'CA',
      city: 'Longueuil',
      count: 1,
      unique_sessions: 1
    })
    expect(dash.roi.cacheHit).not.toBeNull()
    expect(dash.roi.costToday).not.toBe('$0')
    expect(dash.gateway.rows.some((r) => r.provider === 'anthropic')).toBe(true)
    expect(dash.roi.approved).toBe(1)
    expect(dash.roi.timeSaved).toBe('not reported')
    expect(dash.roi.timeSavedSub).toBe('no recaps ingested')
    expect(dash.roi.value).not.toBe('$0')
    // Events table shows stored events only now (section 10): a bare upsertSeat with no real
    // ingest writes no event row, so there is no synthesized 'live'/'seen' presence pseudo-event.
    expect(dash.events.some((e) => e.name === 'live' || e.name === 'seen')).toBe(false)
    expect(
      dash.events.some(
        (e) =>
          e.name === 'ask' &&
          e.hostname === 'Example-MacBook-Pro' &&
          e.chips.some((c) => c.key === 'city' && c.value === 'Longueuil') &&
          e.chips.some((c) => c.key === 'device')
      )
    ).toBe(true)
    expect(dash.notices.every((n) => 'profile' in n && 'city' in n && 'os' in n)).toBe(true)
  })

  it('shows licensed · last4 when an active issued license is bound even if the seat row says unlicensed', async () => {
    const store = memoryStore()
    await store.putIssuedLicense({
      jti: '626f3683991c12c6',
      last4: 'ZRl4',
      key_hash: 'hash',
      days: 7,
      iat: Math.floor(NOW / 1000),
      exp: Math.floor(NOW / 1000) + 7 * 24 * 60 * 60,
      revoked: 0,
      created_at: NOW,
      created_by: 'owner@example.test',
      activated_device: 'baa2dc6edd670a9894ed402b5a9b9246',
      activated_at: NOW
    })
    await store.upsertSeat({
      device_id: 'baa2dc6edd670a9894ed402b5a9b9246',
      seat_hash: 'seat',
      os: 'darwin',
      app_version: '1.8.6',
      first_seen: NOW - 3_600_000,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      lat: 45.5,
      lon: -73.5,
      last_index_at: null,
      hostname: 'Totos-Mac.local',
      sso_email: null,
      license: 'unlicensed · ZRl4',
      approval: 'pending',
      license_jti: '626f3683991c12c6'
    })
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.licenses.empty).toBe(false)
    expect(dash.licenses.rows[0]?.hostname).toBe('Totos-Mac.local')
    expect(dash.licenses.rows[0]?.license).toBe('licensed · ZRl4')
    expect(dash.licenses.rows[0]?.keysAuthorized).toBe(true)
    expect(dash.roi.licensed).toBe(1)
    expect(dash.profiles[0]?.license).toBe('licensed · ZRl4')
  })

  it('does not invent cost when no asks were ingested', async () => {
    const dash = await buildDashboard(memoryStore(), 'owner@example.test', NOW)
    expect(dash.roi.costToday).toBeNull()
    expect(dash.roi.cost7d).toBeNull()
    expect(dash.roi.cacheHit).toBeNull()
    expect(dash.roi.liveSeats).toBe(0)
    expect(dash.roi.seats30m).toBe(0)
    expect(dash.licenses.empty).toBe(true)
    expect(dash.roi.timeSaved).toBe('not reported')
    expect(dash.roi.value).toBe('not reported')
    expect(dash.roi.portalCf).toBe('not reported')
    expect(dash.roi.portalDirect).toBe('not reported')
    expect(dash.roi.portalCf).not.toBe('$0')
    expect(dash.roi.portalDirect).not.toBe('$0')
  })

  it('splits portal-cf vs portal-direct list-price estimates and never invents $0', async () => {
    const store = memoryStore()
    await store.insertAsk(
      ask({
        id: 'cf-1',
        provider: 'cloudflare',
        mode: 'operator',
        model: '@cf/deepseek-ai/deepseek-v4-flash-0731',
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: 'portal-cf'
      })
    )
    await store.insertAsk(
      ask({
        id: 'ds-1',
        provider: 'deepseek',
        mode: 'operator',
        model: 'deepseek-v4-flash',
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: 'portal-direct'
      })
    )
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.portalCf).toMatch(/tok/)
    expect(dash.roi.portalCf).toMatch(/estimate, list price/)
    expect(dash.roi.portalCf).not.toBe('$0')
    expect(dash.roi.portalDirect).toMatch(/tok/)
    expect(dash.roi.portalDirect).toMatch(/estimate, list price/)
    expect(dash.roi.portalDirect).not.toBe('$0')
    expect(dash.roi.portalCf).not.toEqual(dash.roi.portalDirect)
  })

  it('sums portal-direct tokens across devices/licenses (500+500=1000) and never tok · not reported', async () => {
    const store = memoryStore()
    await store.insertAsk(
      ask({
        id: 'lic-a-ask',
        device_id: 'device-license-a',
        provider: 'deepseek',
        mode: 'operator',
        model: 'no-list-price-model',
        input_tokens: 500,
        output_tokens: 0,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: 'portal-direct'
      })
    )
    await store.insertAsk(
      ask({
        id: 'lic-b-ask',
        device_id: 'device-license-b',
        provider: 'deepseek',
        mode: 'operator',
        model: 'no-list-price-model',
        input_tokens: 500,
        output_tokens: 0,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: 'portal-direct'
      })
    )
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.portalDirect).toBe('1000 tok')
    expect(dash.roi.portalDirect).not.toMatch(/tok · not reported/)
    expect(dash.roi.portalDirect).not.toContain('not reported')
    expect(dash.ops.tokens).toBe(1000)
    expect(dash.ops.apiCalls).toBe(2)
  })

  it('infers portal path from provider when path_tag is missing (legacy fleet rows)', async () => {
    const store = memoryStore()
    await store.insertAsk(
      ask({
        id: 'legacy-cf',
        provider: 'cloudflare',
        mode: 'operator',
        model: '@cf/deepseek-ai/deepseek-v4-flash-0731',
        input_tokens: 100,
        output_tokens: 50,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: null
      })
    )
    await store.insertAsk(
      ask({
        id: 'legacy-ds',
        provider: 'deepseek',
        mode: 'operator',
        model: 'deepseek-v4-flash',
        input_tokens: 200,
        output_tokens: 25,
        cache_read: null,
        cache_write: null,
        cache_uncached: null,
        cache_status: null,
        path_tag: null
      })
    )
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.portalCf).toMatch(/150 tok/)
    expect(dash.roi.portalDirect).toMatch(/225 tok/)
    expect(dash.roi.portalCf).not.toMatch(/tok · not reported/)
    expect(dash.roi.portalDirect).not.toMatch(/tok · not reported/)
    expect(dash.ops.tokens).toBe(375)
  })

  it('credits time saved from recap minutes and keeps value from asks', async () => {
    const store = memoryStore()
    await store.insertEvent({
      id: 'recap-1',
      ts: NOW,
      kind: 'recap',
      actor: 'admin@example.test',
      device_id: 'dev-a',
      country: 'CA',
      detail: '60m'
    })
    await store.insertAsk(ask({ id: 'op-2', provider: 'anthropic', mode: 'answer' }))
    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.timeSaved).toBe('12 min')
    expect(dash.roi.timeSavedSub).toBe('1 recaps · estimate')
    expect(dash.roi.value).not.toBe('not reported')
    expect(dash.roi.value).not.toBe('$0')
  })

  it('uses complete 7d counts and token coverage while identifying capped cost samples', async () => {
    const store = memoryStore()
    const day = 24 * 60 * 60 * 1000
    await store.putVaultKey({
      id: 'funded-deepseek', provider: 'deepseek', label: 'fixture', last4: 'test',
      cipher: 'fixture', iv: 'fixture', status: 'active', created_at: NOW,
      created_by: 'owner@example.test', rotated_at: null, revoked_at: null
    })
    for (let i = 0; i < 2000; i++) {
      await store.insertAsk(ask({
        id: `recent-${i}`, ts: NOW - i,
        provider: i === 0 ? 'deepseek' : 'claude-cli',
        model: i === 0 ? 'deepseek-v4-flash' : 'no-list-price-model',
        input_tokens: i === 0 ? 1_000_000 : null,
        output_tokens: i === 0 ? 1_000_000 : null,
        cache_read: null, cache_write: null, cache_uncached: null, cache_status: null
      }))
    }
    await store.insertAsk(ask({
      id: 'hidden-known', ts: NOW - 60_000, provider: 'deepseek',
      model: 'deepseek-v4-flash', input_tokens: 10, output_tokens: 5,
      cache_read: null, cache_write: null, cache_uncached: null, cache_status: null
    }))
    await store.insertAsk(ask({
      id: 'week-only', ts: NOW - 2 * day, provider: 'claude-cli',
      input_tokens: null, output_tokens: null,
      cache_read: null, cache_write: null, cache_uncached: null, cache_status: null
    }))
    await store.insertAsk(ask({ id: 'old', ts: NOW - 8 * day, provider: 'claude-cli' }))
    await store.insertAsk(ask({ id: 'future', ts: NOW + 1, provider: 'claude-cli' }))
    await store.insertAsk(ask({
      id: 'recent-0', ts: NOW, provider: 'deepseek', mode: 'answer', model: null,
      input_tokens: null, output_tokens: null,
      cache_read: null, cache_write: null, cache_uncached: null, cache_status: null
    }))

    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    expect(dash.roi.asksToday).toBe(2001)
    expect(dash.ops.apiCalls).toBe(2002)
    expect(dash.ops.tokens).toBe(2_000_015)
    expect(dash.ops.asksWithTokens).toBe(2)
    expect(dash.ops.asksMissingTokens).toBe(2000)
    expect(dash.ops.asksWithTokens + dash.ops.asksMissingTokens).toBe(dash.ops.apiCalls)
    expect(dash.ops.cliAsks).toBe(2000)
    expect(dash.ops.operatorAsks).toBe(2)
    expect(dash.kpis.cost7d).toContain('sample')
    expect(dash.roi.valueSub).toContain('sample')
    expect(dash.roi.portalDirect).toContain('sample')
    expect(dash.cost.sampled).toBe(true)
    expect(dash.gateway.sampled).toBe(true)
  })
})
