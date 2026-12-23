import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** What the settings read told the line: speaker identification on, or not (also when the read failed). */
const speakerId = vi.hoisted(() => ({ on: true }))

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
  })

  it('says when names appear and how much speech they cover', () => {
    expect(render('ultra-low-end')).toContain(
      'On this PC, voices are told apart after you press Stop, for the first 20 minutes of what the others say.'
    )
  })

  it('is absent on other PCs', () => {
    expect(render('mid-range')).toBe('')
  })

  it('is absent while speaker identification is off or not known', () => {
    speakerId.on = false
    expect(render('ultra-low-end')).toBe('')
  })
})
