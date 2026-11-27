import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarTodayResult } from '../../../../shared/ipc'
import type { QuietPolicy } from '../../../../shared/quiet-mode-settings'
import type { VoiceStateSnapshot } from '../../../../shared/voice/voice-turn'
import { OverlayPeekBody, OverlayPeek } from '../OverlayPeek'
import { PeekContent, watchPeekSources, type PeekBridges, type PeekSources } from './PeekContent'
import { peekAriaLabel, peekView } from './peek-model'

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0)

function stateBridge<T>(initial: T | null) {
  const listeners = new Set<(s: T) => void>()
  let resolve: (v: T | null) => void = () => {}
  const pending = new Promise<T | null>((r) => {
    resolve = r
  })
  return {
    getState: vi.fn(() => pending),
    onState: vi.fn((cb: (s: T) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }),
    push: (s: T) => {
      for (const cb of listeners) cb(s)
    },
    reply: () => resolve(initial),
    listeners
  }
}

const QUIET: QuietPolicy = {
  toast: 'defer',
  sound: 'allow',
  spokenReply: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}

function voiceSnap(state: VoiceStateSnapshot['state'], revision: number): VoiceStateSnapshot {
  return {
    revision,
    state,
    turnId: 't',
    reason: null,
    message: 'SENTINEL-voice',
    enabled: true,
    shortcut: 'unavailable' as VoiceStateSnapshot['shortcut']
  }
}

function fakeBridges() {
  const dictation = stateBridge({ state: 'listening' as const, enabled: true })
  const voice = stateBridge(voiceSnap('confirming', 1))
  const offSettings = vi.fn()
  const offReleased = vi.fn()
  const offMeeting = vi.fn()
  const quiet = {
    getQuietPolicy: vi.fn(async () => QUIET),
    onSettingsChanged: vi.fn(() => offSettings),
    onQuietOutputReleased: vi.fn(() => offReleased),
    onMeetingPhaseChanged: vi.fn(() => offMeeting)
  }
  const calendarResult: CalendarTodayResult = { ok: true, events: [] }
  const calendarToday = vi.fn(async () => calendarResult)
  const bridges: PeekBridges = { dictation, voice, quiet, calendarToday }
  return { bridges, dictation, voice, quiet, calendarToday, offSettings, offReleased, offMeeting }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe('notch peek content (G52)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('island peek renders glyph row and aria label from bridges', async () => {
    const f = fakeBridges()
    let sources: PeekSources = {}
    const stop = watchPeekSources(f.bridges, (patch) => {
      sources = { ...sources, ...patch }
    })
    f.dictation.reply()
    f.voice.reply()
    await flush()
    stop()
    const view = peekView({
      activity: { dictation: sources.dictation ?? null, now: NOW },
      listening: true,
      degraded: false,
      voice: sources.voice ?? null,
      quietPolicy: sources.quietPolicy ?? null,
      calendar: sources.calendar ?? null,
      now: NOW
    })
    const html = renderToStaticMarkup(
      <OverlayPeekBody view={view} reducedMotion={false} onReveal={vi.fn()} stealth={false} />
    )
    expect(html).toContain('overlay-peek__row')
    expect(html).toContain('data-peek-primary="activity"')
    expect(html).toContain('aria-label="Show Métis. Dictating. Quiet mode on. 1 confirmation waiting."')
    expect(html).not.toContain('SENTINEL')
    expect(html.match(/<button/g)?.length).toBe(1)
  })

  it('idle view keeps the grip and the plain label', () => {
    const html = renderToStaticMarkup(
      <OverlayPeekBody
        view={peekView({
          activity: { now: NOW },
          listening: false,
          degraded: false,
          voice: null,
          quietPolicy: null,
          calendar: null,
          now: NOW
        })}
        reducedMotion={false}
        onReveal={vi.fn()}
        stealth={false}
      />
    )
    expect(html).toContain('overlay-peek__grip')
    expect(html).toContain('aria-label="Show Métis."')
  })

  it('hide rest renders no content and subscribes to no bridge', () => {
    const f = fakeBridges()
    const html = renderToStaticMarkup(<OverlayPeek rest="hide" onReveal={vi.fn()} stealth bridges={f.bridges} />)
    expect(html).toContain('overlay-hide-target')
    expect(html).not.toContain('overlay-peek__row')
    expect(html).not.toContain('overlay-peek__grip')
    expect(f.dictation.onState).not.toHaveBeenCalled()
    expect(f.quiet.getQuietPolicy).not.toHaveBeenCalled()
    expect(f.calendarToday).not.toHaveBeenCalled()
  })

  it('late getState reply does not overwrite a newer push', async () => {
    const f = fakeBridges()
    const seen: Array<VoiceStateSnapshot | null | undefined> = []
    const stop = watchPeekSources({ voice: f.voice }, (patch) => {
      if ('voice' in patch) seen.push(patch.voice)
    })
    f.voice.push(voiceSnap('idle', 2))
    f.voice.reply() // revision 1, older
    await flush()
    stop()
    expect(seen.map((s) => s?.state)).toEqual(['idle'])
  })

  it('only action is reveal: click calls onReveal, no bridge method besides reads is called', async () => {
    const f = fakeBridges()
    const stop = watchPeekSources(f.bridges, () => {})
    await flush()
    vi.advanceTimersByTime(6 * 60_000)
    await flush()
    stop()
    const called = Object.entries(f.quiet)
      .filter(([, fn]) => (fn as ReturnType<typeof vi.fn>).mock.calls.length > 0)
      .map(([name]) => name)
    expect(called.sort()).toEqual([
      'getQuietPolicy',
      'onMeetingPhaseChanged',
      'onQuietOutputReleased',
      'onSettingsChanged'
    ])
    expect(f.calendarToday).toHaveBeenCalledTimes(2)
    const onReveal = vi.fn()
    const element = OverlayPeekBody({
      view: peekView({
        activity: { now: NOW },
        listening: true,
        degraded: false,
        voice: null,
        quietPolicy: null,
        calendar: null,
        now: NOW
      }),
      reducedMotion: false,
      onReveal,
      stealth: false
    })
    const button = (element.props as { children: JSX.Element }).children
    ;(button.props as { onClick: () => void }).onClick()
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('reduced motion: no pulse class when prefers-reduced-motion matches', () => {
    const view = peekView({
      activity: { now: NOW },
      listening: true,
      degraded: false,
      voice: null,
      quietPolicy: null,
      calendar: null,
      now: NOW
    })
    expect(renderToStaticMarkup(<PeekContent view={view} reducedMotion={false} />)).toContain(
      'overlay-peek__glyph--pulse'
    )
    const still = renderToStaticMarkup(<PeekContent view={view} reducedMotion />)
    expect(still).not.toContain('--pulse')
    expect(still).toContain('overlay-peek__glyph')
    expect(peekAriaLabel(view)).toBe('Show Métis. Listening.')
  })

  it('unmount clears intervals and unsubscribes', async () => {
    const f = fakeBridges()
    const stop = watchPeekSources(f.bridges, () => {})
    await flush()
    expect(f.dictation.listeners.size).toBe(1)
    stop()
    expect(f.dictation.listeners.size).toBe(0)
    expect(f.voice.listeners.size).toBe(0)
    expect(f.offSettings).toHaveBeenCalledTimes(1)
    expect(f.offReleased).toHaveBeenCalledTimes(1)
    expect(f.offMeeting).toHaveBeenCalledTimes(1)
    const quietCalls = f.quiet.getQuietPolicy.mock.calls.length
    const calendarCalls = f.calendarToday.mock.calls.length
    vi.advanceTimersByTime(60 * 60_000)
    expect(f.quiet.getQuietPolicy.mock.calls.length).toBe(quietCalls)
    expect(f.calendarToday.mock.calls.length).toBe(calendarCalls)
    expect(vi.getTimerCount()).toBe(0)
  })
})
