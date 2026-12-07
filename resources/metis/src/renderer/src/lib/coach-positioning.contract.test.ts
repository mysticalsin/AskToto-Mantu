/**
 * Coach positioning. The coach surfaces meeting context. Ask and "What to say next"
 * stay on the top bar. These assertions fail while a coach surface still uses that framing.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import { readModuleSource } from '../../../test-helpers/module-source'
import { OnboardingCoachScene } from '../components/OnboardingCoachScene'
import { LiveCoachPanel } from '../components/live-coach/LiveCoachPanel'
import { OnboardingCoachShowcase } from '../components/onboarding/OnboardingCoachShowcase'
import {
  ONBOARDING_COACH_CAPTION,
  ONBOARDING_COACH_CUE,
  ONBOARDING_COACH_CUE_LATE,
  ONBOARDING_COACH_HEADING,
  ONBOARDING_COACH_LEAD
} from './onboarding-coach-showcase'

const BANNED = [/what to say/i, /ask the coach/i, /tell you what to say/i]

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

const coachStrings = (): string[] => [
  ...strings(LIVE_COACH_COPY),
  ONBOARDING_COACH_HEADING,
  ONBOARDING_COACH_LEAD,
  ONBOARDING_COACH_CAPTION,
  ONBOARDING_COACH_CUE,
  ONBOARDING_COACH_CUE_LATE
]

const sceneHtml = renderToStaticMarkup(createElement(OnboardingCoachScene, { onContinue: () => undefined }))

function showcaseHtml(reduced: boolean): string {
  const previous = (globalThis as { window?: unknown }).window
  if (reduced) {
    ;(globalThis as { window?: { matchMedia: (query: string) => { matches: boolean } } }).window = {
      matchMedia: (query: string) => ({ matches: query.includes('reduce') })
    }
  }
  try {
    return renderToStaticMarkup(createElement(OnboardingCoachShowcase))
  } finally {
    if (reduced) {
      if (previous === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previous
    }
  }
}

const panelHtml = (status: 'on' | 'paused-user'): string =>
  renderToStaticMarkup(
    createElement(LiveCoachPanel, {
      variant: 'dock',
      state: { ...initialCoachState(), status },
      onDone: () => undefined,
      onNotUseful: () => undefined
    })
  )

describe('coach positioning copy contract', () => {
  it('keeps "what to say" and "ask the coach" off every coach surface, including empty and odd case', () => {
    const seen = coachStrings()
    expect(seen.length).toBeGreaterThan(40)
    expect(seen.some((line) => line.trim() === '')).toBe(false)
    const markup = [sceneHtml, showcaseHtml(false), panelHtml('on')].join('\n')
    for (const line of [...seen, markup]) {
      for (const banned of BANNED) expect(line, line.slice(0, 80)).not.toMatch(banned)
    }
    expect(markup.toUpperCase()).not.toContain('WHAT TO SAY')
    expect(markup.toUpperCase()).not.toContain('ASK THE COACH')
    const surfaces = ['../coach/CoachEdge', '../components/RightEdgeSidecar', '../components/review/ReviewCoachSection']
    for (const rel of surfaces) {
      const text = readModuleSource(__dirname, rel).text
      for (const banned of BANNED) expect(text, rel).not.toMatch(banned)
    }
    expect(readModuleSource(__dirname, '../coach/CoachEdge').text).toContain('aria-label="Show the coach"')
  })

  it('shows the onboarding coach as customer context from earlier meetings, with opt-in sources named honestly', () => {
    expect(sceneHtml).toMatch(/off until you turn it on/)
    expect(sceneHtml).toMatch(/meeting audio after you consent/)
    expect(sceneHtml).toMatch(/who the customer is/i)
    expect(sceneHtml).toMatch(/earlier meetings/i)
    expect(sceneHtml).toMatch(/references and company news appear only when you switch those sources on/i)
    expect(sceneHtml).not.toMatch(/success stor/i)
    expect(sceneHtml).not.toMatch(/[—–]/)
    expect(ONBOARDING_COACH_CUE).toBe('Who they are, and what came up before.')
    expect(showcaseHtml(false)).toContain(ONBOARDING_COACH_CUE)
    expect(ONBOARDING_COACH_CUE_LATE).toMatch(/transcript/i)
    expect(ONBOARDING_COACH_LEAD).toMatch(/lives on the right/i)
    expect(ONBOARDING_COACH_LEAD).toMatch(/customer context/i)
    expect(ONBOARDING_COACH_LEAD).toMatch(/not a setting/i)
  })

  it('keeps the top-bar chip, and still shows the context cue when motion is reduced', () => {
    const quick = readModuleSource(__dirname, '../components/QuickActions').text
    expect(quick).toContain("label: 'What to say next'")
    const reduced = showcaseHtml(true)
    expect(reduced).toContain('data-appearance-phase="settled"')
    expect(reduced).toContain('Who they are, and what came up before.')
    expect(reduced).not.toMatch(/what to say/i)
    const showcaseSrc = readModuleSource(__dirname, './onboarding-coach-showcase').text
    const copySrc = readModuleSource(__dirname, '../../../shared/live-coach/copy').text
    expect(showcaseSrc).not.toMatch(/process\.platform|win32|darwin/)
    expect(copySrc).not.toMatch(/process\.platform/)
    expect(ONBOARDING_COACH_CUE).not.toMatch(/macOS|Windows|darwin|win32/i)
  })

  it('describes the live panel and settings as context the coach can actually show', () => {
    expect(LIVE_COACH_COPY.idle).toBe('Listening. Context shows here when there is something worth knowing.')
    expect(LIVE_COACH_COPY.waiting).toBe('Nothing to add right now.')
    expect(LIVE_COACH_COPY.edgeWaiting).toBe('Waiting for a call. It fills in once you start listening.')
    expect(LIVE_COACH_COPY.consent.settingsText).toBe(
      'Turn on the live coach? It can show private context from your notes: ' +
        'who the customer is and what came up before. It listens only after you accept.'
    )
    expect(LIVE_COACH_COPY.sources.settingsHelp).toBe(
      'Let the coach read a connection and surface a relevant reference. Everything is off until you switch it on. ' +
        'Nothing is written or sent without your confirm.'
    )
    expect(panelHtml('on')).toContain(LIVE_COACH_COPY.idle)
    expect(panelHtml('paused-user')).not.toContain(LIVE_COACH_COPY.idle)
    for (const line of [
      LIVE_COACH_COPY.idle,
      LIVE_COACH_COPY.waiting,
      LIVE_COACH_COPY.edgeWaiting,
      LIVE_COACH_COPY.consent.settingsText,
      LIVE_COACH_COPY.sources.settingsHelp
    ]) {
      expect(line).not.toMatch(/[\r\n\u2014\u2013]/)
      expect(line).not.toMatch(/macOS|Windows|darwin|win32/i)
      expect(line.length).toBeGreaterThan(0)
      expect(line.length).toBeLessThanOrEqual(240)
    }
  })
})
