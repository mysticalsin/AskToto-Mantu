import { describe, expect, it } from 'vitest'
import {
  SpeechRouteSchema,
  SpeechRouteSwitchedSchema,
  parseSpeechRoute,
  serializeSpeechRoute,
  speechRouteAfterSwitch,
  speechRouteContinuedAt,
  speechRouteDivider
} from './speech-route'

describe('speechRouteAfterSwitch', () => {
  it('records cloud then on-device from the switch instant', () => {
    expect(speechRouteAfterSwitch(754_000)).toEqual([
      { engine: 'cloud', fromMs: 0 },
      { engine: 'parakeet', fromMs: 754_000, reason: 'cloud-unavailable' }
    ])
  })

  it('records a switch before any cloud speech as on-device from the start', () => {
    expect(speechRouteAfterSwitch(0)).toEqual([{ engine: 'parakeet', fromMs: 0, reason: 'cloud-unavailable' }])
    expect(speechRouteAfterSwitch(-5)).toEqual(speechRouteAfterSwitch(0))
    expect(speechRouteAfterSwitch(Number.NaN)).toEqual(speechRouteAfterSwitch(0))
  })

  it('always yields a route the schema accepts', () => {
    for (const at of [0, 1, 999, 754_000, 10 ** 12])
      expect(SpeechRouteSchema.safeParse(speechRouteAfterSwitch(at)).success).toBe(true)
  })
})

describe('SpeechRouteSchema', () => {
  it('rejects a switch back, a second switch, an unknown engine, a bad reason and extra keys', () => {
    const cloud = { engine: 'cloud', fromMs: 0 }
    const parakeet = { engine: 'parakeet', fromMs: 5, reason: 'cloud-unavailable' }
    expect(SpeechRouteSchema.safeParse([]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([cloud, parakeet, { engine: 'cloud', fromMs: 9 }]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([parakeet, cloud]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([{ ...cloud, fromMs: 3 }]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([cloud, { ...parakeet, fromMs: 0 }]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([cloud, { ...parakeet, engine: 'whisper' }]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([cloud, { ...parakeet, reason: 'other' }]).success).toBe(false)
    expect(SpeechRouteSchema.safeParse([cloud, { ...parakeet, text: 'x' }]).success).toBe(false)
  })
})

describe('frontmatter round trip', () => {
  it('serializes to one line and parses back to the same route', () => {
    for (const route of [speechRouteAfterSwitch(754_000), speechRouteAfterSwitch(0)]) {
      const line = serializeSpeechRoute(route)
      expect(line).not.toMatch(/[\n"[\]]/)
      expect(parseSpeechRoute(line)).toEqual(route)
    }
    expect(serializeSpeechRoute(speechRouteAfterSwitch(754_000))).toBe('cloud:0,parakeet:754000:cloud-unavailable')
  })

  it('reads missing, empty and malformed values as no route', () => {
    for (const raw of [
      undefined,
      null,
      '',
      'cloud',
      'cloud:x',
      'parakeet:5',
      'cloud:0,parakeet:0:cloud-unavailable',
      'a'.repeat(200),
      42
    ])
      expect(parseSpeechRoute(raw)).toBeUndefined()
  })
})

describe('speechRouteDivider', () => {
  const route = speechRouteAfterSwitch(60_000)

  it('sits before the first line at or after the switch', () => {
    expect(speechRouteDivider(route, 1_000, [1_100, 30_000, 61_000, 90_000])).toEqual({ index: 2, at: 61_000 })
  })

  it('sits at the end when nothing was said after the switch', () => {
    expect(speechRouteDivider(route, 1_000, [1_100, 30_000])).toEqual({ index: 2, at: 61_000 })
  })

  it('is absent for a meeting that never switched, an on-device meeting from the start, or an unknown start', () => {
    expect(speechRouteDivider(undefined, 1_000, [1])).toBeNull()
    expect(speechRouteDivider(speechRouteAfterSwitch(0), 1_000, [1])).toBeNull()
    expect(speechRouteDivider(route, undefined, [1])).toBeNull()
    expect(speechRouteContinuedAt(route, 1_000)).toBe(61_000)
  })
})

describe('SpeechRouteSwitchedSchema', () => {
  it('accepts only the closed, content-free vocabulary', () => {
    const ok = { startedAt: 1_700_000_000_000, phase: 'mid', code: 'TRANSPORT', fromMs: 12 }
    expect(SpeechRouteSwitchedSchema.safeParse(ok).success).toBe(true)
    expect(SpeechRouteSwitchedSchema.safeParse({ phase: 'start', code: 'NOT_READY', fromMs: 0 }).success).toBe(true)
    expect(SpeechRouteSwitchedSchema.safeParse({ ...ok, code: 'CONSENT' }).success).toBe(false)
    expect(SpeechRouteSwitchedSchema.safeParse({ ...ok, phase: 'later' }).success).toBe(false)
    expect(SpeechRouteSwitchedSchema.safeParse({ ...ok, text: 'hello' }).success).toBe(false)
    expect(SpeechRouteSwitchedSchema.safeParse({ ...ok, fromMs: -1 }).success).toBe(false)
  })
})
