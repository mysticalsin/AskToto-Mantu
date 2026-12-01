import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { holdSocketEvents, type HeldSocketEvent } from './relay-session'

const SEED = 20261129

type Kind = 'message' | 'close' | 'error'

class FakeSocket {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set<(event: unknown) => void>()
    set.add(fn)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  emit(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

function expected(kind: Kind, index: number): HeldSocketEvent {
  if (kind === 'message') return { type: 'message', data: `m${index}` }
  if (kind === 'close') return { type: 'close', code: 4000 + index, reason: `r${index}`, wasClean: index % 2 === 0 }
  return { type: 'error' }
}

function emit(socket: FakeSocket, kind: Kind, index: number): void {
  if (kind === 'message') socket.emit('message', { data: `m${index}` })
  else if (kind === 'close') {
    socket.emit('close', { code: 4000 + index, reason: `r${index}`, wasClean: index % 2 === 0 })
  } else socket.emit('error', {})
}

describe('provider socket events stay in order until the stream is bound (5da92aa2)', () => {
  it('events before release keep arrival order, and later events are not recorded', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Kind>('message', 'close', 'error'), { minLength: 0, maxLength: 12 }),
        fc.array(fc.constantFrom<Kind>('message', 'close', 'error'), { minLength: 0, maxLength: 4 }),
        (before, after) => {
          const socket = new FakeSocket()
          const held = holdSocketEvents(socket as unknown as WebSocket)
          before.forEach((kind, index) => emit(socket, kind, index))
          const released = [...held.release()]
          expect(released).toEqual(before.map(expected))
          after.forEach((kind, index) => emit(socket, kind, 100 + index))
          expect([...held.release()]).toEqual(released)
          expect(socket.listenerCount('message')).toBe(0)
          expect(socket.listenerCount('close')).toBe(0)
          expect(socket.listenerCount('error')).toBe(0)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an empty socket, a second release, and a close with no fields stay bounded', () => {
    const socket = new FakeSocket()
    const held = holdSocketEvents(socket as unknown as WebSocket)
    expect(held.release()).toEqual([])
    expect(held.release()).toEqual([])
    const again = holdSocketEvents(socket as unknown as WebSocket)
    socket.emit('close', {})
    socket.emit('message', {})
    expect(again.release()).toEqual([
      { type: 'close', code: undefined, reason: undefined, wasClean: undefined },
      { type: 'message', data: undefined }
    ])
  })
})
