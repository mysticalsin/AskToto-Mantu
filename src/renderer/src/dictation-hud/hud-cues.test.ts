import { describe, expect, it } from 'vitest'
import { HUD_CUE_KINDS } from '@shared/dictation-hud'
import { CUE_PEAK, CUE_TOTAL_MAX_S, cueForView, cueNotes, playCue, type CueContext } from './hud-cues'

describe('which cue a view change makes', () => {
  it('a start cue when listening begins, a stop cue when listening ends, an error cue on a failure', () => {
    expect(cueForView('starting', 'listening')).toBe('start')
    expect(cueForView(null, 'listening')).toBe('start')
    expect(cueForView('listening', 'thinking')).toBe('stop')
    expect(cueForView('thinking', 'failed')).toBe('error')
    expect(cueForView('listening', 'failed')).toBe('error')
  })

  it('stays silent for everything else, and never repeats a cue for the same state', () => {
    expect(cueForView('listening', 'listening')).toBeNull()
    expect(cueForView('failed', 'failed')).toBeNull()
    expect(cueForView('thinking', 'inserting')).toBeNull()
    expect(cueForView('inserting', 'done')).toBeNull()
    expect(cueForView('starting', 'thinking')).toBeNull()
    expect(cueForView(null, 'starting')).toBeNull()
  })
})

describe('the cue notes (R10 procedural earcons)', () => {
  it('start rises, stop falls, error is low double starting at 180 Hz', () => {
    const start = cueNotes('start')
    const stop = cueNotes('stop')
    expect(start[1]!.hz).toBeGreaterThan(start[0]!.hz)
    expect(stop[1]!.hz).toBeLessThan(stop[0]!.hz)
    expect(cueNotes('error')[0]!.hz).toBe(180)
    expect(cueNotes('error').every((n) => n.hz < 300)).toBe(true)
  })

  it('lock plays ascending C-major triad, done plays A-major chord, warning plays 440/523 Hz, command uses FM shimmer', () => {
    expect(cueNotes('lock').map((n) => n.hz)).toEqual([523, 659, 784])
    expect(cueNotes('done').map((n) => Math.round(n.hz))).toEqual([440, 554, 659])
    expect(cueNotes('warning').map((n) => n.hz)).toEqual([440, 523])
    expect(cueNotes('command')[0]!.fmHz).toBeGreaterThan(0)
  })

  it('every cue is short and quiet: it must never be mistaken for speech by the recognizer', () => {
    for (const cue of HUD_CUE_KINDS) {
      const notes = cueNotes(cue)
      const end = Math.max(...notes.map((n) => n.at + n.dur))
      expect(end, cue).toBeLessThanOrEqual(CUE_TOTAL_MAX_S)
      expect(CUE_PEAK).toBeLessThanOrEqual(0.06)
    }
  })
})

function fakeContext() {
  const log: Array<{ hz: number; start: number; stop: number }> = []
  const ctx: CueContext = {
    currentTime: 10,
    state: 'running',
    resume: () => Promise.resolve(),
    destination: {} as AudioNode,
    createOscillator() {
      const rec = { hz: 0, start: 0, stop: 0 }
      log.push(rec)
      const osc = {
        type: 'sine',
        frequency: {
          set value(v: number) {
            rec.hz = v
          }
        },
        connect: (n: unknown) => n,
        start: (t: number) => void (rec.start = t),
        stop: (t: number) => void (rec.stop = t)
      }
      return osc as unknown as OscillatorNode
    },
    createGain() {
      return {
        gain: {
          setValueAtTime: () => undefined,
          linearRampToValueAtTime: () => undefined,
          exponentialRampToValueAtTime: () => undefined
        },
        connect: (n: unknown) => n
      } as unknown as GainNode
    }
  }
  return { ctx, log }
}

describe('playing a cue', () => {
  it('schedules one oscillator per note from now, never in the past', () => {
    const t = fakeContext()
    playCue(t.ctx, 'start')
    expect(t.log).toHaveLength(cueNotes('start').length)
    expect(t.log.every((o) => o.start >= 10 && o.stop > o.start)).toBe(true)
  })

  it('synthesizes lock, done, warning, and command cues cleanly', () => {
    for (const cue of ['lock', 'done', 'warning', 'command'] as const) {
      const t = fakeContext()
      playCue(t.ctx, cue)
      expect(t.log.length, cue).toBeGreaterThanOrEqual(cueNotes(cue).length)
      expect(
        t.log.every((o) => o.start >= 10 && o.stop > o.start),
        cue
      ).toBe(true)
    }
  })

  it('wakes a suspended context and never throws when audio is unavailable', () => {
    const t = fakeContext()
    let resumed = 0
    t.ctx.state = 'suspended'
    t.ctx.resume = () => {
      resumed++
      return Promise.resolve()
    }
    playCue(t.ctx, 'stop')
    expect(resumed).toBe(1)
    const broken = {
      ...t.ctx,
      createOscillator: () => {
        throw new Error('no audio')
      }
    } as CueContext
    expect(() => playCue(broken, 'error')).not.toThrow()
  })
})
