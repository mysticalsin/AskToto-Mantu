/**
 * Lane L2. A meeting keeps the orb in its listening state, so the state alone cannot say whether an answer is
 * being produced. The mood can.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { OrbMood } from '../lib/bar-pill-orb'

const { seen } = vi.hoisted(() => ({ seen: [] as Array<{ calm?: boolean; state?: string }> }))

vi.mock('./BrandThinkingOrb', () => ({
  BrandThinkingOrb: (props: { calm?: boolean; state?: string }) => {
    seen.push(props)
    return null
  }
}))

import { JarvisOrbButton } from './JarvisOrbButton'

/** What the Circle is told: the calm prop, else its own default. */
function calmFor(orbMood: OrbMood, listening: boolean): boolean {
  seen.length = 0
  renderToStaticMarkup(
    createElement(JarvisOrbButton, { orbMood, listening, title: 't', ariaLabel: 'a', onActivate: () => {} })
  )
  return seen[0].calm ?? seen[0].state === 'listening'
}

const source = (file: string): string => readFileSync(join(__dirname, file), 'utf8')

describe('an answer that streams during a meeting gets the full rate', () => {
  it('Circle: calm only while the meeting waits', () => {
    expect(calmFor('idle', true)).toBe(true)
    expect(calmFor('connecting', true)).toBe(true)
    expect(calmFor('thinking', true)).toBe(false)
    expect(calmFor('factcheck', true)).toBe(false)
    expect(calmFor('idle', false)).toBe(false)
  })

  it('Glass and Sparkle ask the same question of the mood', () => {
    expect(source('./GlassOrb.tsx')).toContain('orbIsProducing(orbMood)')
    expect(source('./ObsidianOrb.tsx')).toContain('orbIsProducing(orbMood)')
    expect(source('../lib/jarvis-orb.ts')).toContain("jarvisLoopFps(producing ? 'thinking' : state)")
  })
})
