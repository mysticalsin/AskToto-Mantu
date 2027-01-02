import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** What the settings read told the line: speaker identification on, or not (also when the read failed). */
const speakerId = vi.hoisted(() => ({ on: true }))
/** Node names the system 'darwin' or 'linux', so the test says which computer it is. */
const computer = vi.hoisted(() => ({ windows: true }))
vi.mock('../lib/keys', () => ({
  get isWindows() {
    return computer.windows
  }
}))

// No DOM here, so the effect that reads settings never runs: hand the line its answer.
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>()
  return { ...actual, useState: () => [speakerId.on, () => undefined] }
})

import { VoiceNamesLaterLine } from './VoiceNamesLaterLine'

const host = globalThis as { metisPerf?: { deviceTier: string } }
const render = (deviceTier: string): string => {
  host.metisPerf = { deviceTier }
  return renderToStaticMarkup(<VoiceNamesLaterLine />)
}

describe('the line about voice names on the lowest tier', () => {
  afterEach(() => {
    delete host.metisPerf
    speakerId.on = true
    computer.windows = true
  })

  it('says when names appear and how much speech they cover', () => {
    expect(render('ultra-low-end')).toContain(
      'On this PC, voices are told apart after you press Stop, for the first 20 minutes of what the others say.'
    )
  })

  it('names a Mac a Mac', () => {
    computer.windows = false
    expect(render('ultra-low-end')).toContain('On this Mac, voices are told apart after you press Stop')
  })

  it('is absent on other PCs', () => {
    expect(render('mid-range')).toBe('')
  })

  it('is absent while speaker identification is off or not known', () => {
    speakerId.on = false
    expect(render('ultra-low-end')).toBe('')
  })
})
