import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationInsertRequest, DictationTarget } from '../desktop-contract'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import type { DictationInsertionResult, DictationTargetObservation } from './dictation-ports'
import { DictationSession, type DictationSessionDeps } from './dictation-session'
import { DICTATION_REASON_COPY } from './dictation-status'
import { createSelfDictationPorts, SELF_DICTATION_APP_ID } from './dictation-self-target'

// Synthetic fixtures only.
const TEXT = 'Synthetic dictated sentence for the rescue'
const NOW = 5_000_000
const target = (patch: Partial<DictationTarget> = {}): DictationTarget => ({
  appId: 'com.example.synthetic-editor',
  processInstanceId: 'pid:41',
  windowId: 'window:1',
  elementId: 'element:1',
  focusRevision: 3,
  selectionRevision: 0,
  documentRevision: 'doc:1',
  editable: true,
  secure: false,
  observedAtMs: NOW,
  ...patch
})
const armed: ChordWatcherEvent = { type: 'armed' }
const released: ChordWatcherEvent = { type: 'released', reason: 'release' }
const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function setup(over: {
  observations?: DictationTargetObservation[]
  insert?: DictationInsertionResult
  rescue?: DictationSessionDeps['rescue'] | null
}) {
  const queue = [...(over.observations ?? [])]
  const copied: string[] = []
  const begins: string[] = []
  let n = 0
  const rescue =
    over.rescue === null ? undefined : (over.rescue ?? { copy: (text: string) => (copied.push(text), true) })
  const session = new DictationSession({
    settings: () => ({ enabled: true }),
    gate: {
      signedIn: () => true,
      meetingReserved: () => false,
      onboardingActive: () => false,
      windowVisible: () => true,
      captureBusy: () => false,
      availability: () => ({ ok: true })
    },
    activation: { mint: () => true, revoke: () => undefined },
    stopLease: () => undefined,
    speech: { prewarm: async () => undefined },
    ports: {
      target: { captureTarget: async () => queue.shift() ?? { kind: 'target', target: target() } },
      insertion: { insert: async (_r: DictationInsertRequest) => over.insert ?? { outcome: 'unsupported' } }
    },
    push: { begin: (p) => begins.push(p.turnId), end: () => undefined },
    newTurnId: () => `turn-${++n}`,
    now: () => NOW,
    rescue
  })
  session.refresh()
  return { session, copied, begins }
}

async function speak(ctx: ReturnType<typeof setup>): Promise<void> {
  ctx.session.onChordEvent(armed)
  await flush()
  const turnId = ctx.begins.at(-1) as string
  ctx.session.report({ turnId, phase: 'capturing' })
  ctx.session.onChordEvent(released)
  ctx.session.onTranscript(TEXT)
  await flush()
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('dictation rescue: words that cannot be typed are handed over, not lost', () => {
  it('a field that refuses typing gets the words copied, and the person is told', async () => {
    const ctx = setup({ insert: { outcome: 'unsupported' } })
    await speak(ctx)
    expect(ctx.copied).toEqual([TEXT])
    expect(ctx.session.snapshot()).toMatchObject({ state: 'failed', reason: 'copied_instead' })
  })

  it('a refusal with no effect (target changed) is rescued too', async () => {
    const ctx = setup({ insert: { outcome: 'no_effect', evidenceId: 'ax:refused:target_changed' } })
    await speak(ctx)
    expect(ctx.copied).toEqual([TEXT])
  })

  it('a field that stopped being a text field while the person spoke is rescued', async () => {
    // 1st look binds the field at the key; the look after recognition says it is no longer editable
    const ctx = setup({
      observations: [
        { kind: 'target', target: target() },
        { kind: 'target', target: target({ editable: false }) }
      ]
    })
    await speak(ctx)
    expect(ctx.copied).toEqual([TEXT])
    expect(ctx.session.snapshot().reason).toBe('copied_instead')
  })

  it('never rescues a password field: nothing from a secure field leaves it', async () => {
    const refused = setup({ insert: { outcome: 'no_effect', evidenceId: 'ax:refused:secure_field' } })
    await speak(refused)
    expect(refused.copied).toEqual([])
    const turned = setup({
      observations: [
        { kind: 'target', target: target() },
        { kind: 'unavailable', reason: 'secure_field' }
      ]
    })
    await speak(turned)
    expect(turned.copied).toEqual([])
    expect(turned.session.snapshot().reason).toBe('secure_field')
  })

  it("never rescues a password field of Métis's own window", async () => {
    // The person moved into a password box of the app itself between the last look and the write.
    const own = createSelfDictationPorts(() => ({
      id: 1,
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: {
        id: 2,
        isDestroyed: () => false,
        executeJavaScript: async () => ({
          editable: false,
          secure: true,
          tag: 'INPUT',
          length: 0,
          selectionStart: 0,
          selectionEnd: 0
        }),
        insertText: async () => undefined
      }
    }))
    const result = await own.insert({
      kind: 'dictation.insert',
      argsHash: 'args',
      args: {
        operationId: 'op',
        target: target({ appId: SELF_DICTATION_APP_ID, windowId: 'self-win:1' }),
        targetFingerprint: 'fp',
        text: TEXT,
        textHash: 'hash',
        transcriptRevision: 1
      }
    })
    const ctx = setup({ insert: result as DictationInsertionResult })
    await speak(ctx)
    expect(ctx.copied).toEqual([])
  })

  it('an uncertain insertion is not rescued: the words may already be in the field', async () => {
    const ctx = setup({ insert: { outcome: 'uncertain', evidenceId: 'ax:attempted' } })
    await speak(ctx)
    expect(ctx.copied).toEqual([])
    expect(ctx.session.snapshot().reason).toBe('insertion_failed')

    // A brand-new user-initiated turn after an uncertain outcome reconciles cleanly instead of bricking.
    ctx.session.onChordEvent(armed)
    await flush()
    expect(ctx.begins).toHaveLength(2)
    expect(ctx.session.snapshot().state).toBe('listening')
  })

  it('no rescue port, or a port that declines, leaves the old behaviour', async () => {
    const none = setup({ insert: { outcome: 'unsupported' }, rescue: null })
    await speak(none)
    expect(none.session.snapshot().reason).toBe('insertion_unsupported')
    const declines = setup({ insert: { outcome: 'unsupported' }, rescue: { copy: () => false } })
    await speak(declines)
    expect(declines.session.snapshot().reason).toBe('insertion_unsupported')
  })

  it('a throwing port never breaks the turn', async () => {
    const ctx = setup({
      insert: { outcome: 'unsupported' },
      rescue: {
        copy: () => {
          throw new Error('boom')
        }
      }
    })
    await speak(ctx)
    expect(ctx.session.snapshot().reason).toBe('insertion_unsupported')
    expect(ctx.session.active()).toBe(false)
  })

  it('the status sentence says where the words went, never the words', () => {
    const copy = DICTATION_REASON_COPY.copied_instead
    expect(copy).toMatch(/copied/i)
    expect(copy.length).toBeLessThanOrEqual(120)
    expect(copy).not.toMatch(/[–—]/)
  })
})
