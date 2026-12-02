import { describe, expect, it } from 'vitest'
import { MODIFIER_BITS as B } from '@shared/voice/modifier-mask'
import { createChordWatcher, type ChordGateBlock, type ChordWatcherEvent } from './chord-watcher'
import type { LineHelperHandlers } from '../infra/process/line-helper-host'

const CHORD = B.rightCommand
const SPEC = { command: '/synthetic/mac-helper', args: ['watch-modifiers'] } as const

/**
 * The early signal (key-down, before the hold threshold) that lets dictation start opening the microphone. It is a
 * separate callback, not a chord event: the helper protocol and the event union are unchanged.
 */
function setup(over: { latch?: boolean; withPending?: boolean } = {}) {
  const world = { gate: null as ChordGateBlock | null, clock: 1_000_000 }
  const events: ChordWatcherEvent[] = []
  const pending: string[] = []
  const timers: Array<{ id: number; at: number; cb: () => void; cleared: boolean }> = []
  let handlers: LineHelperHandlers | null = null
  let nextTimer = 1
  let seq = 10
  const watcher = createChordWatcher({
    helperSpec: () => SPEC,
    spawnHelper: (_spec, h) => {
      handlers = h
      return { kill: () => undefined }
    },
    enabled: () => true,
    signedIn: () => true,
    gate: () => world.gate,
    chordMask: () => CHORD,
    latchEnabled: () => over.latch === true,
    assistiveTechnologyActive: () => false,
    now: () => world.clock,
    timers: {
      set: (cb, ms) => {
        const t = { id: nextTimer++, at: world.clock + ms, cb, cleared: false }
        timers.push(t)
        return t.id
      },
      clear: (id) => {
        const t = timers.find((x) => x.id === id)
        if (t) t.cleared = true
      }
    },
    onEvent: (event) => events.push(event),
    onPending: over.withPending === false ? undefined : (phase) => pending.push(phase),
    audit: () => undefined
  })
  const advance = (ms: number): void => {
    const target = world.clock + ms
    for (;;) {
      const due = timers.filter((t) => !t.cleared && t.at <= target).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      due.cleared = true
      world.clock = Math.max(world.clock, due.at)
      due.cb()
    }
    world.clock = target
  }
  const send = (mask: number, otherKey = false): void => {
    if (otherKey) seq += 1
    handlers?.onLine(`m ${mask} ${seq}`)
  }
  watcher.refresh()
  send(0)
  return { world, watcher, events, pending, advance, send, crash: () => handlers?.onExit({ code: 1, signal: null }) }
}

describe('early arm signal (key-down before the hold threshold)', () => {
  it('says start on key-down, with no chord event yet', () => {
    const t = setup()
    t.send(CHORD)
    expect(t.pending).toEqual(['start'])
    expect(t.events).toEqual([])
  })

  it('says cancel when the key comes up before the threshold, and never opens a turn', () => {
    const t = setup()
    t.send(CHORD)
    t.advance(100)
    t.send(0)
    t.advance(500)
    expect(t.pending).toEqual(['start', 'cancel'])
    expect(t.events).toEqual([])
  })

  it('a hold past the threshold keeps the arm: armed follows and no cancel is sent', () => {
    const t = setup()
    t.send(CHORD)
    t.advance(250)
    expect(t.events).toEqual([{ type: 'armed' }])
    t.advance(1000)
    t.send(0)
    expect(t.pending).toEqual(['start'])
  })

  it('another key during the wait cancels the arm', () => {
    const t = setup()
    t.send(CHORD)
    t.send(CHORD, true)
    expect(t.pending).toEqual(['start', 'cancel'])
  })

  it('a gate that refuses (a meeting is reserved) never arms', () => {
    const t = setup()
    t.world.gate = 'meeting'
    t.send(CHORD)
    expect(t.pending).toEqual([])
  })

  it('a gate that closes during the wait cancels the arm when the hold is refused', () => {
    const t = setup()
    t.send(CHORD)
    t.world.gate = 'meeting'
    t.advance(250)
    expect(t.events).toEqual([{ type: 'refused', reason: 'meeting' }])
    expect(t.pending).toEqual(['start', 'cancel'])
  })

  it('a lost helper cancels the arm', () => {
    const t = setup()
    t.send(CHORD)
    t.crash()
    expect(t.pending).toEqual(['start', 'cancel'])
  })

  it('a double press latches at once and needs no early arm for its second press', () => {
    const t = setup({ latch: true })
    t.send(CHORD)
    t.advance(100)
    t.send(0)
    t.advance(100)
    t.send(CHORD)
    expect(t.events).toEqual([{ type: 'latched' }])
    expect(t.pending).toEqual(['start', 'cancel'])
  })

  it('works with no listener', () => {
    const t = setup({ withPending: false })
    t.send(CHORD)
    t.advance(250)
    expect(t.events).toEqual([{ type: 'armed' }])
  })
})
