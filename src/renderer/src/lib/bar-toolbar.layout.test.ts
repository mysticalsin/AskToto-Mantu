import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { afterAll, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { overlayAllowsMinimize } from '@shared/overlay-chrome'
import { Bar, type BarProps } from '../components/Bar'
import { launchChromium } from '../../../test-helpers/launch-chromium'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  BAR_OVERLAY_WIDTH_PX,
  BAR_TOOLBAR_MARK_PX,
  BAR_TOOLBAR_ORB_PX,
  layoutToolbarRow,
  listeningToolbarFixtureHtml,
  measureToolbarChildren,
  overlappingPairs,
  rectsIntersect,
  type ToolbarRect
} from '../../../test-helpers/bar-toolbar-layout'

const barSrc = readModuleSource(__dirname, '../components/Bar').text.replace(/\r\n/g, '\n')
const css = readAppCss().replace(/\r\n/g, '\n')
const design = readFileSync(join(__dirname, '../../../../DESIGN.md'), 'utf8')
const contract = readFileSync(join(__dirname, '../../../../docs/design/BAR-PILL.md'), 'utf8')

function barProps(overrides: Partial<BarProps> = {}): BarProps {
  return {
    value: '',
    onChange: () => {},
    onSubmit: () => {},
    onStop: () => {},
    busy: false,
    listening: false,
    onToggleListen: () => {},
    paused: false,
    onTogglePause: () => {},
    onCapture: () => {},
    capturing: false,
    captureAccel: 'Alt+Shift+S',
    onSettings: () => {},
    onHistory: () => {},
    onMinimize: () => {},
    stealth: true,
    onToggleStealth: () => {},
    startedAt: Date.now() - 47_000,
    panelOpen: false,
    onTogglePanel: () => {},
    canTogglePanel: true,
    focusSignal: 0,
    mode: 'general',
    onSetMode: () => {},
    onTranscript: () => {},
    canMinimize: overlayAllowsMinimize('bar'),
    ...overrides
  }
}

function named(rects: ToolbarRect[]): Record<string, ToolbarRect> {
  return Object.fromEntries(rects.map((r) => [r.name, r]))
}

describe('Bar toolbar reserved boxes (production overlay width)', () => {
  it('forbids the colliding 3-col grid, dummy spacer, and listening New meeting', () => {
    expect(barSrc).not.toMatch(/grid-cols-\[minmax\(30px,1fr\)_auto_minmax\(30px,1fr\)\]/)
    expect(barSrc).not.toMatch(/w-\[100px\]/)
    expect(barSrc).toMatch(/data-bar-toolbar/)
    expect(barSrc).toMatch(/data-bar-listen-timer/)
    expect(barSrc).toMatch(/data-bar-transcript/)
    expect(barSrc).toMatch(/aw-toolbar__transcript-copy/)
    expect(barSrc).not.toMatch(/<Plus/)
    expect(barSrc).not.toMatch(/onClick=\{props\.onNewMeeting\}/)
    expect(css).toMatch(/\.aw-toolbar \{[\s\S]*?display:\s*flex/)
    expect(css).toMatch(/\.aw-toolbar__timer \{[\s\S]*?flex:\s*0 0 auto/)
    expect(css).toMatch(/\.aw-bar-mark \{[\s\S]*?flex:\s*0 0 30px/)
    expect(css).toMatch(/@container aw-toolbar \(max-width: 720px\)/)
    expect(design).toMatch(/Hide "\+ New meeting"/)
    expect(contract).toMatch(/overlap is a ship blocker/)
  })

  it('listening markup has timer, Transcript, orb — and no New meeting', () => {
    const listen = renderToStaticMarkup(createElement(Bar, barProps({ listening: true, canMinimize: true })))
    const idle = renderToStaticMarkup(createElement(Bar, barProps({ listening: false, canMinimize: true })))

    expect(listen).toContain('data-bar-toolbar')
    expect(listen).toContain('data-bar-listening="true"')
    expect(listen).toContain('data-bar-listen-timer')
    expect(listen).toContain('data-bar-transcript')
    expect(listen).toContain('Transcript')
    expect(listen).toContain('data-bar-pill-orb')
    expect(listen).toContain('Pause meeting')
    expect(listen).not.toContain('Pause recording')
    expect(listen).not.toContain('New meeting')
    expect(listen).not.toContain('w-[100px]')
    expect(listen).not.toContain('data-bar-history')

    expect(idle).toContain('data-bar-listening="false"')
    expect(idle).toContain('data-bar-history')
    expect(idle).toContain('History')
    expect(idle).not.toContain('data-bar-listen-timer')
    expect(idle).not.toContain('New meeting')
    expect(idle).toContain('data-bar-mark')
    expect(idle).toContain('data-bar-pill-orb')
  })

  it('toolbar children getBoundingClientRect must not intersect while listening', () => {
    const { children, rects, transcriptCopy } = layoutToolbarRow({
      listening: true,
      overlayWidth: BAR_OVERLAY_WIDTH_PX
    })
    expect(BAR_OVERLAY_WIDTH_PX).toBe(880)
    expect(transcriptCopy).toBe(true)
    expect(children.map((c) => c.name)).toEqual(['mark', 'tools', 'timer', 'transcript', 'orb'])
    expect(children.map((c) => c.name)).not.toContain('new-meeting')

    const measured = children.map((child) => child.getBoundingClientRect())
    expect(overlappingPairs(measured)).toEqual([])

    const byName = named(rects)
    expect(byName.mark.width).toBe(BAR_TOOLBAR_MARK_PX)
    expect(byName.mark.height).toBe(BAR_TOOLBAR_MARK_PX)
    expect(rectsIntersect(byName.timer, byName.transcript)).toBe(false)
    expect(rectsIntersect(byName.timer, byName.orb)).toBe(false)
    expect(byName.orb.width).toBe(BAR_TOOLBAR_ORB_PX)
    expect(byName.timer.right).toBeLessThanOrEqual(byName.transcript.left)
    expect(byName.transcript.right).toBeLessThanOrEqual(byName.orb.left)
  })

  it('idle History + orb do not clip the locked M and have no timer', () => {
    const { children, rects } = layoutToolbarRow({ listening: false, overlayWidth: BAR_OVERLAY_WIDTH_PX })
    expect(children.map((c) => c.name)).toEqual(['mark', 'tools', 'history', 'orb'])
    expect(overlappingPairs(children.map((c) => c.getBoundingClientRect()))).toEqual([])
    const byName = named(rects)
    expect(byName.mark.width).toBe(30)
    expect(byName.mark.height).toBe(30)
    expect(byName.history).toBeTruthy()
    expect(byName.timer).toBeUndefined()
  })

  it('drops Transcript copy before any slot may overlap, and refuses a row that still cannot fit', () => {
    const tight = layoutToolbarRow({ listening: true, overlayWidth: 346 })
    expect(tight.transcriptCopy).toBe(false)
    expect(overlappingPairs(tight.rects)).toEqual([])

    const exact = layoutToolbarRow({ listening: true, overlayWidth: 271 })
    expect(exact.transcriptCopy).toBe(false)
    expect(exact.rects.find((rect) => rect.name === 'tools')?.width).toBe(0)
    expect(overlappingPairs(exact.rects)).toEqual([])

    expect(() => layoutToolbarRow({ listening: true, overlayWidth: 200 })).toThrow(/Overlap is a ship blocker/)
    expect(() => layoutToolbarRow({ listening: false, overlayWidth: 0 })).toThrow(/Overlap is a ship blocker/)
    expect(() => layoutToolbarRow({ listening: true, overlayWidth: Number.NaN })).toThrow(/finite non-negative/)
    expect(() => layoutToolbarRow({ listening: true, overlayWidth: Number.POSITIVE_INFINITY })).toThrow(
      /finite non-negative/
    )
    expect(() => layoutToolbarRow({ listening: false, overlayWidth: -1 })).toThrow(/finite non-negative/)
  })

  it('counts a shared edge as reserved gap, not an intersection', () => {
    const left = { left: 0, right: 30, top: 0, bottom: 30 }
    const beside = { left: 30, right: 60, top: 0, bottom: 30 }
    const over = { left: 29, right: 40, top: 0, bottom: 30 }
    const below = { left: 0, right: 30, top: 30, bottom: 50 }
    expect(rectsIntersect(left, beside)).toBe(false)
    expect(rectsIntersect(left, below)).toBe(false)
    expect(rectsIntersect(left, over)).toBe(true)
    expect(overlappingPairs([])).toEqual([])
  })

  it('fixture markup keeps the locked slots and never paints New meeting', () => {
    const html = listeningToolbarFixtureHtml(BAR_OVERLAY_WIDTH_PX)
    expect(html).toContain('width: 880px')
    expect(html).toContain('aria-label="Settings"')
    expect(html).toContain('aria-label="Pause meeting"')
    expect(html).not.toContain('Pause recording')
    expect(html).toContain('data-bar-listen-timer')
    expect(html).not.toContain('New meeting')
    expect(html).not.toContain('data-bar-history')
  })
})

describe('Bar toolbar in a narrow window', () => {
  it('wraps the right controls onto a second row instead of painting them over the icons', () => {
    expect(css).toMatch(/\.aw-toolbar \{[^}]*flex-wrap:\s*wrap/)
    expect(css).toMatch(/\.aw-toolbar__actions \{[^}]*margin-left:\s*auto/)
  })
})

describe('listening toolbar fixture at production overlay width', () => {
  let browser: import('playwright').Browser | null = null

  afterAll(async () => {
    const { closeChromium } = await import('../../../test-helpers/launch-chromium')
    await closeChromium(browser ?? undefined)
  })

  it('getBoundingClientRect of fixture children do not intersect', async () => {
    browser = await launchChromium()
    const page = await browser.newPage({ viewport: { width: BAR_OVERLAY_WIDTH_PX, height: 200 } })
    await page.setContent(listeningToolbarFixtureHtml(BAR_OVERLAY_WIDTH_PX), { waitUntil: 'domcontentloaded' })

    const measured = await page.evaluate((selectorList: string) => {
      const root = document.querySelector('[data-bar-toolbar]')
      if (!root) throw new Error('missing toolbar fixture')
      if (root.querySelector('[data-bar-new-meeting]') || (root.textContent || '').includes('New meeting')) {
        throw new Error('New meeting must not be in the listening toolbar row')
      }
      return Array.from(root.querySelectorAll(selectorList)).map((node) => {
        const r = node.getBoundingClientRect()
        const name =
          (node.hasAttribute('data-bar-mark') && 'mark') ||
          (node.hasAttribute('data-bar-tools') && 'tools') ||
          (node.hasAttribute('data-bar-listen-timer') && 'timer') ||
          (node.hasAttribute('data-bar-transcript') && 'transcript') ||
          (node.hasAttribute('data-bar-pill-orb') && 'orb') ||
          'unknown'
        return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      })
    }, [
      '[data-bar-mark]',
      '[data-bar-tools]',
      '[data-bar-listen-timer]',
      '[data-bar-transcript]',
      '[data-bar-pill-orb]'
    ].join(','))

    expect(measured.map((m) => m.name)).toEqual(['mark', 'tools', 'timer', 'transcript', 'orb'])
    expect(measured.every((m) => m.width > 0 && m.height > 0)).toBe(true)

    const hits: Array<[string, string]> = []
    for (let i = 0; i < measured.length; i++) {
      for (let j = i + 1; j < measured.length; j++) {
        if (rectsIntersect(measured[i], measured[j])) hits.push([measured[i].name, measured[j].name])
      }
    }
    expect(hits).toEqual([])

    const timer = measured.find((m) => m.name === 'timer')
    const transcript = measured.find((m) => m.name === 'transcript')
    const orb = measured.find((m) => m.name === 'orb')
    expect(timer && transcript && orb).toBeTruthy()
    if (timer && transcript && orb) {
      expect(rectsIntersect(timer, transcript)).toBe(false)
      expect(rectsIntersect(timer, orb)).toBe(false)
    }

    // Keep measureToolbarChildren wired so a live document uses the same helper.
    expect(typeof measureToolbarChildren).toBe('function')
  }, 30_000)
})
