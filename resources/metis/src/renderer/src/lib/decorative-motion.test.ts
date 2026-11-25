import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import {
  DECOR_PAUSED_CLASS,
  DECORATIVE_IDLE_MS,
  decorativeLoopRuns,
  decorativeMotionPaused,
  installDecorativeMotionGate,
  isDecorativeMotionPaused
} from './decorative-motion'

describe('decorative motion gate', () => {
  it('pauses when hidden, unfocused, or idle, and not while a focused window is still fresh', () => {
    expect(decorativeMotionPaused({ hidden: true, idleForMs: 0 })).toBe(true)
    expect(decorativeMotionPaused({ hidden: false, focused: false, idleForMs: 0 })).toBe(true)
    expect(decorativeMotionPaused({ hidden: false, focused: true, idleForMs: DECORATIVE_IDLE_MS - 1 })).toBe(false)
    expect(decorativeMotionPaused({ hidden: false, focused: true, idleForMs: DECORATIVE_IDLE_MS })).toBe(true)
    expect(DECORATIVE_IDLE_MS).toBeLessThanOrEqual(500)
  })

  it('stops a decorative loop while paused and keeps a loop that is animating for a reason', () => {
    expect(decorativeLoopRuns({ paused: true, decorative: true })).toBe(false)
    expect(decorativeLoopRuns({ paused: false, decorative: true })).toBe(true)
    expect(decorativeLoopRuns({ paused: true, decorative: false })).toBe(true)
  })

  it('install stops scheduling after idle and on hide, and input starts it again', () => {
    let now = 0
    let hidden = false
    const classes = new Set<string>()
    const timers = new Map<number, () => void>()
    let nextTimer = 1
    const listeners = new Map<string, Array<() => void>>()
    const on = (type: string, listener: () => void): void => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    }
    const off = (type: string, listener: () => void): void => {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((item) => item !== listener)
      )
    }
    const fire = (type: string): void => {
      for (const listener of listeners.get(type) ?? []) listener()
    }
    const dispose = installDecorativeMotionGate({
      document: {
        get visibilityState() {
          return hidden ? 'hidden' : 'visible'
        },
        documentElement: {
          classList: {
            toggle: (name, force) => {
              if (force) classes.add(name)
              else classes.delete(name)
            }
          }
        },
        addEventListener: on,
        removeEventListener: off
      },
      window: { addEventListener: on, removeEventListener: off },
      now: () => now,
      setTimer: (callback) => {
        const id = nextTimer++
        timers.set(id, callback)
        return id
      },
      clearTimer: (handle) => {
        timers.delete(handle as number)
      }
    })
    expect(isDecorativeMotionPaused()).toBe(false)
    expect(classes.has(DECOR_PAUSED_CLASS)).toBe(false)

    now = DECORATIVE_IDLE_MS
    for (const callback of [...timers.values()]) callback()
    expect(isDecorativeMotionPaused()).toBe(true)
    expect(classes.has(DECOR_PAUSED_CLASS)).toBe(true)

    fire('pointerdown')
    expect(isDecorativeMotionPaused()).toBe(false)
    expect(classes.has(DECOR_PAUSED_CLASS)).toBe(false)

    fire('blur')
    expect(isDecorativeMotionPaused()).toBe(true)
    fire('pointermove')
    expect(isDecorativeMotionPaused()).toBe(true)
    fire('focus')
    expect(isDecorativeMotionPaused()).toBe(false)

    hidden = true
    fire('visibilitychange')
    expect(isDecorativeMotionPaused()).toBe(true)

    dispose()
    expect(isDecorativeMotionPaused()).toBe(false)
    expect(classes.has(DECOR_PAUSED_CLASS)).toBe(false)
    expect(timers.size).toBe(0)
  })
})

describe('decorative loops are gated in the idle chrome', () => {
  const brand = readFileSync(join(__dirname, '../components/BrandThinkingOrb.tsx'), 'utf8')
  const jarvis = readFileSync(join(__dirname, './jarvis-orb.ts'), 'utf8')
  const css = readAppCss()

  it('orbs are not decorative chrome: neither the Circle nor the Jarvis loop reads the gate (round-7 freeze)', () => {
    expect(brand).not.toMatch(/decorativeLoopRuns/)
    expect(brand).not.toMatch(/subscribeDecorativeMotion/)
    expect(jarvis).not.toMatch(/decorativeLoopRuns/)
    expect(jarvis).not.toMatch(/subscribeDecorativeMotion/)
  })

  it('the stealth breathe does not ask for frames while the gate class is set', () => {
    expect(css).toMatch(
      new RegExp(`html\\.${DECOR_PAUSED_CLASS} \\.aw-hidden-rainbow::before[\\s\\S]*animation-play-state:\\s*paused`)
    )
  })
})
