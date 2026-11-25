import { describe, expect, it } from 'vitest'
import { allowsAutomaticAsrSetup, LEAN_BACKUP_NOTE, leanCloudRow, leanSpeechRow } from './product-speech-onboarding'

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
    const row = leanSpeechRow({ brokerSpeech: { transport: 'broker-v1' } }, null, false, 'offered', backup('downloading'))
    expect(row.label).toBe('Cloud speech')
    expect(row.detail).toBe(`Checking the approved cloud speech route… ${LEAN_BACKUP_NOTE}`)
  })
})
