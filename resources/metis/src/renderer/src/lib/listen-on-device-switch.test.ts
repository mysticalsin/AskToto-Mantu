import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { FALLBACK_ELIGIBLE_CODES, FALLBACK_NEVER_CODES } from '@shared/speech-route-fallback'
import { buildCloudSpeechStartRequest, cloudSpeechConsentMatches } from './cloud-speech-listen'
import {
  NO_BACKUP_FACTS,
  ON_DEVICE_START_FAILED_MSG,
  createOnDeviceSwitch,
  leanStartMessage,
  legacyStartRefusal,
  onDeviceFallbackAllowed,
  onDeviceStartAcknowledgement,
  planOnDeviceStart,
  readFallbackFacts,
  startMessageCode,
  type FallbackFacts,
  type OnDeviceSwitchHost
} from './listen-on-device-switch'
import { ON_DEVICE_FALLBACK_NOTE } from './listen-notes'
import { liveSpeechRoute } from './speech-route-live'

const backup = (state: string, bytesDone = 0, bytesTotal = 100) => ({ backup: { state, bytesDone, bytesTotal } })
const READY = backup('ready', 100, 100)
const cloudOnly = { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }

describe('readFallbackFacts', () => {
  it('reads a ready backup and the pack policy', async () => {
    await expect(
      readFallbackFacts({
        speechPackState: async () => READY,
        getSettings: async () => ({ localSpeechPack: 'offered' })
      })
    ).resolves.toEqual({ backupReady: true, backup: { state: 'ready', pct: 100 }, localSpeechPack: 'offered' })
  })

  it('reports a downloading backup with its percentage and is not ready', async () => {
    const facts = await readFallbackFacts({ speechPackState: async () => backup('downloading', 42, 100) })
    expect(facts).toEqual({ backupReady: false, backup: { state: 'downloading', pct: 42 }, localSpeechPack: null })
  })

  it(
    'treats a package without a backup, a bridge that cannot answer and a failed read as no usable backup',
    async () => {
    expect(await readFallbackFacts(undefined)).toEqual(NO_BACKUP_FACTS)
    expect(await readFallbackFacts({})).toEqual(NO_BACKUP_FACTS)
    expect(await readFallbackFacts({ speechPackState: async () => ({}) })).toEqual(NO_BACKUP_FACTS)
    expect(await readFallbackFacts({ speechPackState: async () => backup('not-applicable') })).toEqual({
      ...NO_BACKUP_FACTS,
      residentModel: true
    })
    await expect(
      readFallbackFacts({
        speechPackState: async () => {
          throw new Error('ipc closed')
        }
      })
    ).resolves.toEqual(NO_BACKUP_FACTS)
  })

  it('ignores an unknown policy value', async () => {
    const facts = await readFallbackFacts({
      speechPackState: async () => READY,
      getSettings: async () => ({ localSpeechPack: 'whatever' })
    })
    expect(facts.localSpeechPack).toBeNull()
  })
})

describe('onDeviceFallbackAllowed', () => {
  const ready: FallbackFacts = { backupReady: true, backup: { state: 'ready', pct: 100 }, localSpeechPack: 'offered' }

  it('allows an eligible code with a ready backup under the legacy profile', () => {
    for (const code of FALLBACK_ELIGIBLE_CODES)
      expect(onDeviceFallbackAllowed({ code, phase: 'mid', enterpriseLive: undefined, facts: ready })).toBe(true)
  })

  it('never allows the never-eligible codes', () => {
    for (const code of FALLBACK_NEVER_CODES)
      expect(onDeviceFallbackAllowed({ code, phase: 'mid', enterpriseLive: undefined, facts: ready })).toBe(false)
  })

  it('refuses under CLOUD_ONLY and when the admin blocked the on-device pack', () => {
    expect(onDeviceFallbackAllowed({ code: 'TRANSPORT', phase: 'mid', enterpriseLive: cloudOnly, facts: ready })).toBe(
      false
    )
    expect(
      onDeviceFallbackAllowed({
        code: 'TRANSPORT',
        phase: 'mid',
        enterpriseLive: undefined,
        facts: { ...ready, localSpeechPack: 'blocked' }
      })
    ).toBe(false)
  })

  it('refuses while the backup is not ready', () => {
    const downloading: FallbackFacts = {
      backupReady: false,
      backup: { state: 'downloading', pct: 3 },
      localSpeechPack: null
    }
    expect(
      onDeviceFallbackAllowed({ code: 'TRANSPORT', phase: 'start', enterpriseLive: undefined, facts: downloading })
    ).toBe(false)
  })
})

describe('start copy', () => {
  it('maps broker refusals onto the two start messages', () => {
    expect(startMessageCode('TRANSPORT')).toBe('CONNECT')
    expect(startMessageCode('NOT_READY')).toBe('CONNECT')
    expect(startMessageCode('AUTH')).toBe('UNCONFIGURED')
    expect(startMessageCode('NOT_CONFIGURED')).toBe('UNCONFIGURED')
    expect(startMessageCode('CONSENT')).toBeUndefined()
  })

  it('leans on the backup state only when a backup exists and is not ready', () => {
    const downloading: FallbackFacts = {
      backupReady: false,
      backup: { state: 'downloading', pct: 42.4 },
      localSpeechPack: null
    }
    expect(leanStartMessage('TRANSPORT', downloading)).toBe(
      "Couldn't reach cloud speech. The on-device backup is still downloading (42%); try again in a few minutes."
    )
    expect(leanStartMessage('TRANSPORT', null)).toBeNull()
    expect(leanStartMessage('TRANSPORT', NO_BACKUP_FACTS)).toBeNull()
    expect(leanStartMessage('TRANSPORT', { ...downloading, backup: { state: 'ready', pct: 100 } })).toBeNull()
    expect(leanStartMessage('CONSENT', downloading)).toBeNull()
  })

  it('reads a legacy start refusal in broker words', () => {
    expect(legacyStartRefusal('CONNECT')).toBe('TRANSPORT')
    expect(legacyStartRefusal('EGRESS')).toBe('TRANSPORT')
    expect(legacyStartRefusal('CREDENTIALS')).toBe('NOT_CONFIGURED')
    expect(legacyStartRefusal('UNCONFIGURED')).toBe('NOT_CONFIGURED')
    expect(legacyStartRefusal('CLOUD_ONLY')).toBeNull()
    expect(legacyStartRefusal(undefined)).toBeNull()
  })
})

describe('planOnDeviceStart', () => {
  const bridge = (snapshot: unknown) => ({ speechPackState: async () => snapshot as never })

  it('offline at start with a ready backup starts on-device', async () => {
    const plan = await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge: bridge(READY) })
    expect(plan.code).toBe('TRANSPORT')
  })

  it('offline with the backup still downloading starts nothing and hands back its percentage', async () => {
    const plan = await planOnDeviceStart({
      refusal: 'TRANSPORT',
      enterpriseLive: undefined,
      bridge: bridge(backup('downloading', 42, 100))
    })
    expect(plan.code).toBeNull()
    expect(plan.facts.backup).toEqual({ state: 'downloading', pct: 42 })
    expect(leanStartMessage('TRANSPORT', plan.facts)).toMatch(/still downloading \(42%\)/)
  })

  it(
    'never starts on-device for a consent or policy refusal, under CLOUD_ONLY, or when the pack cannot be read',
    async () => {
    expect(
      (await planOnDeviceStart({ refusal: 'CONSENT', enterpriseLive: undefined, bridge: bridge(READY) })).code
    ).toBeNull()
    expect(
      (await planOnDeviceStart({ refusal: 'POLICY', enterpriseLive: undefined, bridge: bridge(READY) })).code
    ).toBeNull()
    expect(
      (await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: cloudOnly, bridge: bridge(READY) })).code
    ).toBeNull()
    expect(
      (await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge: undefined })).code
    ).toBeNull()
  })

  it(
    'a bundled package continues on device after a network or sign-in failure, and still stops for consent',
    async () => {
    const bundled = backup('not-applicable')
    expect(
      (await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge: bridge(bundled) })).code
    ).toBe('TRANSPORT')
    expect(
      (await planOnDeviceStart({ refusal: 'AUTH', enterpriseLive: undefined, bridge: bridge(bundled) })).code
    ).toBe('AUTH')
    expect(
      (await planOnDeviceStart({ refusal: 'CONSENT', enterpriseLive: undefined, bridge: bridge(bundled) })).code
    ).toBeNull()
    expect(
      (await planOnDeviceStart({ refusal: 'AUTH', enterpriseLive: cloudOnly, bridge: bridge(bundled) })).code
    ).toBeNull()
  })

  it('continues on device when a development package omits backup', async () => {
    const bridge = {
      speechPackState: async () => ({
        packageProfile: { profile: 'development' as const, status: 'verified' as const }
      }),
      getSettings: async () => ({ localSpeechPack: 'offered' as const })
    }
    const facts = await readFallbackFacts(bridge)
    expect(facts.residentModel).toBe(true)
    expect(facts.localSpeechPack).toBe('offered')
    expect((await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge })).code).toBe(
      'TRANSPORT'
    )
  })

  it('a bundled package does not continue when the admin blocked the on-device pack', async () => {
    const bridgeWithBlock = {
      speechPackState: async () => backup('not-applicable'),
      getSettings: async () => ({ localSpeechPack: 'blocked' as const })
    }
    const facts = await readFallbackFacts(bridgeWithBlock)
    expect(facts.residentModel).toBe(true)
    expect(facts.localSpeechPack).toBe('blocked')
    expect(onDeviceFallbackAllowed({ code: 'TRANSPORT', phase: 'start', enterpriseLive: undefined, facts })).toBe(
      false
    )
    expect(
      (await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge: bridgeWithBlock })).code
    ).toBeNull()
  })
})

describe('on-device start acknowledgement', () => {
  const ack = onDeviceStartAcknowledgement('deepgram-nova3', ['microphone'], 'TRANSPORT')

  it('carries the marker and the tracks', () => {
    expect(ack).toEqual({
      engine: 'deepgram-nova3',
      requestedTracks: ['microphone'],
      disclosureVersion: 'cloud-speech-v1',
      onDeviceFallback: { code: 'TRANSPORT' }
    })
  })

  it('can never be mistaken for consent to send audio to the cloud', () => {
    expect(cloudSpeechConsentMatches('deepgram-nova3', 'mic', ack)).toBe(false)
    const capture = {
      generation: 1,
      engine: 'deepgram-nova3',
      requestedTracks: ['microphone'],
      capturedTracks: ['microphone']
    } as never
    expect(
      buildCloudSpeechStartRequest({ captureId: crypto.randomUUID(), capture, language: 'en', consent: ack })
    ).toBeNull()
  })
})

function fakeHost(overrides: Partial<OnDeviceSwitchHost> = {}, snapshot: unknown = READY) {
  const calls: string[] = []
  const reports: unknown[] = []
  const fallbacks: string[] = []
  let open = true
  const host: OnDeviceSwitchHost = {
    bridge: () => ({
      speechPackState: async () => snapshot as never,
      speechRouteSwitched: async (report: unknown) => {
        reports.push(report)
        return true
      }
    }),
    isOpen: () => open,
    profile: () => undefined,
    startedAt: () => 1_700_000_000_000,
    elapsedMs: () => 60_000,
    retireCloud: () => void calls.push('retire'),
    announce: (note) => void calls.push(`announce:${note}`),
    restartChannels: async () => {
      calls.push('restart')
      return true
    },
    loadParakeet: async () => {
      calls.push('load')
      return 'ready'
    },
    ready: () => void calls.push('ready'),
    fail: (message) => void calls.push(`fail:${message}`),
    onFallback: (reason) => void fallbacks.push(reason),
    ...overrides
  } as OnDeviceSwitchHost
  return { host, calls, reports, fallbacks, close: () => void (open = false) }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

describe('createOnDeviceSwitch', () => {
  beforeEach(() => liveSpeechRoute.clear())
  afterEach(() => liveSpeechRoute.clear())

  it(
    'switches once, in order, for a transport failure mid-meeting, and records the route without a transcript line',
    async () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 3, otherwise)
    expect(sw.claimed(3)).toBe(true)
    await settle()

    expect(otherwise).not.toHaveBeenCalled()
    expect(fake.calls).toEqual(['retire', `announce:${ON_DEVICE_FALLBACK_NOTE}`, 'restart', 'load', 'ready'])
    expect(fake.reports).toEqual([{ startedAt: 1_700_000_000_000, phase: 'mid', code: 'TRANSPORT', fromMs: 60_000 }])
    expect(fake.fallbacks).toEqual(['cloud speech unavailable'])
    expect(liveSpeechRoute.get()).toEqual({ startedAt: 1_700_000_000_000, route: speechRouteAfterSwitch(60_000) })
  })

  it('does not switch back or twice: later failures and recovery events for the same capture are ignored', async () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    sw.attempt('TRANSPORT', 3, vi.fn())
    await settle()
    const again = vi.fn()
    sw.attempt('TRANSPORT', 3, again)
    sw.attempt('TIMEOUT', 3, again)
    await settle()
    expect(again).not.toHaveBeenCalled()
    expect(fake.calls.filter((call) => call === 'retire')).toHaveLength(1)
    expect(fake.reports).toHaveLength(1)
  })

  it('switches a failure before the cloud ever carried audio as an on-device start', async () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.attempt('NOT_READY', 1, vi.fn())
    await settle()
    expect(fake.reports).toEqual([{ startedAt: 1_700_000_000_000, phase: 'start', code: 'NOT_READY', fromMs: 60_000 }])
    expect(liveSpeechRoute.get()?.route).toEqual(speechRouteAfterSwitch(0))
  })

  it.each(
    FALLBACK_NEVER_CODES
  )('keeps %s as today: it is handed straight back, synchronously, with no switch', async (code) => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    const otherwise = vi.fn()
    sw.attempt(code, 3, otherwise)
    expect(otherwise).toHaveBeenCalledExactlyOnceWith(null)
    await settle()
    expect(fake.calls).toEqual([])
    expect(fake.reports).toEqual([])
    expect(sw.claimed(3)).toBe(false)
  })

  it(
    'hands a start failure back with lean copy while the backup is still downloading, and never starts Parakeet',
    async () => {
    const fake = fakeHost({}, backup('downloading', 42, 100))
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    expect(otherwise).toHaveBeenCalledExactlyOnceWith(
      "Couldn't reach cloud speech. The on-device backup is still downloading (42%); try again in a few minutes."
    )
    await settle()
    expect(fake.calls).toEqual([])
    expect(fake.reports).toEqual([])
  })

  it('gives no lean copy mid-meeting: the usual stop message applies', async () => {
    const fake = fakeHost({}, backup('downloading', 42, 100))
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    expect(otherwise).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('keeps today’s failure path, synchronously, when the pack cannot be read', async () => {
    const fake = fakeHost({ bridge: () => ({}) })
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    expect(otherwise).toHaveBeenCalledExactlyOnceWith(null)
    expect(fake.calls).toEqual([])
  })

  it.each(['TRANSPORT', 'AUTH'] as const)(
    'a bundled Parakeet package continues on device after %s and does not drop the capture',
    async (code) => {
      const fake = fakeHost({}, backup('not-applicable'))
      const sw = createOnDeviceSwitch(fake.host)
      sw.begin()
      await settle()
      const otherwise = vi.fn()
      sw.attempt(code, 4, otherwise)
      await settle()
      expect(otherwise).not.toHaveBeenCalled()
      expect(fake.calls).toEqual(['retire', `announce:${ON_DEVICE_FALLBACK_NOTE}`, 'restart', 'load', 'ready'])
      expect(fake.calls.some((call) => call.startsWith('fail:'))).toBe(false)
      expect(fake.reports).toEqual([{ startedAt: 1_700_000_000_000, phase: 'start', code, fromMs: 60_000 }])
    }
  )

  it('a bundled model still stops under CLOUD_ONLY', async () => {
    const fake = fakeHost({ profile: () => cloudOnly }, backup('not-applicable'))
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    const otherwise = vi.fn()
    sw.attempt('AUTH', 4, otherwise)
    await settle()
    expect(otherwise).toHaveBeenCalledOnce()
    expect(fake.calls).toEqual([])
  })

  it('refuses under CLOUD_ONLY even with a ready backup', async () => {
    const fake = fakeHost({ profile: () => cloudOnly })
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    await settle()
    expect(otherwise).toHaveBeenCalledOnce()
    expect(fake.calls).toEqual([])
  })

  it('re-reads the backup before switching: a stale ready answer cannot start Parakeet that is gone', async () => {
    let snapshot: unknown = READY
    const fake = fakeHost({
      bridge: () => ({ speechPackState: async () => snapshot as never, speechRouteSwitched: async () => true })
    })
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    snapshot = backup('off')
    sw.established()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    await settle()
    expect(otherwise).toHaveBeenCalledOnce()
    expect(fake.calls).toEqual([])
  })

  it('does nothing when the capture ended while the facts were read', async () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    const otherwise = vi.fn()
    sw.attempt('TRANSPORT', 1, otherwise)
    fake.close()
    await settle()
    expect(otherwise).not.toHaveBeenCalled()
    expect(fake.calls).toEqual([])
  })

  it('stops the meeting honestly when the channels cannot restart, without recording a switch', async () => {
    const fake = fakeHost({ restartChannels: async () => false })
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    sw.attempt('TRANSPORT', 1, vi.fn())
    await settle()
    expect(fake.calls.at(-1)).toBe(`fail:${ON_DEVICE_START_FAILED_MSG}`)
    expect(fake.reports).toEqual([])
  })

  it(
    'stops the meeting honestly when Parakeet is unavailable, and is silent when the capture ended while it loaded',
    async () => {
    const unavailable = fakeHost({ loadParakeet: async () => 'unavailable' })
    const a = createOnDeviceSwitch(unavailable.host)
    a.begin()
    await settle()
    a.established()
    a.attempt('TRANSPORT', 1, vi.fn())
    await settle()
    expect(unavailable.calls.at(-1)).toBe(`fail:${ON_DEVICE_START_FAILED_MSG}`)

    const closed = fakeHost({ loadParakeet: async () => 'closed' })
    const b = createOnDeviceSwitch(closed.host)
    b.begin()
    await settle()
    b.established()
    b.attempt('TRANSPORT', 1, vi.fn())
    await settle()
    expect(closed.calls).toEqual(['retire', `announce:${ON_DEVICE_FALLBACK_NOTE}`, 'restart'])
  })

  it('a fresh meeting may switch again; the next meeting starts on cloud', async () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    sw.attempt('TRANSPORT', 1, vi.fn())
    await settle()
    expect(liveSpeechRoute.get()).not.toBeNull()
    sw.begin()
    expect(liveSpeechRoute.get()).toBeNull()
    expect(sw.claimed(1)).toBe(false)
    await settle()
    sw.established()
    sw.attempt('TRANSPORT', 2, vi.fn())
    await settle()
    expect(fake.calls.filter((call) => call === 'retire')).toHaveLength(2)
  })

  it('reports a start that began on-device with phase start and no cloud segment', () => {
    const fake = fakeHost()
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    sw.reportStart('NOT_READY')
    expect(fake.reports).toEqual([{ startedAt: 1_700_000_000_000, phase: 'start', code: 'NOT_READY', fromMs: 0 }])
    expect(liveSpeechRoute.get()?.route).toEqual(speechRouteAfterSwitch(0))
    expect(fake.fallbacks).toEqual(['cloud speech unavailable'])
  })

  it('never lets bookkeeping failures disturb the meeting', async () => {
    const fake = fakeHost({
      bridge: () => ({
        speechPackState: async () => READY,
        speechRouteSwitched: () => {
          throw new Error('ipc closed')
        }
      })
    })
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    sw.established()
    sw.attempt('TRANSPORT', 1, vi.fn())
    await settle()
    expect(fake.calls.at(-1)).toBe('ready')
  })

  it('uses lean copy for a refused legacy start through startMessage', async () => {
    const fake = fakeHost({}, backup('failed'))
    const sw = createOnDeviceSwitch(fake.host)
    sw.begin()
    await settle()
    expect(sw.startMessage('CONNECT')).toBe("Couldn't reach cloud speech. The on-device backup isn't available.")
  })
})
