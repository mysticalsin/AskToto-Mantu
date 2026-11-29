import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { OnboardingDemoScene } from './OnboardingDemoScene'

const demoSource = readModuleSource(dirname(fileURLToPath(import.meta.url)), './OnboardingDemoScene').text

/**
 * The demo's Pause/Resume/Replay/Previous orchestration now resolves through
 * lib/onboarding-demo-controls.ts's pure, unit-tested orchestrator (see
 * onboarding-demo-controls.test.ts). This file pins the one thing only a real render can
 * show: the actual initial markup a viewer sees before any effect has run — renderToStaticMarkup
 * never flushes effects, so this is genuinely the first paint's controls, not a simulation of it.
 */
function stubReducedMotion(matches: boolean): () => void {
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: { matchMedia: (query: string) => { matches: boolean } } }).window = {
    matchMedia: () => ({ matches })
  }
  return () => {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
}

const SHARED = ['Previous', 'Replay the step', 'Next']

function renderPart(part: number): string {
  return renderToStaticMarkup(
    <OnboardingDemoScene mode="general" onSetMode={() => {}} onContinue={() => {}} part={part} />
  )
}

function buttonLabels(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((match) =>
    match[1]
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function playbackControls(html: string): string {
  const start = html.indexOf('data-onboard-footer="scenario"')
  expect(start).toBeGreaterThan(-1)
  return html.slice(start)
}

describe('OnboardingDemoScene — the same three bottom options on every part', () => {
  const restoreWindow: Array<() => void> = []
  afterEach(() => {
    while (restoreWindow.length) restoreWindow.pop()?.()
  })

  it('enables Previous on the first part when that part can go back a step', () => {
    const html = renderToStaticMarkup(
      <OnboardingDemoScene mode="general" onSetMode={() => {}} onContinue={() => {}} onBack={() => {}} />
    )
    expect(html).toContain('Step 1 of 4')
    const controls = playbackControls(html)
    const previous = controls.match(/<button\b[^>]*>\s*Previous\s*<\/button>/)?.[0] ?? ''
    expect(previous).not.toBe('')
    expect(previous).not.toContain('disabled')
    expect(demoSource).not.toMatch(/disabled=\{beat === 0\}/)
  })

  it.each([0, 1, 2, 3])('part %s shows Previous, Replay the step, and Next', (part) => {
    const html = renderPart(part)
    const controls = playbackControls(html)
    expect(html).toContain(`Step ${part + 1} of 4`)
    expect(buttonLabels(controls)).toEqual(SHARED)
    expect(controls).not.toMatch(/Pause demo|Resume demo|Set me up|CoachingSection/)
    if (part === 0) expect(controls).toMatch(/<button[^>]*disabled=""[^>]*>\s*Previous\s*<\/button>/)
    else expect(controls).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*Previous\s*<\/button>/)
  })

  it('reduced motion keeps those same three controls', () => {
    restoreWindow.push(stubReducedMotion(true))
    const controls = playbackControls(renderPart(2))
    expect(buttonLabels(controls)).toEqual(SHARED)
    expect(controls).not.toMatch(/Pause demo|Resume demo/)
  })

  it('the illustrative Bar preview is inert', () => {
    const html = renderPart(0)
    const open = html.match(/<div id="[^"]+"[^>]*>/g)?.find((tag) => /inert=""/.test(tag))
    expect(open, 'the preview wrapper carries inert').toBeDefined()
    // The wrapper is the one the playback buttons control, and it holds the real Bar.
    const id = open?.match(/id="([^"]+)"/)?.[1] ?? ''
    expect(html).toContain(`aria-controls="${id}"`)
    const preview = html.slice(html.indexOf(open as string))
    expect(preview.indexOf('Settings')).toBeGreaterThan(-1)
    // Playback and Continue stay live, outside the inert subtree.
    const controls = playbackControls(html)
    expect(controls).not.toContain('inert')
  })
})
