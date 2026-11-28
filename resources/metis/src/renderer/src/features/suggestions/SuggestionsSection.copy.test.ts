import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { SuggestionsSection, suggestionsDesc } from './SuggestionsSection'

describe('suggestions description', () => {
  it('waits for Microsoft sign-in before promising a calendar read', () => {
    expect(suggestionsDesc(false)).toBe(
      'Off by default. It can use what you have asked Métis to remember. Calendar suggestions wait until Microsoft sign-in can read your calendar.'
    )
    expect(suggestionsDesc(false)).not.toMatch(/reads your calendar/)
    expect(suggestionsDesc(false, null)).toContain('Checking whether anything is remembered.')
    expect(suggestionsDesc(false, null)).not.toContain('asked Métis to remember')
    expect(suggestionsDesc(false, 0)).toContain('Nothing is remembered yet.')
    expect(suggestionsDesc(false, 0)).not.toContain('asked Métis to remember')
    expect(suggestionsDesc(false, 2)).toContain('asked Métis to remember')
    const src = readFileSync(new URL('./SuggestionsSection.tsx', import.meta.url), 'utf8')
    expect(src).toContain('id="suggestions-calendar-wait"')
    expect(src).toMatch(/calendarWaits \? undefined : desc/)
  })

  it('offers Check now only while suggestions are on', () => {
    const src = readFileSync(new URL('./SuggestionsSection.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/\{enabled \? \([\s\S]*Check now/)
  })

  it('renders the switch before the list poll reads the saved choice', () => {
    const html = renderToStaticMarkup(
      createElement(SuggestionsSection, {
        settings: { suggestionsEnabled: false, managedKeys: [] } as unknown as PublicSettings,
        patch: () => undefined
      })
    )
    expect(html).toContain('Suggestions')
    expect(html).toContain('aria-checked="false"')
  })

  it('keeps the ordinary sentence when sign-in is ready or still unknown', () => {
    const ordinary = 'Off by default. When on, Métis reads your calendar and memory to suggest what to prepare.'
    expect(suggestionsDesc(true)).toBe(ordinary)
    expect(suggestionsDesc(null)).toBe(ordinary)
  })
})
