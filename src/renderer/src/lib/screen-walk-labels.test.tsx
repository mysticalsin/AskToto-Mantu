import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Answer } from '../components/Answer'
import { Copilot } from '../components/Copilot'
import { degradedBanner, emptyHistoryCopy } from '../components/history/list-status'
import { stripChips } from '../components/ReviewEntityStrip'

const styles = (file: string): string => readFileSync(join(__dirname, '../styles', file), 'utf8')

describe('screen walk: small labels and layout', () => {
  it('names the toolbar button for a screen reader', () => {
    const html = renderToStaticMarkup(
      createElement(Copilot, {
        lines: [],
        suggestion: null,
        mode: 'general',
        listening: false,
        loading: false,
        loadingPct: null,
        error: null,
        showTranscript: false,
        onEnd: () => undefined
      })
    )
    expect(html).toContain('<span class="sr-only">Start listening button</span>')
  })

  it('keeps "Turn over" below the member card', () => {
    expect(styles('identity-pass.css')).not.toMatch(/\.metis-pass-flip \{[^}]*margin-top: -/)
  })

  it('History uses the Stop button name and does not blame OneDrive for a local folder', () => {
    expect(emptyHistoryCopy('')).toBe('No meetings saved yet. Finish one with Stop meeting.')
    for (const phase of ['slow', 'failed'] as const) {
      expect(degradedBanner(phase, [])?.message).not.toContain('OneDrive')
    }
  })

  it('does not list the meeting title as something found in the meeting', () => {
    const extraction = {
      account: null,
      people: [],
      title24: 'Northwind plan review',
      deal: { name: 'The team will meet on Monday...' }
    } as unknown as Parameters<typeof stripChips>[0]
    expect(stripChips(extraction, 'The team will meet on Monday...')).toEqual([])
    expect(stripChips(extraction, 'Another title')).toHaveLength(1)
  })

  it('says it is answering, not thinking, once text is on screen', () => {
    const html = renderToStaticMarkup(
      createElement(Answer, { text: 'Step one.', streaming: true, error: null, provider: 'dust' })
    )
    expect(html).toContain('Answering')
    expect(html).not.toContain('Thinking')
  })
})
