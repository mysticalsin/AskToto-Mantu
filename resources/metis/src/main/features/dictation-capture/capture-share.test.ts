import { describe, expect, it, vi } from 'vitest'
import type { DictationStatus } from '@shared/dictation-status'
import type { DictationCaptureHost, DictationCaptureSink } from '../dictation'
import { shareCaptureHost } from './capture-share'

interface FakeHost extends DictationCaptureHost {
  sink: DictationCaptureSink
  begins: string[]
  ends: Array<{ turnId: string; cancelled: boolean }>
  shown: string[]
  configured: Array<{ enabled: boolean; warmMs: number; cues?: boolean }>
  state: { busy: boolean }
  arms: number
  disarms: number
  keeps: number
  escapes: boolean[]
  disposed: number
}

function fakeHost(): FakeHost {
  const state = { busy: false }
  const host: FakeHost = {
    sink: undefined as unknown as DictationCaptureSink,
    begins: [],
    ends: [],
    shown: [],
    configured: [],
    state,
    arms: 0,
    disarms: 0,
    keeps: 0,
    escapes: [],
    disposed: 0,
    attach: (sink) => void (host.sink = sink),
    begin: (turn) => {
      host.begins.push(turn.turnId)
      state.busy = true
    },
    end: (turn) => {
      host.ends.push(turn)
      if (turn.cancelled) state.busy = false
    },
    arm: () => void (host.arms += 1),
    disarm: () => void (host.disarms += 1),
    keepArm: () => void (host.keeps += 1),
    escape: (on) => void host.escapes.push(on),
    armed: () => false,
    busy: () => state.busy,
    canShow: () => true,
    show: (status) => void host.shown.push(status.state),
    configure: (options) => void host.configured.push(options),
    dispose: () => void (host.disposed += 1)
  }
  return host
}

const sinkFake = (): DictationCaptureSink & { calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    capturing: (id) => void calls.push(`capturing:${id}`),
    failed: (id, reason) => void calls.push(`failed:${id}:${reason}`),
    transcript: (id, text) => void calls.push(`transcript:${id}:${text}`),
    nothing: (id, reason) => void calls.push(`nothing:${id}:${reason}`),
    abandon: (why) => void calls.push(`abandon:${why}`)
  }
}

const status = (state: DictationStatus['state']): DictationStatus => ({
  revision: 1,
  state,
  message: null,
  enabled: true,
  shortcut: 'running'
})

describe('shared capture host: one window, two sessions', () => {
  it('routes every sink event to the session that began that turn', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    const d = sinkFake()
    const v = sinkFake()
    dictation.attach(d)
    voice.attach(v)
    voice.begin({ turnId: 'v1', maxMs: 15_000 })
    host.sink.capturing('v1')
    host.sink.transcript('v1', 'hello')
    expect(v.calls).toEqual(['capturing:v1', 'transcript:v1:hello'])
    expect(d.calls).toEqual([])
    host.state.busy = false // the voice turn is over, so the host is free for the next turn
    dictation.begin({ turnId: 'd1', maxMs: 15_000 })
    host.sink.nothing('d1', 'no_speech')
    expect(d.calls).toEqual(['nothing:d1:no_speech'])
  })

  it('drops events for a turn nobody began and for a turn that already ended', () => {
    const host = fakeHost()
    const { voice } = shareCaptureHost(host)
    const v = sinkFake()
    voice.attach(v)
    host.sink.transcript('ghost', 'x')
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    host.sink.transcript('v1', 'once')
    host.sink.transcript('v1', 'twice')
    expect(v.calls).toEqual(['transcript:v1:once'])
  })

  it('sends an abandon (Escape, focus change) to the session that owns the live turn only', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    const d = sinkFake()
    const v = sinkFake()
    dictation.attach(d)
    voice.attach(v)
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    host.sink.abandon('escape')
    expect(v.calls).toEqual(['abandon:escape'])
    expect(d.calls).toEqual([])
  })

  it('a cancelled end frees the turn: a late event for it is dropped', () => {
    const host = fakeHost()
    const { voice } = shareCaptureHost(host)
    const v = sinkFake()
    voice.attach(v)
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    voice.end({ turnId: 'v1', cancelled: true })
    host.sink.transcript('v1', 'late')
    host.sink.abandon('focus')
    expect(v.calls).toEqual([])
  })

  it('a session cannot end or hear a turn that the other session began', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    dictation.attach(sinkFake())
    voice.attach(sinkFake())
    dictation.begin({ turnId: 'd1', maxMs: 1000 })
    voice.end({ turnId: 'd1', cancelled: true })
    expect(host.ends).toEqual([])
    dictation.end({ turnId: 'd1', cancelled: false })
    expect(host.ends).toEqual([{ turnId: 'd1', cancelled: false }])
  })

  it('merges configuration: on when either is on, the warm hold is the larger, sounds when either wants them', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    voice.configure({ enabled: true, warmMs: 0, cues: false })
    expect(host.configured.at(-1)).toEqual({ enabled: true, warmMs: 0, cues: false })
    dictation.configure({ enabled: true, warmMs: 8000, cues: true })
    expect(host.configured.at(-1)).toEqual({ enabled: true, warmMs: 8000, cues: true })
    dictation.configure({ enabled: false, warmMs: 0, cues: false })
    expect(host.configured.at(-1)).toEqual({ enabled: true, warmMs: 0, cues: false })
    voice.configure({ enabled: false, warmMs: 0, cues: false })
    expect(host.configured.at(-1)?.enabled).toBe(false)
  })

  it('a session cannot draw over the indicator while the other session has a live turn', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    dictation.attach(sinkFake())
    voice.attach(sinkFake())
    dictation.begin({ turnId: 'd1', maxMs: 1000 })
    voice.show(status('idle'))
    expect(host.shown).toEqual([])
    dictation.show(status('listening'))
    expect(host.shown).toEqual(['listening'])
  })

  it('shows when no turn is live, whoever asks', () => {
    const host = fakeHost()
    const { voice } = shareCaptureHost(host)
    voice.show(status('failed'))
    expect(host.shown).toEqual(['failed'])
  })

  it('the voice side never disposes the shared host; the dictation side does', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    voice.dispose()
    expect(host.disposed).toBe(0)
    dictation.dispose()
    expect(host.disposed).toBe(1)
  })

  it('arm and busy pass straight through', () => {
    const host = fakeHost()
    const { voice } = shareCaptureHost(host)
    voice.arm?.()
    expect(host.arms).toBe(1)
    expect(voice.busy()).toBe(false)
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    expect(voice.busy()).toBe(true)
    expect(vi.isMockFunction(voice.arm)).toBe(false)
  })

  it('only the session that armed the microphone can take the arm back', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    dictation.arm?.()
    voice.disarm?.()
    expect(host.disarms).toBe(0)
    dictation.disarm?.()
    expect(host.disarms).toBe(1)
    voice.arm?.()
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    // the turn took the arm over: nothing is left to disarm
    voice.disarm?.()
    expect(host.disarms).toBe(1)
  })

  it('a begin while the host is busy records no ownership and does not reach the host', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    const d = sinkFake()
    const v = sinkFake()
    dictation.attach(d)
    voice.attach(v)
    dictation.begin({ turnId: 'd1', maxMs: 1000 })
    voice.begin({ turnId: 'v1', maxMs: 1000 })
    expect(host.begins).toEqual(['d1'])
    host.sink.transcript('v1', 'stray')
    host.sink.abandon('escape')
    expect(v.calls).toEqual([])
    expect(d.calls).toEqual(['abandon:escape'])
  })

  it('Escape for a session passes through unless the other session has a live turn', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    voice.escape?.(true)
    expect(host.escapes).toEqual([true])
    dictation.attach(sinkFake())
    dictation.begin({ turnId: 'd1', maxMs: 1000 })
    voice.escape?.(false)
    expect(host.escapes).toEqual([true])
  })

  it('only the session that armed the microphone can keep the arm alive', () => {
    const host = fakeHost()
    const { dictation, voice } = shareCaptureHost(host)
    dictation.arm?.()
    voice.keepArm?.()
    expect(host.keeps).toBe(0)
    dictation.keepArm?.()
    expect(host.keeps).toBe(1)
  })

  it('preserves and forwards dictation HUD presentation, displayId, and extended host signals across voice refreshes', () => {
    const host = fakeHost()
    const previews: string[] = []
    const anchors: Array<unknown> = []
    host.sendPreview = (t) => void previews.push(t)
    host.setCaretAnchor = (r) => void anchors.push(r)
    const { dictation, voice } = shareCaptureHost(host)
    const presentation = {
      style: 'circle' as const,
      pillLayout: 'glass' as const,
      glassTint: 'violet' as const,
      glassSize: 'medium' as const,
      glassIdleOpacity: 0.72,
      edgeSide: 'bottom' as const,
      handsFree: false,
      livePillPreview: true
    }
    dictation.configure({
      enabled: true,
      warmMs: 120_000,
      cues: true,
      presentation,
      displayId: '2',
      menuBarActivityGlyph: true,
      meetingEdgeDock: true
    })
    // A subsequent voice refresh without presentation must never wipe dictation's chosen HUD style.
    voice.configure({ enabled: true, warmMs: 0, cues: false })
    const latest = host.configured.at(-1) as Record<string, unknown>
    expect(latest.presentation).toEqual(presentation)
    expect(latest.displayId).toBe('2')
    expect(latest.menuBarActivityGlyph).toBe(true)
    expect(latest.meetingEdgeDock).toBe(true)

    dictation.sendPreview?.('hello world')
    dictation.setCaretAnchor?.({ x: 100, y: 200, width: 2, height: 18 })
    expect(previews).toEqual(['hello world'])
    expect(anchors).toEqual([{ x: 100, y: 200, width: 2, height: 18 }])
  })
})
