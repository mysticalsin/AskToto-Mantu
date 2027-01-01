import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cacheBadge,
  DEFAULT_OPERATOR_URL,
  operatorAddressCleared,
  resolveOperatorBaseUrl,
  estimateCacheCost,
  listPriceFor,
  formatUsdEstimate,
  mapAnthropicUsage,
  mapOpenAIUsage,
  operatorManagedSeat,
  operatorUrlConfigured,
  projectOperatorIngestMetadata,
  resolveOperatorCredential,
  resolveOperatorTelemetryCredential,
  shouldSendAskText,
  unsupportedCacheUsage
} from './operator'

describe('mapAnthropicUsage', () => {
  it('treats input_tokens as the uncached remainder and keeps a real 0', () => {
    const u = mapAnthropicUsage(
      {
        input_tokens: 40,
        output_tokens: 12,
        cache_read_input_tokens: 800,
        cache_creation_input_tokens: 200
      },
      '1h'
    )
    expect(u.cacheRead).toBe(800)
    expect(u.cacheWrite).toBe(200)
    expect(u.cacheUncached).toBe(40)
    expect(u.inputTokens).toBe(1040)
    expect(u.cacheStatus).toBe('hit')
    expect(u.cacheTtl).toBe('1h')
  })

  it('leaves missing cache fields undefined and marks not-reported', () => {
    const u = mapAnthropicUsage({ output_tokens: 9 })
    expect(u.cacheRead).toBeUndefined()
    expect(u.cacheWrite).toBeUndefined()
    expect(u.cacheUncached).toBeUndefined()
    expect(u.cacheStatus).toBe('not-reported')
  })

  it('keeps a literal 0 from the provider', () => {
    const u = mapAnthropicUsage({
      input_tokens: 100,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0
    })
    expect(u.cacheRead).toBe(0)
    expect(u.cacheWrite).toBe(0)
    expect(u.cacheUncached).toBe(100)
  })
})

describe('mapOpenAIUsage', () => {
  it('maps cached_tokens and does not invent a write', () => {
    const u = mapOpenAIUsage({
      prompt_tokens: 1000,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 900 }
    })
    expect(u.cacheRead).toBe(900)
    expect(u.cacheUncached).toBe(100)
    expect(u.cacheWrite).toBeUndefined()
    expect(u.cacheStatus).toBe('hit')
  })

  it('does not mint 0 when cache details are missing', () => {
    const u = mapOpenAIUsage({ prompt_tokens: 1000, completion_tokens: 10 })
    expect(u.cacheRead).toBeUndefined()
    expect(u.cacheWrite).toBeUndefined()
    expect(u.cacheUncached).toBeUndefined()
    expect(u.cacheStatus).toBe('not-reported')
  })

  it('unsupported usage is not-reported, never a fake hit', () => {
    const u = unsupportedCacheUsage(50, 10)
    expect(u.cacheStatus).toBe('not-reported')
    expect(u.cacheRead).toBeUndefined()
  })
})

describe('list prices of the ladder models', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['claude-haiku-5-5', 0.1, 0.5],
    ['anthropic/claude-haiku-5.5', 0.1, 0.5],
    ['claude-sonnet-5-6', 2, 10],
    ['gpt-6-luna', 0.1, 0.5],
    ['openai/gpt-6.1-terra', 1, 5],
    ['gpt-6.3-astra', 8, 40],
    ['gemini-3.5-flash-lite', 0.3, 2.5],
    ['gemini-3.1-flash-lite', 0.25, 1.5],
    ['gemini-3.8-flash', 0.75, 3.75],
    ['gemini-3.6-flash', 0.75, 3.75],
    ['deepseek-flash', 0.15, 0.6],
    ['grok-4.3', 1.25, 2.5],
    ['grok-4.7', 2, 6],
    ['openai/gpt-oss-20b', 0.17, 0.36],
    ['openai/gpt-oss-120b', 0.33, 0.71],
    ['mistral-small-latest', 0.15, 0.6],
    ['mistral-large-4-0', 0.7, 2.1],
    ['MiniMax-M3', 0.3, 1.2],
    ['MiniMax-M3.1-Flash', 0.15, 0.6],
    ['MiniMax-M4', 0.8, 3.1]
  ] as const)('%s', (model, input, output) => {
    expect(listPriceFor(model)).toMatchObject({ inputPerMTok: input, outputPerMTok: output })
  })

  it('invents no price where none was confirmed', () => {
    expect(listPriceFor('nvidia/nemotron-3-ultra-550b-a55b')).toBeNull()
    expect(listPriceFor('kimi-for-coding')).toBeNull()
  })
})

describe('estimateCacheCost', () => {
  it('returns null when fields were not reported so the UI can hide, not show $0', () => {
    expect(estimateCacheCost({ cacheStatus: 'not-reported' }, 'claude-sonnet-4-6', 'anthropic')).toBeNull()
    expect(estimateCacheCost({ cacheStatus: 'n/a' }, 'claude-sonnet-4-6', 'anthropic')).toBeNull()
    expect(estimateCacheCost({}, 'claude-sonnet-4-6', 'anthropic')).toBeNull()
  })

  it('labels a real estimate as estimate, list price', () => {
    const est = estimateCacheCost(
      { cacheRead: 1_000_000, cacheWrite: 0, cacheUncached: 0, cacheStatus: 'hit', cacheTtl: '1h' },
      'claude-sonnet-4-6',
      'anthropic'
    )
    expect(est).toBeTruthy()
    expect(est!.label).toBe('estimate, list price')
    expect(est!.usd).toBeGreaterThan(0)
    expect(formatUsdEstimate(est!.usd)).toMatch(/^≈\$/)
  })
})

describe('resolveOperatorBaseUrl', () => {
  it('falls back to DEFAULT when Settings and env are empty or whitespace', () => {
    expect(resolveOperatorBaseUrl({}, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(resolveOperatorBaseUrl({ operatorUrl: '' }, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(resolveOperatorBaseUrl({ operatorUrl: '   ' }, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '   ' })).toBe(DEFAULT_OPERATOR_URL)
  })

  it('prefers Settings, then METIS_OPERATOR_URL, and strips a trailing slash', () => {
    expect(resolveOperatorBaseUrl({ operatorUrl: 'https://op.example.workers.dev/' }, {})).toBe(
      'https://op.example.workers.dev'
    )
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: 'https://env.example.workers.dev/' })).toBe(
      'https://env.example.workers.dev'
    )
  })

  it('refuses an explicit http override instead of falling back to DEFAULT', () => {
    expect(resolveOperatorBaseUrl({ operatorUrl: 'http://localhost:8787' }, {})).toBe('')
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: 'http://localhost:8787' })).toBe('')
  })
})

describe('operatorUrlConfigured', () => {
  it('is configured only when Settings or env supply an https address', () => {
    expect(resolveOperatorBaseUrl({}, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(operatorUrlConfigured({})).toBe(false)
    expect(operatorUrlConfigured({ operatorUrl: '' })).toBe(false)
    expect(operatorUrlConfigured({ operatorUrl: '   ' })).toBe(false)
    expect(operatorUrlConfigured({ operatorUrl: 'http://localhost' })).toBe(false)
    expect(operatorUrlConfigured({ operatorUrl: 'https://metis-operator.example.workers.dev' })).toBe(true)
    expect(operatorUrlConfigured({}, { METIS_OPERATOR_URL: 'https://op.example.workers.dev' })).toBe(true)
    expect(operatorUrlConfigured({}, { METIS_OPERATOR_URL: '   ' })).toBe(false)
  })

  it('never sends Ask text, including persisted legacy opt-ins and managed explicit URLs', () => {
    const url = { operatorUrl: 'https://metis-operator.example.workers.dev' }
    expect(shouldSendAskText(url)).toBe(false)
    expect(shouldSendAskText({ ...url, sendAskText: true })).toBe(false)
    expect(shouldSendAskText({ ...url, sendAskText: false })).toBe(false)
    expect(shouldSendAskText({ sendAskText: true })).toBe(false)
    expect(shouldSendAskText({})).toBe(false)
    expect(shouldSendAskText({ operatorUrl: '   ', sendAskText: true })).toBe(false)
  })
})

describe('projectOperatorIngestMetadata', () => {
  it('projects an Ask through a positive metadata schema and classifies raw errors', () => {
    const projected = projectOperatorIngestMetadata({
      id: 'ask-123',
      ts: 123,
      mode: 'answer',
      skillId: 'how-to',
      skillVersion: '2.1.0',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      ttftMs: 42,
      totalMs: 91,
      inputTokens: 10,
      outputTokens: 4,
      cacheRead: 7,
      cacheWrite: 2,
      cacheUncached: 1,
      cacheStatus: 'hit',
      cacheTtl: '1h',
      outcome: 'error',
      questionType: 'how-to',
      error: '401 from https://private.example/customer/acme',
      seatHash: 'seat-abc',
      os: 'darwin',
      appVersion: '1.8.9',
      hostname: 'example-mac',
      ssoEmail: 'owner@example.test',
      license: 'licensed',
      licenseId: 'abcdef0123456789',
      licenseLast4: 'Z9Z9',
      lastIndexAt: 100,
      question: 'private acquisition plan',
      transcript: 'private meeting transcript',
      screenshot: { text: 'private screen' },
      body: { messages: [{ content: 'nested private words' }] },
      arbitrary: { secret: 'nested poison' }
    })

    expect(projected).toEqual({
      id: 'ask-123',
      ts: 123,
      mode: 'answer',
      skillId: 'how-to',
      skillVersion: '2.1.0',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      ttftMs: 42,
      totalMs: 91,
      inputTokens: 10,
      outputTokens: 4,
      cacheRead: 7,
      cacheWrite: 2,
      cacheUncached: 1,
      cacheStatus: 'hit',
      cacheTtl: '1h',
      outcome: 'error',
      questionType: 'how-to',
      error: 'auth',
      seatHash: 'seat-abc',
      os: 'darwin',
      appVersion: '1.8.9',
      hostname: 'example-mac',
      ssoEmail: 'owner@example.test',
      license: 'licensed',
      licenseId: 'abcdef0123456789',
      licenseLast4: 'Z9Z9',
      lastIndexAt: 100
    })
    expect(JSON.stringify(projected)).not.toContain('private')
  })

  it('keeps CRM operational status/counts but drops all customer record references', () => {
    expect(
      projectOperatorIngestMetadata({
        event: 'crm',
        id: 'crm-123',
        ts: 456,
        status: 'failed',
        connector: 'plane',
        attempt: 2,
        latencyMs: 78,
        credentialSource: 'operator',
        error: 'timeout posting Example Customer to https://crm.example/record/42',
        title: 'Example Customer renewal',
        meetingHash: 'abcdef0123456789',
        action: 'create Example Customer opportunity',
        remoteId: 'record-42',
        remoteUrl: 'https://crm.example/record/42',
        payload: { description: 'customer notes' }
      })
    ).toEqual({
      event: 'crm',
      id: 'crm-123',
      ts: 456,
      status: 'failed',
      connector: 'plane',
      attempt: 2,
      latencyMs: 78,
      credentialSource: 'operator',
      error: 'transient'
    })
  })

  describe('voice_action (V08): the only fields are the allowlisted metadata', () => {
    const record = {
      event: 'voice_action',
      id: 'va-123',
      ts: 456,
      source: 'hold',
      actionId: 'desktop.create_note',
      class: 'create',
      outcome: 'done',
      latencyBucket: 'under_1s'
    }

    it('keeps exactly id, ts, source, actionId, class, outcome and latencyBucket', () => {
      expect(projectOperatorIngestMetadata(record)).toEqual(record)
    })

    it('drops every content-bearing field: transcript, title, query, app name, arguments, hash and nested objects', () => {
      const projected = projectOperatorIngestMetadata({
        ...record,
        transcript: 'create a note called groceries',
        text: 'groceries',
        title: 'Groceries',
        query: 'capital of France',
        appName: 'Notes',
        args: { title: 'Groceries' },
        argsHash: 'a'.repeat(64),
        preview: { title: 'Create a note in Notes', argument: 'Groceries' },
        error: 'could not open https://private.example/customer'
      })
      expect(projected).toEqual(record)
      expect(JSON.stringify(projected)).not.toMatch(/groceries|france|private|Notes/i)
    })

    it('drops a field whose value is outside its closed set, and never lets free text stand in for an action id', () => {
      const projected = projectOperatorIngestMetadata({
        ...record,
        source: 'create a note called groceries',
        class: 'groceries',
        outcome: 'Opened Notes',
        latencyBucket: '1234ms',
        actionId: 'create a note called groceries'
      })
      expect(projected).toEqual({ event: 'voice_action', id: 'va-123', ts: 456 })
    })

    it('accepts only catalog and application action ids', () => {
      for (const actionId of ['desktop.open_notes', 'desktop.google_search', 'apps.open', 'apps.focus', 'apps.quit']) {
        expect(projectOperatorIngestMetadata({ ...record, actionId })).toMatchObject({ actionId })
      }
      expect(projectOperatorIngestMetadata({ ...record, actionId: 'groceries' })).not.toHaveProperty('actionId')
    })

    it('needs a safe id, and a record with no event type is still an Ask, never a voice action', () => {
      expect(projectOperatorIngestMetadata({ ...record, id: 'not safe because of spaces' })).toBeNull()
      expect(
        projectOperatorIngestMetadata({ id: 'a-1', source: 'hold', actionId: 'desktop.open_notes' })
      ).not.toHaveProperty('actionId')
    })
  })

  it('drops developer-efficiency metrics from every event payload', () => {
    const devMetrics = {
      graphTokens: 1200,
      compactionTokens: 800,
      indexCommit: 'abc1234',
      searchCount: 9,
      devTokens: 5000
    }
    const sources = [
      { id: 'ask-1', ts: 1, outcome: 'ok', inputTokens: 3, ...devMetrics },
      { event: 'rating', id: 'rate-1', rating: 'up', ...devMetrics },
      { event: 'listen', id: 'listen-1', minutes: 5, ...devMetrics },
      { event: 'recap', id: 'recap-1', minutes: 2, ...devMetrics },
      { event: 'crm', id: 'crm-1', status: 'failed', attempt: 1, ...devMetrics }
    ]
    for (const source of sources) {
      const projected = projectOperatorIngestMetadata(source)
      expect(projected).not.toBeNull()
      for (const key of Object.keys(devMetrics)) expect(projected).not.toHaveProperty(key)
      expect(JSON.stringify(projected)).not.toContain('abc1234')
    }
  })

  it('maps graph, compaction, index, search and dev events to null so they are never sent', () => {
    for (const event of ['graph', 'compaction', 'index', 'search', 'dev']) {
      expect(projectOperatorIngestMetadata({ event, id: `${event}-1`, graphTokens: 1, compactionTokens: 1 })).toBeNull()
    }
  })

  it('freezes the ask key set: a new key needs an explicit change here', () => {
    const projected = projectOperatorIngestMetadata({
      id: 'ask-keys',
      ts: 1,
      mode: 'answer',
      skillId: 'how-to',
      skillVersion: '1.0.0',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      ttftMs: 1,
      totalMs: 1,
      inputTokens: 1,
      outputTokens: 1,
      cacheRead: 1,
      cacheWrite: 1,
      cacheUncached: 1,
      cacheStatus: 'hit',
      cacheTtl: '1h',
      outcome: 'error',
      questionType: 'how-to',
      error: 'x',
      seatHash: 'seat-abc',
      os: 'darwin',
      appVersion: '1.8.9',
      hostname: 'example-mac',
      ssoEmail: 'owner@example.test',
      license: 'licensed',
      licenseId: 'abcdef0123456789',
      licenseLast4: 'Z9Z9',
      lastIndexAt: 100,
      graphTokens: 1,
      compactionTokens: 1,
      indexCommit: 'abc1234',
      searchCount: 1,
      devTokens: 1
    })
    expect(Object.keys(projected ?? {}).sort()).toEqual(
      [
        'id',
        'ts',
        'mode',
        'skillId',
        'skillVersion',
        'provider',
        'model',
        'ttftMs',
        'totalMs',
        'inputTokens',
        'outputTokens',
        'cacheRead',
        'cacheWrite',
        'cacheUncached',
        'cacheStatus',
        'cacheTtl',
        'outcome',
        'questionType',
        'error',
        'seatHash',
        'os',
        'appVersion',
        'hostname',
        'ssoEmail',
        'license',
        'licenseId',
        'licenseLast4',
        'lastIndexAt'
      ].sort()
    )
  })

  /** Keys the projector reads from its input, so a new projected field cannot be added silently. */
  function readKeys(source: Record<string, unknown>): string[] {
    const read = new Set<string>()
    const spy = new Proxy(source, {
      get(target, key, receiver) {
        if (typeof key === 'string') read.add(key)
        return Reflect.get(target, key, receiver)
      }
    })
    projectOperatorIngestMetadata(spy)
    return [...read].sort()
  }

  const SEAT_READ_KEYS = [
    'seatHash',
    'os',
    'appVersion',
    'hostname',
    'ssoEmail',
    'license',
    'licenseId',
    'licenseLast4',
    'lastIndexAt'
  ]

  it('freezes the input keys the ask path reads: a new projected field needs an explicit change here', () => {
    const frozen = [
      'id',
      'ts',
      'mode',
      'skillId',
      'skillVersion',
      'provider',
      'model',
      'ttftMs',
      'totalMs',
      'inputTokens',
      'outputTokens',
      'cacheRead',
      'cacheWrite',
      'cacheUncached',
      'cacheStatus',
      'cacheTtl',
      'outcome',
      'questionType',
      'error',
      ...SEAT_READ_KEYS
    ]
    expect(readKeys({ id: 'ask-reads', ts: 1, graphTokens: 1, devTokens: 1 })).toEqual([...frozen, 'event'].sort())
  })

  it('freezes the input keys the rating, listen, recap and crm paths read', () => {
    expect(readKeys({ event: 'rating', id: 'r-1', rating: 'up' })).toEqual(
      ['event', 'id', 'ts', 'rating', ...SEAT_READ_KEYS].sort()
    )
    for (const event of ['listen', 'recap']) {
      expect(readKeys({ event, id: `${event}-1` })).toEqual(['event', 'id', 'ts', 'minutes', ...SEAT_READ_KEYS].sort())
    }
    expect(readKeys({ event: 'crm', id: 'c-1', status: 'failed' })).toEqual(
      [
        'event',
        'id',
        'ts',
        'status',
        'connector',
        'attempt',
        'latencyMs',
        'credentialSource',
        'error',
        ...SEAT_READ_KEYS
      ].sort()
    )
  })

  it('fails closed for unsupported events and malformed required identifiers', () => {
    expect(projectOperatorIngestMetadata({ event: 'future-event', id: 'future-1', body: 'private' })).toBeNull()
    expect(projectOperatorIngestMetadata({ event: 'rating', id: 'contains private words', rating: 'up' })).toBeNull()
    expect(projectOperatorIngestMetadata({ event: 'crm', id: 'crm-1', status: 'made-up' })).toBeNull()
    expect(
      projectOperatorIngestMetadata({ id: 'ask-unknown-error', outcome: 'error', error: 'Example Customer failed' })
    ).toMatchObject({
      id: 'ask-unknown-error',
      error: 'unknown'
    })
  })
})

describe('cacheBadge', () => {
  it('does not treat missing as a hit', () => {
    expect(cacheBadge({ cacheStatus: 'not-reported' })).toBe('not-reported')
    expect(cacheBadge({ cacheRead: 10 })).toBe('hit')
  })
})

describe('transport split (O08)', () => {
  const URL_OK = 'https://operator.test'
  const LICENCE = 'METIS-OP-1.0123456789abcdef.1.2.AAAAAAAAAAAAAAAAAAAA'
  const none = {}

  it('telemetry accepts the reporting-only licence; the managed resolver never sees it', () => {
    const auto = { operatorUrl: URL_OK, operatorReportingToken: LICENCE }
    expect(resolveOperatorTelemetryCredential(auto, none)).toBe(LICENCE)
    expect(resolveOperatorCredential(auto, none)).toBe('')
    expect(operatorManagedSeat(auto, 'reporting', none)).toBe(false)
  })

  it('an admin licence or legacy secret is managed whatever the tier', () => {
    expect(operatorManagedSeat({ operatorUrl: URL_OK, operatorLicenseToken: LICENCE }, null, none)).toBe(true)
    expect(
      operatorManagedSeat(
        { operatorUrl: URL_OK, operatorLicenseToken: LICENCE, operatorLicenseOrigin: 'admin' },
        'reporting',
        none
      )
    ).toBe(true)
    expect(operatorManagedSeat({ operatorUrl: URL_OK, operatorIngestSecret: 'legacy' }, 'reporting', none)).toBe(true)
  })

  it('an auto licence in the managed slot is managed only while the confirmed tier is a real tier', () => {
    const promoted = { operatorUrl: URL_OK, operatorLicenseToken: LICENCE, operatorLicenseOrigin: 'sso' as const }
    expect(operatorManagedSeat(promoted, 'metis', none)).toBe(true)
    expect(operatorManagedSeat(promoted, 'metis-light', none)).toBe(true)
    expect(operatorManagedSeat(promoted, 'reporting', none)).toBe(false)
    expect(operatorManagedSeat(promoted, null, none)).toBe(false)
  })

  it('an unconfigured install is not managed', () => {
    expect(operatorManagedSeat({ operatorUrl: URL_OK }, null, none)).toBe(false)
    expect(operatorManagedSeat({}, null, none)).toBe(false)
  })
})

// No Operator host is compiled in. An unset address and an explicitly empty METIS_OPERATOR_URL both mean none.
describe('explicitly empty Operator address', () => {
  it('resolves nothing when nothing is configured', () => {
    expect(resolveOperatorBaseUrl({}, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(resolveOperatorBaseUrl({ operatorUrl: '' }, {})).toBe(DEFAULT_OPERATOR_URL)
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '   ' })).toBe(DEFAULT_OPERATOR_URL)
    expect(operatorUrlConfigured({}, {})).toBe(false)
  })

  it('resolves to no Operator when the address is explicitly cleared to empty', () => {
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '' })).toBe('')
    expect(operatorUrlConfigured({}, { METIS_OPERATOR_URL: '' })).toBe(false)
  })

  it('treats an omitted METIS_OPERATOR_URL as unset, and an empty string as an explicit clear', () => {
    expect(operatorAddressCleared({}, {})).toBe(false)
    expect(operatorAddressCleared({ operatorUrl: '' }, {})).toBe(false)
    expect(operatorAddressCleared({}, { METIS_OPERATOR_URL: '   ' })).toBe(false)
    expect(operatorAddressCleared({}, { METIS_OPERATOR_URL: '' })).toBe(true)
    expect(operatorAddressCleared({ operatorUrl: '  ' }, { METIS_OPERATOR_URL: '' })).toBe(true)
    expect(operatorAddressCleared({ operatorUrl: 'https://op.example.test' }, { METIS_OPERATOR_URL: '' })).toBe(false)
  })

  it('still lets an explicit Settings address win over a cleared environment value', () => {
    expect(resolveOperatorBaseUrl({ operatorUrl: 'https://op.example.test' }, { METIS_OPERATOR_URL: '' })).toBe(
      'https://op.example.test'
    )
  })

  it('uses the build-embedded Operator URL when Settings and runtime env are unset, while still honoring explicit clear', () => {
    const g = globalThis as Record<string, unknown>
    const prev = g.__METIS_EMBEDDED_OPERATOR_URL__
    g.__METIS_EMBEDDED_OPERATOR_URL__ = 'https://excom-operator.example.workers.dev/'
    try {
      expect(resolveOperatorBaseUrl({}, {})).toBe('https://excom-operator.example.workers.dev')
      expect(operatorUrlConfigured({}, {})).toBe(true)
      expect(resolveOperatorBaseUrl({ operatorUrl: 'https://override.example.test' }, {})).toBe(
        'https://override.example.test'
      )
      expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '' })).toBe('')
    } finally {
      if (prev === undefined) delete g.__METIS_EMBEDDED_OPERATOR_URL__
      else g.__METIS_EMBEDDED_OPERATOR_URL__ = prev
    }
  })
})

describe('list prices that change on 2027-01-01', () => {
  const at = (iso: string): number[] => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(iso))
    try {
      return ['gemini-3.5-flash-lite', 'gemini-3.8-flash'].flatMap((m) => {
        const p = listPriceFor(m)!
        return [p.inputPerMTok, p.outputPerMTok, p.cachedInPerMTok!]
      })
    } finally {
      vi.useRealTimers()
    }
  }

  it('uses the price of the day, and the cheap step stays cheaper', () => {
    expect(at('2026-12-31T23:00:00Z')).toEqual([0.3, 2.5, 0.03, 0.75, 3.75, 0.075])
    expect(at('2027-01-01T00:00:00Z')).toEqual([0.3, 2.5, 0.03, 1.5, 7.5, 0.15])
  })

  it.each([
    'gemini-3.8-flash',
    'gemini-3.6-flash'
  ])('%s switches at the 2027-01-01 UTC boundary and stays stable across later year boundaries', (model) => {
    const priceAt = (iso: string) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
      try {
        const p = listPriceFor(model)!
        return [p.inputPerMTok, p.outputPerMTok, p.cachedInPerMTok!]
      } finally {
        vi.useRealTimers()
      }
    }
    expect(priceAt('2026-12-31T23:59:59.999Z')).toEqual([0.75, 3.75, 0.075])
    expect(priceAt('2027-01-01T00:00:00.000Z')).toEqual([1.5, 7.5, 0.15])
    expect(priceAt('2027-12-31T23:59:59.999Z')).toEqual([1.5, 7.5, 0.15])
    expect(priceAt('2028-01-01T00:00:00.000Z')).toEqual([1.5, 7.5, 0.15])
  })
})
