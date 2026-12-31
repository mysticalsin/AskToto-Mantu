import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import type { QuietPolicyInput } from './quiet-policy'

const { shown, control } = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; body: string; click: (() => void) | null }>,
  control: { throwTitle: '', supported: true }
}))

vi.mock('electron', () => ({
  Notification: class Notification {
    static isSupported(): boolean {
      return control.supported
    }
    click: (() => void) | null = null
    constructor(readonly options: { title: string; body: string }) {}
    on(event: string, handler: () => void): void {
      if (event === 'click') this.click = handler
    }
    show(): void {
      if (control.throwTitle !== '' && this.options.title === control.throwTitle) {
        throw new Error('notification rejected')
      }
      shown.push({ title: this.options.title, body: this.options.body, click: this.click })
    }
  }
}))

const { configureQuietOutput, notifyImportComplete, quietActionForAsk, readQuietPolicy, showQuietNotification } =
  await import('./quiet-output')
const { installScreenShareReader } = await import('./quiet-policy')
const { clearDeferredQuietCard, endDeferredSession, noteQuietSignals, queueDeferredTrigger, readDeferralState } =
  await import('./features/session-context/deferred-quiet-card')
const { applyAskContext, createAskContextGate } = await import('./features/session-context/ask-context')
const { createAskTurns } = await import('./features/session-context/ask-turn')
const { AskStartSchema } = await import('@shared/ipc')
const { askContext } = await import('@shared/session-context-request')
type ContextHandle = import('./features/session-context/meeting-context-registry').ContextHandle
type AskGoal = import('./features/session-context/ask-handoff').AskGoal

const focus = { voice: 'unknown' as const, text: 'unknown' as const }

function resetNoticeCapture(): void {
  shown.length = 0
  control.throwTitle = ''
  control.supported = true
  installScreenShareReader(null)
}

function noticeText(): Array<{ title: string; body: string }> {
  return shown.map((notice) => ({ title: notice.title, body: notice.body }))
}

function remind(body = 'Aster planning starts in less than a minute', onClick: () => void = () => undefined) {
  return showQuietNotification({ title: 'Meeting starting soon', body, onClick })
}

function arm(
  extra: {
    getQuietMode?: () => QuietPolicyInput['quietMode']
    isInCall?: () => boolean
    readScreenShare?: () => QuietPolicyInput['screenShare']
    readFocus?: () => QuietPolicyInput['focus']
    onQuietReleased?: (batch: QuietDeferredBatch) => void
  } = {}
): void {
  configureQuietOutput({
    getQuietMode: () => 'calls-and-screen-sharing',
    isInCall: () => false,
    monitorIntervalMs: 60_000,
    ...extra
  })
}

describe('quiet output steps the deferral machine', () => {
  afterEach(() => {
    clearDeferredQuietCard()
    configureQuietOutput({})
    resetNoticeCapture()
  })

  it('quietActionForAsk records a live call as quiet before the ask is gated', () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => true,
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
    expect(readDeferralState().quiet).toBe(true)
    expect(readDeferralState().screenSharing).toBe(false)
  })

  it('quietActionForAsk records a live share', () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => false,
      readScreenShare: () => ({ available: true, state: 'sharing' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('autoAnswerCard')).toBe('defer')
    expect(readDeferralState().screenSharing).toBe(true)
    expect(readDeferralState().quiet).toBe(true)
  })

  it('the release callback steps quiet-end before the renderer is told', () => {
    let inCall = true
    const released: QuietDeferredBatch[] = []
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => inCall,
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => focus,
      onQuietReleased: (batch) => {
        expect(readDeferralState().name).toBe('released')
        released.push(batch)
      },
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
    queueDeferredTrigger({ prompt: 'Draft', transcript: 'THEM: what is the budget', kind: 'question' })
    expect(readDeferralState().name).toBe('deferred')
    inCall = false
    readQuietPolicy()
    expect(released).toHaveLength(1)
    expect(released[0].channels).toContain('proactiveSuggestion')
    expect(readDeferralState().trigger?.kind).toBe('question')
  })

  const turnOf = (mode: 'suggest' | 'answer', outputIntent: 'ambient' | 'prepared') => ({
    id: `${mode}-${outputIntent}`,
    mode,
    handle: {
      snapshot: { scope: { tenantId: 'tenant-a', userId: 'owner-a', sessionId: 'meeting-1' } }
    } as unknown as ContextHandle,
    outputIntent,
    ask: { mode, outputIntent, prompt: 'Draft', transcript: 'SAID IN THE CALL' } as AskGoal
  })

  it.each([
    ['suggest', 'proactiveSuggestion'],
    ['answer', 'autoAnswerCard']
  ] as const)('the end of a call asks again for the card that waited (%s), and for no other', async (mode, channel) => {
    const released: QuietDeferredBatch[] = []
    arm({ isInCall: () => true, onQuietReleased: (batch) => released.push(batch) })
    const turns = createAskTurns({ send: () => undefined, streams: new Map(), quietAction: quietActionForAsk })
    expect(await turns.begin(turnOf(mode, 'ambient'))).toBeNull()
    endDeferredSession('meeting-1')
    expect(released.map((batch) => batch.channels)).toEqual([[channel]])
  })

  it('a suggestion prepared unseen is refused in a call, and nothing is owed for it when the call or quiet ends', async () => {
    const released: QuietDeferredBatch[] = []
    let quietMode: QuietPolicyInput['quietMode'] = 'calls-and-screen-sharing'
    arm({
      getQuietMode: () => quietMode,
      isInCall: () => true,
      onQuietReleased: (batch) => released.push(batch)
    })
    const turns = createAskTurns({ send: () => undefined, streams: new Map(), quietAction: quietActionForAsk })
    expect(await turns.begin(turnOf('suggest', 'prepared'))).toBeNull()
    expect(readDeferralState().trigger).toBeNull()
    endDeferredSession('meeting-1')
    quietMode = 'off'
    expect(readQuietPolicy().proactiveSuggestion).toBe('allow')
    expect(released).toEqual([])
  })

  it('session end shows the held card once while the share reader still says unknown', async () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => false,
      readScreenShare: () => ({ available: false, state: 'unknown' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: quietActionForAsk
    })
    const handle = {
      snapshot: { scope: { tenantId: 'tenant-a', userId: 'owner-a', sessionId: 'meeting-1' } }
    } as unknown as ContextHandle
    await turns.begin({
      id: 'held',
      mode: 'suggest',
      handle,
      outputIntent: 'ambient',
      ask: { mode: 'suggest', outputIntent: 'ambient', prompt: 'Draft', transcript: 'HELD AFTER CALL' } as AskGoal
    })
    noteQuietSignals({ quiet: true, screenSharing: true })
    endDeferredSession('meeting-1')
    const suggest = AskStartSchema.parse({
      id: 'replay',
      mode: 'suggest',
      outputIntent: 'ambient',
      prompt: '',
      context: askContext('conversation', { field: true }),
      history: []
    })
    expect(
      applyAskContext(
        suggest,
        {
          registry: { acquire: () => null },
          frame: { processId: 1, routingId: 1 },
          redact: false,
          ownerId: 'owner-a'
        },
        createAskContextGate()
      )
    ).toBeNull()
    expect(suggest.transcript).toContain('HELD AFTER CALL')
    const replay = await turns.begin({
      id: 'replay',
      mode: 'suggest',
      handle: null,
      outputIntent: 'ambient',
      ask: suggest
    })
    expect(replay).not.toBeNull()
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
  })
})

describe('time-critical meeting reminders and import notices', () => {
  afterEach(() => {
    configureQuietOutput({})
    resetNoticeCapture()
  })

  it('delivers a reminder and an import notice under the default mode when no share reader is installed', () => {
    const reminderClick = vi.fn()
    const importClick = vi.fn()
    installScreenShareReader(null)
    arm()
    expect(showQuietNotification({ title: 'Suggestions ready', body: '1 new suggestion', directRequest: false })).toBe(
      'defer'
    )
    expect(showQuietNotification({ title: 'Routine', body: 'Water the plants' })).toBe('defer')
    expect(remind(undefined, reminderClick)).toBe('allow')
    expect(notifyImportComplete({ title: 'Aster planning' }, importClick)).toBe('allow')
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' },
      { title: 'Import complete', body: 'Aster planning transcript and summary are ready.' }
    ])
    shown[0]?.click?.()
    shown[1]?.click?.()
    expect(reminderClick).toHaveBeenCalledOnce()
    expect(importClick).toHaveBeenCalledOnce()
    expect(notifyImportComplete({ title: 'Aster planning', recapError: 'retry' }, () => undefined)).toBe('allow')
    expect(shown[2]?.body).toBe('Aster planning transcript is ready. Summary needs a retry.')
  })

  it('shows a share-deferred reminder and import once, with the original title, body and click', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    const released = vi.fn()
    const reminderClick = vi.fn()
    const importClick = vi.fn()
    installScreenShareReader(() => ({ available: true, state }))
    arm({ onQuietReleased: released })
    expect(remind('Aster planning starts in less than a minute', reminderClick)).toBe('defer')
    expect(notifyImportComplete({ title: 'Birch review' }, importClick)).toBe('defer')
    expect(remind('Birch review starts in less than a minute')).toBe('defer')
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    expect(released).not.toHaveBeenCalled()
    state = 'not-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' },
      { title: 'Import complete', body: 'Birch review transcript and summary are ready.' },
      { title: 'Meeting starting soon', body: 'Birch review starts in less than a minute' }
    ])
    expect(shown[0]?.click).toBe(reminderClick)
    expect(shown[1]?.click).toBe(importClick)
    shown[0]?.click?.()
    expect(reminderClick).toHaveBeenCalledOnce()
    readQuietPolicy()
    expect(shown).toHaveLength(3)
    expect(released).not.toHaveBeenCalled()
    expect(remind('Cedar sync starts in less than a minute')).toBe('allow')
    expect(shown).toHaveLength(4)
  })

  it('defers a reminder while quiet mode is always, shows system and direct notices, then releases once', () => {
    let mode: QuietPolicyInput['quietMode'] = 'always'
    const released = vi.fn()
    arm({ getQuietMode: () => mode, onQuietReleased: released })
    expect(remind()).toBe('defer')
    expect(showQuietNotification({ title: 'Update ready to install', body: 'ready', systemNotice: true })).toBe('allow')
    expect(showQuietNotification({ title: 'Account linked', body: 'Ready.', directRequest: true })).toBe('allow')
    expect(noticeText()).toEqual([
      { title: 'Update ready to install', body: 'ready' },
      { title: 'Account linked', body: 'Ready.' }
    ])
    mode = 'calls-and-screen-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Update ready to install', body: 'ready' },
      { title: 'Account linked', body: 'Ready.' },
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(3)
    expect(released).not.toHaveBeenCalled()
  })

  it('keeps holding a reminder until every time-critical signal has cleared', () => {
    let mode: QuietPolicyInput['quietMode'] = 'always'
    let text: QuietPolicyInput['focus']['text'] = 'active'
    arm({
      getQuietMode: () => mode,
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => ({ voice: 'inactive', text })
    })
    expect(remind()).toBe('defer')
    mode = 'off'
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    text = 'inactive'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(1)
  })

  it('shows a reminder during a call, and again after a reported share ends while the call continues', () => {
    let inCall = true
    let state: 'sharing' | 'not-sharing' | 'unknown' = 'unknown'
    installScreenShareReader(() => ({ available: state !== 'unknown', state }))
    arm({ isInCall: () => inCall })
    expect(remind()).toBe('allow')
    expect(shown).toHaveLength(1)
    state = 'sharing'
    expect(remind('Birch review starts in less than a minute')).toBe('defer')
    state = 'not-sharing'
    readQuietPolicy()
    expect(noticeText().map((notice) => notice.body)).toEqual([
      'Aster planning starts in less than a minute',
      'Birch review starts in less than a minute'
    ])
    expect(inCall).toBe(true)
    readQuietPolicy()
    expect(shown).toHaveLength(2)
  })

  it('holds a reminder for a reported share when quiet mode is off, and voice Focus alone does not hold it', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    arm({
      getQuietMode: () => 'off',
      readScreenShare: () => ({ available: true, state }),
      readFocus: () => focus
    })
    expect(remind()).toBe('defer')
    expect(shown).toHaveLength(0)
    state = 'not-sharing'
    readQuietPolicy()
    expect(shown).toHaveLength(1)
    readQuietPolicy()
    expect(shown).toHaveLength(1)
    arm({
      getQuietMode: () => 'off',
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => ({ voice: 'active', text: 'inactive' })
    })
    expect(remind('Birch review starts in less than a minute')).toBe('allow')
    expect(shown).toHaveLength(2)
  })

  it('rebuilds only the reminder when an ambient toast deferred by the same share is released', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    const released: QuietDeferredBatch[] = []
    arm({
      readScreenShare: () => ({ available: true, state }),
      readFocus: () => focus,
      onQuietReleased: (batch) => released.push(batch)
    })
    expect(remind()).toBe('defer')
    expect(showQuietNotification({ title: 'Suggestions ready', body: '1 new suggestion', directRequest: false })).toBe(
      'defer'
    )
    state = 'not-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    expect(released).toHaveLength(1)
    expect(released[0]?.channels).toEqual(['toast'])
    readQuietPolicy()
    expect(shown).toHaveLength(1)
    expect(released).toHaveLength(1)
  })

  it('treats ownerNotice as the explicit switch, including a click target opted out of the reminder rule', () => {
    arm()
    expect(
      showQuietNotification({
        title: 'Import complete',
        body: 'Aster planning transcript and summary are ready.',
        ownerNotice: true
      })
    ).toBe('allow')
    expect(
      showQuietNotification({
        title: 'Suggestions ready',
        body: '1 new suggestion',
        onClick: () => undefined,
        ownerNotice: false
      })
    ).toBe('defer')
    expect(noticeText()).toEqual([
      { title: 'Import complete', body: 'Aster planning transcript and summary are ready.' }
    ])
  })

  it('holds a reminder when a reader is installed but its state is unknown, then shows the original body', () => {
    let state: 'unknown' | 'not-sharing' = 'unknown'
    installScreenShareReader(() => ({ available: true, state }))
    arm()
    expect(remind()).toBe('defer')
    expect(shown).toHaveLength(0)
    state = 'not-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(1)
  })

  it('delivers an empty title and body rather than dropping the notice', () => {
    arm()
    expect(showQuietNotification({ title: '', body: '', onClick: () => undefined })).toBe('allow')
    expect(noticeText()).toEqual([{ title: '', body: '' }])
  })

  it('does not keep a reminder that could not be shown because notifications were unsupported', () => {
    control.supported = false
    arm()
    expect(remind()).toBe('drop')
    expect(shown).toHaveLength(0)
    control.supported = true
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    expect(remind('Birch review starts in less than a minute')).toBe('allow')
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Birch review starts in less than a minute' }
    ])
  })

  it('keeps a deferred reminder while notifications are unsupported and shows it once they are', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    installScreenShareReader(() => ({ available: true, state }))
    arm()
    expect(remind()).toBe('defer')
    state = 'not-sharing'
    control.supported = false
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    control.supported = true
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(1)
  })

  it('lets an immediate OS rejection surface, and still releases the other deferred notices', () => {
    const earlyClick = vi.fn()
    control.throwTitle = 'Meeting starting soon'
    arm()
    expect(() => remind(undefined, earlyClick)).toThrow(/notification rejected/)
    expect(shown).toHaveLength(0)
    control.throwTitle = ''
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    expect(shown[0]?.click).toBe(earlyClick)
    readQuietPolicy()
    expect(shown).toHaveLength(1)

    shown.length = 0
    let state: 'sharing' | 'not-sharing' = 'sharing'
    installScreenShareReader(() => ({ available: true, state }))
    arm()
    const clickA = vi.fn()
    expect(showQuietNotification({ title: 'Notice A', body: 'first', onClick: clickA })).toBe('defer')
    expect(showQuietNotification({ title: 'Notice B', body: 'second', onClick: () => undefined })).toBe('defer')
    control.throwTitle = 'Notice A'
    state = 'not-sharing'
    expect(() => readQuietPolicy()).not.toThrow()
    expect(noticeText()).toEqual([{ title: 'Notice B', body: 'second' }])
    control.throwTitle = ''
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Notice B', body: 'second' },
      { title: 'Notice A', body: 'first' }
    ])
    expect(shown[1]?.click).toBe(clickA)
    shown[1]?.click?.()
    expect(clickA).toHaveBeenCalledOnce()
    readQuietPolicy()
    expect(shown).toHaveLength(2)
  })

  it('drops a deferred notice after a second release attempt fails', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    installScreenShareReader(() => ({ available: true, state }))
    arm()
    expect(remind()).toBe('defer')
    control.throwTitle = 'Meeting starting soon'
    state = 'not-sharing'
    expect(() => readQuietPolicy()).not.toThrow()
    expect(() => readQuietPolicy()).not.toThrow()
    expect(shown).toHaveLength(0)
    control.throwTitle = ''
    readQuietPolicy()
    expect(shown).toHaveLength(0)
  })

  it('holds a reminder and an import that arrive while notifications are unsupported and quiet mode is always', () => {
    let mode: QuietPolicyInput['quietMode'] = 'always'
    const importClick = vi.fn()
    control.supported = false
    arm({ getQuietMode: () => mode })
    expect(remind()).toBe('defer')
    expect(notifyImportComplete({ title: 'Aster planning' }, importClick)).toBe('defer')
    expect(shown).toHaveLength(0)
    control.supported = true
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    mode = 'calls-and-screen-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' },
      { title: 'Import complete', body: 'Aster planning transcript and summary are ready.' }
    ])
    expect(shown[1]?.click).toBe(importClick)
    readQuietPolicy()
    expect(shown).toHaveLength(2)
  })

  it('does not hold a direct request or a system notice just because it has a click target', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    let mode: QuietPolicyInput['quietMode'] = 'always'
    const directClick = vi.fn()
    const systemClick = vi.fn()
    installScreenShareReader(() => ({ available: true, state }))
    arm({ getQuietMode: () => mode })
    expect(
      showQuietNotification({
        title: 'Account linked',
        body: 'Ready.',
        directRequest: true,
        onClick: directClick
      })
    ).toBe('allow')
    expect(
      showQuietNotification({
        title: 'Update ready to install',
        body: 'ready',
        systemNotice: true,
        onClick: systemClick
      })
    ).toBe('allow')
    shown[0]?.click?.()
    shown[1]?.click?.()
    expect(directClick).toHaveBeenCalledOnce()
    expect(systemClick).toHaveBeenCalledOnce()
    expect(remind('Cedar sync starts in less than a minute')).toBe('defer')
    state = 'not-sharing'
    readQuietPolicy()
    expect(shown).toHaveLength(2)
    mode = 'off'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Account linked', body: 'Ready.' },
      { title: 'Update ready to install', body: 'ready' },
      { title: 'Meeting starting soon', body: 'Cedar sync starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(3)
  })

  it('keeps a reminder held when a reported share ends while quiet mode is still always', () => {
    let mode: QuietPolicyInput['quietMode'] = 'always'
    let state: 'sharing' | 'not-sharing' = 'sharing'
    arm({
      getQuietMode: () => mode,
      readScreenShare: () => ({ available: true, state })
    })
    expect(remind()).toBe('defer')
    state = 'not-sharing'
    readQuietPolicy()
    expect(shown).toHaveLength(0)
    mode = 'calls-and-screen-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    readQuietPolicy()
    expect(shown).toHaveLength(1)
  })

  it('releases a deferred import once with the retry body', () => {
    let state: 'sharing' | 'not-sharing' = 'sharing'
    const importClick = vi.fn()
    arm({ readScreenShare: () => ({ available: true, state }) })
    expect(notifyImportComplete({ title: 'Cedar sync', recapError: 'retry' }, importClick)).toBe('defer')
    state = 'not-sharing'
    readQuietPolicy()
    expect(noticeText()).toEqual([
      { title: 'Import complete', body: 'Cedar sync transcript is ready. Summary needs a retry.' }
    ])
    expect(shown[0]?.click).toBe(importClick)
    readQuietPolicy()
    expect(shown).toHaveLength(1)
  })

  it('delivers a reminder when a share state is set but the reader says it is unavailable', () => {
    arm({ readScreenShare: () => ({ available: false, state: 'sharing' }) })
    expect(remind()).toBe('allow')
    expect(noticeText()).toEqual([
      { title: 'Meeting starting soon', body: 'Aster planning starts in less than a minute' }
    ])
    expect(showQuietNotification({ title: 'Routine', body: 'Water the plants' })).toBe('defer')
    expect(shown).toHaveLength(1)
  })
})
