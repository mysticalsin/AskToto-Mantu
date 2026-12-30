import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  allowsAutomaticAsrSetup,
  LEAN_BACKUP_NOTE,
  leanCloudRow,
  leanSpeechRow,
  setupSpeechNote
} from './product-speech-onboarding'
import * as onboarding from './product-speech-onboarding'

// Read through a cast so this file also compiles against the code these cases were written to change.
const { engineModelAsBackup } = onboarding as unknown as {
  engineModelAsBackup: (engine: string, tier: unknown) => Parameters<typeof leanSpeechRow>[4]
}

describe('product package onboarding speech setup', () => {
  it('keeps automatic ASR ensure in the legacy full flow only', () => {
    expect(allowsAutomaticAsrSetup('legacy', 'offered')).toBe(true)
    expect(allowsAutomaticAsrSetup('legacy', 'required')).toBe(true)
  })

  it('never starts optional model setup for lean, invalid, or unresolved package identity', () => {
    expect(allowsAutomaticAsrSetup('lean', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('invalid', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('pending', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('legacy', 'blocked')).toBe(false)
  })

  it('tells a lean install the backup downloads automatically, without claiming on-device speech is ready', () => {
    const row = leanCloudRow(null, false, 'offered')
    expect(row.detail).toBe(`Checking the approved cloud speech route… ${LEAN_BACKUP_NOTE}`)
    expect(LEAN_BACKUP_NOTE).toBe('An on-device backup downloads automatically.')
    expect(row.detail).not.toMatch(/on-device speech (is )?(ready|available)/i)
    expect(leanCloudRow(null, true, 'required').detail).toContain(LEAN_BACKUP_NOTE)
  })

  it('stays silent about the backup when the organization blocks the local speech pack', () => {
    expect(leanCloudRow(null, false, 'blocked').detail).toBe('Checking the approved cloud speech route…')
  })
})

describe('the lean setup row follows the on-device model, since Parakeet is the default engine', () => {
  const local = { brokerSpeech: { transport: 'legacy' } }
  const backup = (state: string, bytesDone = 0) =>
    ({ state, bytesDone, bytesTotal: 670_000_000, nextAttemptAt: null }) as never

  it('says the download in plain words with a progress fraction, and that setup can go on', () => {
    const row = leanSpeechRow(local, null, false, 'offered', backup('downloading', 134_000_000))
    expect(row).toMatchObject({ label: 'On-device speech', state: 'checking', progress: 0.2 })
    expect(row.detail).toBe('Downloading on-device speech, 134 MB of 670 MB. You can keep setting up.')
  })

  it('is ready only when the model is ready', () => {
    expect(leanSpeechRow(local, null, false, 'offered', backup('ready', 670_000_000)).state).toBe('ready')
    expect(leanSpeechRow(local, null, false, 'offered', backup('verifying', 670_000_000)).state).toBe('checking')
  })

  it('says what to do when the download cannot finish, without a code', () => {
    const row = leanSpeechRow(local, null, false, 'offered', backup('failed'))
    expect(row.state).toBe('action')
    expect(row.detail).toMatch(/Try again/)
  })

  it('offers Try again while the download waits, is interrupted or has stopped, and not while bytes flow', () => {
    for (const state of ['waiting', 'retrying', 'failed'])
      expect(leanSpeechRow(local, null, false, 'offered', backup(state)).retry, state).toBe(true)
    for (const state of ['downloading', 'verifying', 'ready'])
      expect(leanSpeechRow(local, null, false, 'offered', backup(state)).retry, state).toBeUndefined()
  })

  it('checks first, and respects an organization that blocked the local pack', () => {
    expect(leanSpeechRow(local, null, false, 'offered', undefined).state).toBe('checking')
    expect(leanSpeechRow(local, null, false, 'blocked', backup('downloading')).detail).toMatch(/organization/)
  })

  it('keeps the cloud verdict for a profile that selected cloud speech', () => {
    const row = leanSpeechRow(
      { brokerSpeech: { transport: 'broker-v1' } },
      null,
      false,
      'offered',
      backup('downloading')
    )
    expect(row.label).toBe('Cloud speech')
    expect(row.detail).toBe(`Checking the approved cloud speech route… ${LEAN_BACKUP_NOTE}`)
  })
})

describe('setup speech note while the model downloads', () => {
  const backup = (state: 'downloading' | 'waiting' | 'ready', done: number) =>
    ({ state, bytesDone: done, bytesTotal: 100, nextAttemptAt: null }) as const
  it('says the percent and that Continue is open, with no em dash', () => {
    const note = setupSpeechNote('lean', backup('downloading', 91), false)
    expect(note).toBe('On-device speech is downloading, 91%. You can continue; Listen starts when it is ready.')
    expect(note).not.toMatch(/[\u2014\u2013]/)
    expect(setupSpeechNote('lean', backup('waiting', 0), false)).toMatch(/downloading, 0%/)
  })
  it('stays quiet once ready, and keeps the full-package note', () => {
    expect(setupSpeechNote('lean', backup('ready', 100), false)).toBeNull()
    expect(setupSpeechNote('legacy', undefined, true)).toMatch(/still finishing/)
    expect(setupSpeechNote('legacy', undefined, false)).toBeNull()
  })
  it('the setup Continue is never disabled and the note shows before the scan settles', () => {
    const src = readFileSync(new URL('../components/OnboardingExperience.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/setupSpeechNote\(/)
    expect(src).not.toMatch(/\{speechNote && scanDone/)
  })
})

describe('a weak PC has no Parakeet backup, so the setup row follows the engine model it downloads', () => {
  const settings = { brokerSpeech: { transport: 'legacy' } }
  const tier = (status: string, extra: Record<string, unknown> = {}) =>
    ({
      status,
      ready: status === 'ready',
      available: status !== 'unavailable',
      userRemoved: false,
      bytesDone: 0,
      bytesTotal: 100_000_000,
      ...extra
    }) as never
  const row = (engine: string, state: never) =>
    leanSpeechRow(settings, null, false, 'offered', engineModelAsBackup(engine, state))

  it('says ready once the Whisper model is ready', () => {
    expect(row('whisper', tier('ready'))).toMatchObject({ label: 'On-device speech', state: 'ready' })
  })

  it('shows the Cohere download, not an endless check', () => {
    const shown = row('cohere', tier('ready', { cohere: tier('downloading', { bytesDone: 40_000_000 }) }))
    expect(shown.detail).toBe('Downloading on-device speech, 40 MB of 100 MB. You can keep setting up.')
    expect(shown.progress).toBe(0.4)
    expect(shown.retry).toBeUndefined()
  })

  it('reports a failed download without a button that would retry the Parakeet backup', () => {
    const shown = row('whisper', tier('error'))
    expect(shown).toMatchObject({ state: 'action' })
    expect(shown.detail).toMatch(/couldn't finish downloading/)
    expect(shown.retry).toBeUndefined()
  })

  it('says it is off when the person removed the model', () => {
    expect(row('whisper', tier('idle', { userRemoved: true })).detail).toMatch(/turned off\. Turn it on in Settings/)
  })

  it('keeps checking while nothing is known, including the signed-out answer', () => {
    expect(engineModelAsBackup('whisper', null)).toBeUndefined()
    expect(engineModelAsBackup('whisper', tier('unavailable', { bytesTotal: 0 }))).toBeUndefined()
    expect(engineModelAsBackup('parakeet', tier('ready'))).toBeUndefined()
  })
})

describe('the row says why the engine model cannot be had', () => {
  const unmanaged = { brokerSpeech: { transport: 'legacy' } }
  const cloudOnly = { ...unmanaged, enterpriseLive: { managed: true, inferenceMode: 'cloud-only' } }
  const tier = (extra: Record<string, unknown>) => ({
    status: 'unavailable',
    ready: false,
    available: false,
    userRemoved: false,
    bytesDone: 0,
    bytesTotal: 100_000_000,
    ...extra
  })
  const detail = (settings: object, engine: string, state: object) =>
    leanSpeechRow(settings, null, false, 'offered', engineModelAsBackup(engine, state)).detail

  it('blames the organization only under a cloud-only policy', () => {
    expect(detail(cloudOnly, 'whisper', tier({}))).toMatch(/organization turned off/)
    expect(detail(unmanaged, 'whisper', tier({}))).toBe('On-device speech is not supported on this computer.')
  })

  it('tells a too-small PC from one that is short of memory or disk right now', () => {
    const cohere = (ramGB: number, cpuCores: number) => ({ cohere: tier({ eligible: false, ramGB, cpuCores }) })
    expect(detail(unmanaged, 'cohere', cohere(4, 2))).toBe('On-device speech is not supported on this computer.')
    expect(detail(unmanaged, 'cohere', cohere(8, 4))).toMatch(/not enough free memory or disk/)
  })

  it('says a failed download needs space or was blocked', () => {
    const failed = (error: string) => tier({ status: 'error', available: true, error })
    expect(detail(unmanaged, 'whisper', failed('Not enough free disk space for the Whisper model.'))).toMatch(
      /needs more free disk space/
    )
    expect(
      detail(unmanaged, 'whisper', failed('Model downloads from huggingface.co are blocked by network egress policy.'))
    ).toBe('Your organization blocked the speech model download. Ask your administrator.')
  })
})

describe('set-up with TinyASR selected', () => {
  const card = (state: 'downloading' | 'ready' | 'failed', error?: string) => ({
    id: 'tinyasr-v1' as const,
    label: 'TinyASR',
    downloadBytes: 70_000_000,
    languages: ['en', 'fr'],
    state,
    progress: state === 'downloading' ? 0.5 : 0,
    picked: true,
    ...(error ? { error } : {})
  })
  const row = (state: Parameters<typeof card>[0], error?: string) =>
    leanSpeechRow({}, null, false, 'offered', onboarding.tinyAsrCardAsBackup(card(state, error)))

  it('follows the model card', () => {
    expect(row('ready').state).toBe('ready')
    expect(row('downloading').progress).toBe(0.5)
    expect(row('failed', 'Not enough free disk space').detail).toMatch(/needs more free disk space/)
  })

  it('says nothing is known before the card answers', () => {
    expect(onboarding.tinyAsrCardAsBackup(undefined)).toBeUndefined()
  })
})

describe('setup where TinyASR cannot run', () => {
  it('has no TinyASR row, so that the Whisper download is followed instead', () => {
    const card = {
      id: 'tinyasr-v1',
      label: 'TinyASR',
      downloadBytes: 70,
      languages: ['en'],
      state: 'not-downloaded',
      progress: 0,
      picked: false,
      problem: 'component'
    } as const
    expect(onboarding.tinyAsrCardAsBackup(card)).toBeUndefined()
  })
})
