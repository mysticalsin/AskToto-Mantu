import { describe, expect, it } from 'vitest'
import { orbBackingDpr, sizeOrbCanvas, subscribeDevicePixelRatio } from './orb-backing'

describe('orb canvas backing (Circle stays sharp on 1x and 2x)', () => {
  it('the Bar Circle keeps a 2x backing on a 1x display, and never exceeds 2x', () => {
    expect(orbBackingDpr(1, 2)).toBe(2)
    expect(orbBackingDpr(2, 2)).toBe(2)
    expect(orbBackingDpr(3, 2)).toBe(2)
    expect(orbBackingDpr(1.5, 2)).toBe(2)
  })

  it('an orb without a floor follows the display, capped at 2x', () => {
    expect(orbBackingDpr(1, 1)).toBe(1)
    expect(orbBackingDpr(1.5, 1)).toBe(1.5)
    expect(orbBackingDpr(2, 1)).toBe(2)
    expect(orbBackingDpr(3, 1)).toBe(2)
  })

  it('a missing or bogus reading falls back to 1x before the floor', () => {
    expect(orbBackingDpr(undefined, 1)).toBe(1)
    expect(orbBackingDpr(0, 1)).toBe(1)
    expect(orbBackingDpr(Number.NaN, 2)).toBe(2)
  })

  it('sizes the backing store once and reports whether it changed (a resize clears the canvas)', () => {
    const canvas = { width: 0, height: 0 }
    expect(sizeOrbCanvas(canvas, 64, orbBackingDpr(1, 2))).toBe(true)
    expect(canvas).toEqual({ width: 128, height: 128 })
    // The live loop after the first frame resolves the same backing: no reset to 64x64.
    expect(sizeOrbCanvas(canvas, 64, orbBackingDpr(1, 2))).toBe(false)
    expect(canvas).toEqual({ width: 128, height: 128 })
  })
})

describe('subscribeDevicePixelRatio (window moves between displays)', () => {
  function fakeEnv(start: number) {
    let dpr = start
    const queries = new Map<string, Set<() => void>>()
    const matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: (_type: string, cb: () => void) => {
        const set = queries.get(query) ?? new Set()
        set.add(cb)
        queries.set(query, set)
      },
      removeEventListener: (_type: string, cb: () => void) => queries.get(query)?.delete(cb)
    })) as unknown as typeof globalThis.matchMedia
    const move = (next: number): void => {
      const old = `(resolution: ${dpr}dppx)`
      dpr = next
      for (const cb of [...(queries.get(old) ?? [])]) cb()
    }
    const live = (): number => [...queries.values()].reduce((n, set) => n + set.size, 0)
    return { env: { matchMedia, devicePixelRatio: () => dpr }, move, live }
  }

  it('reports each change, re-arms for the new ratio, and disposes cleanly', () => {
    const { env, move, live } = fakeEnv(2)
    const seen: number[] = []
    const off = subscribeDevicePixelRatio((dpr) => seen.push(dpr), env)
    move(1)
    move(2)
    expect(seen).toEqual([1, 2])
    expect(live()).toBe(1)
    off()
    expect(live()).toBe(0)
    move(1)
    expect(seen).toEqual([1, 2])
  })

  it('is a no-op without matchMedia', () => {
    expect(() =>
      subscribeDevicePixelRatio(() => undefined, { matchMedia: undefined, devicePixelRatio: () => 1 })()
    ).not.toThrow()
  })
})
