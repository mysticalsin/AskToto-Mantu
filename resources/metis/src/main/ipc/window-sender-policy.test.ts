import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { IPC } from '@shared/ipc'
import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import { decideChannelSender, rendererWindowFromSearch, type SenderWindow } from '@shared/window-sender-policy'
import { SenderRefusal } from './sender-auth'
import {
  assertListedRead,
  installWindowSenderPolicy,
  resetWindowSenderPolicy,
  type PolicyEvent
} from './window-sender-policy'

const mainSender = { url: 'app://overlay/?exclusiveOnboarding=1' }
const coachSender = { url: 'app://overlay/?surface=coach&exclusiveOnboarding=1' }
const appSender = { url: 'app://helper/' }
const stranger = { url: 'app://nope/' }

let onboarding = false
const denied: Array<'sender' | 'frame'> = []

function frame(sender: { url: string }, parent: unknown = null): PolicyEvent {
  return { sender, senderFrame: { parent, url: sender.url } }
}

function eventFor(window: SenderWindow): PolicyEvent {
  if (window === 'coach-pin') return frame(coachSender)
  if (window === 'app') return frame(appSender)
  if (window === 'unknown') return frame(stranger)
  return frame(mainSender)
}

type Pair = {
  channel: string
  window: SenderWindow
  verdict: 'allow' | 'refuse'
  refusal?: 'sender-refusal'
}

const PAIRS: Pair[] = [
  { channel: IPC.settingsGet, window: 'main', verdict: 'allow' },
  { channel: IPC.settingsGet, window: 'onboarding', verdict: 'allow' },
  { channel: IPC.settingsGet, window: 'coach-pin', verdict: 'allow' },
  { channel: IPC.settingsGet, window: 'app', verdict: 'refuse' },
  { channel: IPC.settingsGet, window: 'unknown', verdict: 'refuse' },
  { channel: IPC.recoveredDraftCount, window: 'main', verdict: 'allow' },
  { channel: IPC.recoveredDraftCount, window: 'onboarding', verdict: 'refuse' },
  { channel: IPC.recoveredDraftCount, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.recoveredDraftCount, window: 'app', verdict: 'refuse' },
  { channel: IPC.windowMode, window: 'main', verdict: 'allow' },
  { channel: IPC.windowMode, window: 'onboarding', verdict: 'allow' },
  { channel: IPC.windowMode, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.windowMode, window: 'app', verdict: 'refuse' },
  { channel: IPC.rightEdgeState, window: 'main', verdict: 'allow' },
  { channel: IPC.rightEdgeState, window: 'onboarding', verdict: 'allow' },
  { channel: IPC.rightEdgeState, window: 'coach-pin', verdict: 'allow' },
  { channel: IPC.rightEdgeState, window: 'app', verdict: 'refuse' },
  { channel: IPC.brainEntityNames, window: 'main', verdict: 'allow' },
  { channel: IPC.brainEntityNames, window: 'onboarding', verdict: 'refuse' },
  { channel: IPC.brainEntityNames, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.brainEntityNames, window: 'app', verdict: 'refuse' },
  { channel: IPC.rendererCrash, window: 'main', verdict: 'allow' },
  { channel: IPC.rendererCrash, window: 'onboarding', verdict: 'allow' },
  { channel: IPC.rendererCrash, window: 'coach-pin', verdict: 'allow' },
  { channel: IPC.rendererCrash, window: 'app', verdict: 'allow' },
  { channel: IPC.rendererCrash, window: 'unknown', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.orgStatus, window: 'main', verdict: 'allow' },
  { channel: LIVE_COACH_IPC.orgStatus, window: 'onboarding', verdict: 'allow' },
  { channel: LIVE_COACH_IPC.orgStatus, window: 'coach-pin', verdict: 'allow' },
  { channel: LIVE_COACH_IPC.orgStatus, window: 'app', verdict: 'refuse', refusal: 'sender-refusal' },
  { channel: LIVE_COACH_IPC.orgStatus, window: 'unknown', verdict: 'refuse', refusal: 'sender-refusal' },
  { channel: LIVE_COACH_IPC.analyze, window: 'main', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.analyze, window: 'coach-pin', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.analyze, window: 'onboarding', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.consentSet, window: 'coach-pin', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.briefGet, window: 'coach-pin', verdict: 'refuse' },
  { channel: LIVE_COACH_IPC.modelReady, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.settingsSet, window: 'main', verdict: 'refuse' },
  { channel: IPC.settingsSet, window: 'onboarding', verdict: 'refuse' },
  { channel: IPC.settingsSet, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.setApiKey, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.windowHide, window: 'coach-pin', verdict: 'refuse' },
  { channel: IPC.windowHide, window: 'onboarding', verdict: 'refuse' }
]

beforeEach(() => {
  onboarding = false
  denied.length = 0
  installWindowSenderPolicy({
    mainSender: (event) =>
      event.sender === mainSender && event.senderFrame?.parent === null && event.senderFrame.url === mainSender.url,
    coachSender: (event) =>
      event.sender === coachSender && event.senderFrame?.parent === null && event.senderFrame.url === coachSender.url,
    onboardingLive: () => onboarding,
    appSender: (event) =>
      event.sender === appSender && event.senderFrame?.parent === null && event.senderFrame.url === appSender.url,
    onDenied: (reason) => denied.push(reason)
  })
})

afterEach(() => {
  resetWindowSenderPolicy()
})

describe('channel and window sender pairs', () => {
  it.each(PAIRS)('$channel from $window is $verdict', (pair) => {
    onboarding = pair.window === 'onboarding'
    expect(decideChannelSender(pair.window, pair.channel)).toBe(pair.verdict)
    const event = eventFor(pair.window)
    if (pair.verdict === 'allow') {
      expect(assertListedRead(event, pair.channel)).toBe(true)
      expect(denied).toEqual([])
      return
    }
    if (pair.refusal === 'sender-refusal') {
      expect(() => assertListedRead(event, pair.channel)).toThrow(SenderRefusal)
    } else {
      expect(() => assertListedRead(event, pair.channel)).toThrow('IPC denied: sender is not the main window')
    }
    expect(denied).toEqual(['sender'])
  })

  it('a coach subframe is refused for settings:get', () => {
    expect(() => assertListedRead(frame(coachSender, {}), IPC.settingsGet)).toThrow(
      'IPC denied: sender is not the main window'
    )
    expect(denied).toEqual(['frame'])
  })

  it('a missing frame is refused for renderer:crash', () => {
    expect(() => assertListedRead({ sender: appSender, senderFrame: null }, IPC.rendererCrash)).toThrow(
      'IPC denied: sender is not the main window'
    )
    expect(denied).toEqual(['frame'])
  })

  it('an uninstalled policy leaves the existing main-window gate in place', () => {
    resetWindowSenderPolicy()
    expect(assertListedRead(eventFor('coach-pin'), IPC.settingsGet)).toBe(false)
  })

  it('org-status refusal keeps the SenderRefusal reason', () => {
    try {
      assertListedRead(eventFor('unknown'), LIVE_COACH_IPC.orgStatus)
      throw new Error('expected a refusal')
    } catch (err) {
      expect(err).toBeInstanceOf(SenderRefusal)
      expect((err as SenderRefusal).reason).toBe('wrong-window')
      expect((err as SenderRefusal).surface).toBe('live-coach.org-status')
    }
  })
})

describe('renderer url role', () => {
  it('coach wins over the exclusive onboarding flag', () => {
    expect(rendererWindowFromSearch('?surface=coach&exclusiveOnboarding=1')).toBe('coach-pin')
    expect(rendererWindowFromSearch('?exclusiveOnboarding=1')).toBe('onboarding')
    expect(rendererWindowFromSearch('')).toBe('main')
  })
})

describe('registrations', () => {
  const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')

  it('settings:get, window:mode and renderer:crash consult the allowlist and keep assertMainWindow', () => {
    for (const [start, channel] of [
      ['ipcMain.handle(IPC.settingsGet', 'IPC.settingsGet'],
      ['ipcMain.handle(IPC.windowMode', 'IPC.windowMode'],
      ['ipcMain.handle(IPC.rendererCrash', 'IPC.rendererCrash']
    ] as const) {
      const from = index.indexOf(start)
      const body = index.slice(from, from + 240)
      expect(body).toContain(`assertListedRead(e, ${channel})`)
      expect(body).toContain('assertMainWindow(e)')
    }
  })

  it('brain names, recovered drafts and the right edge consult the allowlist', () => {
    const brain = readFileSync(join(__dirname, 'brain-ipc.ts'), 'utf8')
    const drafts = readFileSync(join(__dirname, 'recovered-draft-count-ipc.ts'), 'utf8')
    const edge = readFileSync(join(__dirname, 'right-edge-ipc.ts'), 'utf8')
    const coach = readFileSync(join(__dirname, 'live-coach-ipc.ts'), 'utf8')
    expect(brain).toContain('assertListedRead(e, IPC.brainEntityNames)')
    expect(drafts).toContain('assertListedRead(event, IPC.recoveredDraftCount)')
    expect(edge).toContain('assertListedRead(e, IPC.rightEdgeState)')
    expect(coach).toContain('assertListedRead(event as unknown as PolicyEvent, LIVE_COACH_IPC.orgStatus)')
  })

  it('recovered draft pushes do not reach an exclusive onboarding window', () => {
    const start = index.indexOf('function publishRecoveredDraftCount')
    const body = index.slice(start, start + 280)
    expect(body).toContain('onboardingExclusiveLive()')
  })

  it('the install binds the coach window, the main window and every app window top frame', () => {
    const src = readFileSync(join(__dirname, 'window-sender-install.ts'), 'utf8')
    expect(src).toContain('coachWebContents')
    expect(src).toContain('BrowserWindow.fromWebContents')
    expect(src).toContain('frame.url === contents.getURL()')
  })

  it('index.ts does not grow', () => {
    const lines = index.endsWith('\n') ? index.split('\n').length - 1 : index.split('\n').length
    expect(lines).toBeLessThanOrEqual(9081)
  })
})
