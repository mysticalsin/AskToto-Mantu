import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(__dirname, 'CommandListeningPill.tsx'), 'utf8')

describe('Cap2 CommandListeningPill contract', () => {
  it('is top-center translucent pill with mic affordance', () => {
    expect(src).toMatch(/left-1\/2/)
    expect(src).toMatch(/top-3/)
    expect(src).toMatch(/backdrop-blur/)
    expect(src).toMatch(/data-metis-command-pill/)
    expect(src).toMatch(/Microphone|mic|viewBox=\"0 0 24 24\"/i)
  })

  it('plays single/double chime and Escape stop', () => {
    expect(src).toMatch(/playChime/)
    expect(src).toMatch(/double/)
    expect(src).toMatch(/Escape/)
    expect(src).toMatch(/aria-label="Stop command listening"/)
    expect(src).toMatch(/className="no-drag shrink-0/)
  })

  it('shows live transcript after listening copy', () => {
    expect(src).toMatch(/data-metis-command-transcript/)
    expect(src).toMatch(/listening/)
  })

  it('labels the stop control Stop and keeps the Escape handler', () => {
    expect(src).toMatch(/>\s*Stop\s*</)
    expect(src).not.toMatch(/>\s*Esc\s*</)
    expect(src).toMatch(/Escape/)
    expect(src).toMatch(/aria-label="Stop command listening"/)
    // Boundary: the visible text node is exactly Stop, not Esc, Escape, or a longer phrase.
    const stopButton = src.match(/<button[\s\S]*?aria-label="Stop command listening"[\s\S]*?<\/button>/)
    expect(stopButton?.[0].replace(/<[^>]+>/g, '').trim()).toBe('Stop')
    // Boundary: the pill width cap stays, so the longer label cannot exceed the layout.
    expect(src).toMatch(/max-w-\[min\(560px,92vw\)\]/)
    expect(src).toMatch(/className="no-drag shrink-0/)
  })
})
