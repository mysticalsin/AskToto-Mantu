import { afterEach, describe, expect, it } from 'vitest'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import { createCoachConsentStore } from './consent-store'
import { consentForRecording, noteRecording, recordingStartedAt } from './recording-session'

const SCOPE: SealedScope = { partitionId: 'a1'.repeat(12), ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }

/** The real consent store over memory, with a clock the test moves. */
function consentAt() {
  const clock = { now: 1_000 }
  const files = new Map<string, Buffer>()
  const store = createCoachConsentStore({
    io: { read: async (pid) => files.get(pid) ?? null, write: async (pid, data) => void files.set(pid, data) },
    seal: (plain) => Buffer.from(plain, 'utf8'),
    open: (sealed) => sealed.toString('utf8'),
    scope: () => SCOPE,
    now: () => clock.now
  })
  return { clock, store }
}

afterEach(() => noteRecording(false))

describe('recording session', () => {
  it('holds main clock reading from the start until the stop', () => {
    expect(recordingStartedAt()).toBeNull()
    noteRecording(true, 1_000)
    expect(recordingStartedAt()).toBe(1_000)
    noteRecording(false)
    expect(recordingStartedAt()).toBeNull()
  })
})

describe('consent that only counts inside the recording it was given in', () => {
  it('a decision given in this recording is honoured', async () => {
    const { clock, store } = consentAt()
    const consent = consentForRecording(store)
    noteRecording(true, 1_000, 7)
    clock.now = 1_500
    await expect(consent.set('7', 'accepted')).resolves.toBe(true)
    await expect(consent.get('7')).resolves.toBe('accepted')
  })

  it('a reused old key is refused: a yes from an earlier recording does not carry over', async () => {
    const { clock, store } = consentAt()
    const consent = consentForRecording(store)
    noteRecording(true, 1_000, 7)
    clock.now = 1_500
    await consent.set('7', 'accepted')
    noteRecording(false)

    noteRecording(true, 5_000, 7)
    clock.now = 5_100
    await expect(consent.get('7')).resolves.toBe('unset')
    await expect(consent.set('7', 'accepted')).resolves.toBe(true)
    await expect(consent.get('7')).resolves.toBe('accepted')
  })

  it('with nothing recording there is no consent to read and none to write', async () => {
    const { store } = consentAt()
    const consent = consentForRecording(store)
    noteRecording(true, 1_000, 7)
    await consent.set('7', 'accepted')
    noteRecording(false)
    await expect(consent.get('7')).resolves.toBe('unset')
    await expect(consent.set('8', 'accepted')).resolves.toBe(false)
    noteRecording(true, 1_000, 8)
    await expect(store.get('8')).resolves.toBe('unset')
  })

  it('a key that is not the current meeting is refused, read or written, and nothing is stored for it', async () => {
    const { store } = consentAt()
    const consent = consentForRecording(store)
    noteRecording(true, 1_000, 7)
    await expect(consent.set('8', 'accepted')).resolves.toBe(false)
    await expect(consent.get('8')).resolves.toBe('unset')
    await expect(store.get('8')).resolves.toBe('unset')
    await expect(consent.set('7', 'accepted')).resolves.toBe(true)
  })

  it('a recording whose start named no meeting admits no key', async () => {
    const { store } = consentAt()
    const consent = consentForRecording(store)
    noteRecording(true, 1_000)
    await expect(consent.set('7', 'accepted')).resolves.toBe(false)
    await expect(consent.get('7')).resolves.toBe('unset')
  })

  it('a start time of zero and any key, which the QA harness uses, honours every decision', async () => {
    const { store } = consentAt()
    const consent = consentForRecording(
      store,
      () => 0,
      () => true
    )
    await consent.set('7', 'accepted')
    await expect(consent.get('7')).resolves.toBe('accepted')
  })
})
