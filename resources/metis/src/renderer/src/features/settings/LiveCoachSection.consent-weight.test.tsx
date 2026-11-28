import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CoachConsentGate, GATE_BUTTON } from '../../components/live-coach/CoachConsentGate'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

const PINNED = LIVE_COACH_COPY.settings.description
const CHIP = LIVE_COACH_COPY.settings.descriptionOn
const NO_MOTION = /animate-|transition|motion-safe|motion-reduce/

type SetupOver = {
  liveCoach?: boolean
  asking?: boolean
  orgCoachingOff?: boolean
  managedKeys?: string[]
  omitLiveCoach?: boolean
}

function inCallClass(): string {
  const buttons = elementsOf(CoachConsentGate({ onAccept: vi.fn(), onRefuse: vi.fn() })).filter(
    (entry) => entry.type === 'button'
  )
  expect(buttons).toHaveLength(2)
  const shared = String(buttons[0]?.props.className)
  expect(buttons[1]?.props.className).toBe(shared)
  expect(shared).toContain('cl-focus')
  expect(shared).toContain('min-w-24')
  expect(shared).toContain('px-4')
  expect(shared).toContain('py-1.5')
  expect(shared).toContain('text-[13px]')
  expect(shared).toContain('font-medium')
  expect(shared).not.toMatch(/primary|accent/)
  expect(shared).not.toMatch(/\btext-white\b/)
  expect(shared).not.toMatch(/\bborder\b/)
  expect(shared).not.toMatch(NO_MOTION)
  return shared
}

function setup(over: SetupOver = {}) {
  const patch = vi.fn()
  const onAsk = vi.fn()
  const onAnswer = vi.fn()
  const settings = {
    liveCoachIntensity: 'standard',
    managedKeys: over.managedKeys ?? [],
    ...(over.omitLiveCoach ? {} : { liveCoach: over.liveCoach ?? false })
  } as unknown as PublicSettings
  const tree = LiveCoachSection({
    settings,
    patch,
    orgCoachingOff: over.orgCoachingOff ?? false,
    asking: over.asking ?? false,
    onAsk,
    onAnswer
  }) as unknown as El
  const buttons = elementsOf(tree).filter((entry) => entry.type === 'button')
  const toggle = elementsOf(tree).find((entry) => entry.type === ToggleRow)
  return { patch, onAsk, onAnswer, tree, buttons, toggle, settings }
}

function consentClassNames(html: string): string[] {
  const start = html.indexOf('data-coach-consent')
  expect(start).toBeGreaterThanOrEqual(0)
  return [...html.slice(start).matchAll(/<button\b[^>]*\bclass="([^"]*)"/g)].map((match) => match[1] ?? '')
}

function markup(over: SetupOver = {}): string {
  const { settings, patch, onAsk, onAnswer } = setup(over)
  return renderToStaticMarkup(
    createElement(LiveCoachSection, {
      settings,
      patch,
      orgCoachingOff: over.orgCoachingOff ?? false,
      asking: over.asking ?? false,
      onAsk,
      onAnswer
    })
  )
}

function consentNotice(html: string): { className: string; text: string } {
  const match = html.match(/<div class="([^"]*)" data-section-notice="consent">([^<]*)</)
  expect(match).not.toBeNull()
  return { className: match?.[1] ?? '', text: match?.[2] ?? '' }
}

function statusChip(html: string): { className: string; text: string } | null {
  const match = html.match(/<span class="(rounded-full[^"]*)">([^<]*)<\/span>/)
  if (!match) return null
  return { className: match[1] ?? '', text: match[2] ?? '' }
}

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('Live coach consent weight', () => {
  it('gives Accept and Refuse the same in-call class, and neither is primary', () => {
    const { buttons, toggle, onAnswer, patch } = setup({ asking: true })
    const shared = inCallClass()
    expect(toggle?.props.on).toBe(false)
    expect(buttons.map((button) => textOf(button))).toEqual([
      LIVE_COACH_COPY.consent.accept,
      LIVE_COACH_COPY.consent.refuse
    ])
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.props.className).toBe(shared)
    expect(buttons[1]?.props.className).toBe(shared)
    expect(shared).toBe(GATE_BUTTON)
    expect(buttons[0]?.props.disabled).toBeFalsy()
    expect(buttons[1]?.props.disabled).toBeFalsy()
    expect(buttons[0]?.props.type).toBe('button')
    expect(buttons[1]?.props.type).toBe('button')
    buttons[0]?.props.onClick()
    expect(onAnswer).toHaveBeenCalledWith(true)
    expect(patch).not.toHaveBeenCalled()
    expect(toggle?.props.on).toBe(false)
  })

  it('prints that one class on both buttons in the rendered Settings gate', () => {
    const html = markup({ asking: true })
    expect(consentClassNames(html)).toEqual([inCallClass(), inCallClass()])
    expect(html).toContain('role="group"')
    expect(html).toContain(`aria-label="${LIVE_COACH_COPY.settings.title}"`)
    expect(html).toContain(LIVE_COACH_COPY.consent.settingsText)
  })

  it('keeps the one class when the coach flag is missing', () => {
    const { buttons } = setup({ asking: true, omitLiveCoach: true })
    const shared = inCallClass()
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.props.className).toBe(shared)
    expect(buttons[1]?.props.className).toBe(shared)
  })

  it('keeps the pinned description behind the consent flag, and the on state is a chip', () => {
    const off = setup({ liveCoach: false })
    const on = setup({ liveCoach: true })
    const missing = setup({ asking: true, omitLiveCoach: true })
    const askingOn = setup({ liveCoach: true, asking: true })
    const orgOff = setup({ liveCoach: true, orgCoachingOff: true })
    for (const view of [off, on, missing, askingOn, orgOff]) {
      expect(view.tree.props.notice).toBe('consent')
      expect(view.tree.props.desc).toBe(PINNED)
      expect(view.tree.props.desc).not.toBe(CHIP)
      expect(String(view.tree.props.desc)).not.toMatch(/[\r\n]/)
      expect(String(view.tree.props.desc)).toContain('Short private cues while you record a call, one at a time.')
    }
    expect(on.tree.props.chip).toBe(CHIP)
    expect(askingOn.tree.props.chip).toBe(CHIP)
    expect(orgOff.tree.props.chip).toBe(CHIP)
    expect(off.tree.props.chip).toBeUndefined()
    expect(missing.tree.props.chip).toBeUndefined()
    expect(askingOn.buttons).toHaveLength(0)
    expect(orgOff.buttons).toHaveLength(0)
    expect(missing.buttons).toHaveLength(2)
  })

  it('prints the pinned notice and an On chip, with no motion on either', () => {
    const onHtml = markup({ liveCoach: true })
    const offHtml = markup({ liveCoach: false })
    const askingHtml = markup({ asking: true })
    const missingHtml = markup({ asking: true, omitLiveCoach: true })
    for (const html of [onHtml, offHtml, askingHtml, missingHtml]) {
      const notice = consentNotice(html)
      expect(notice.text).toBe(PINNED)
      expect(notice.className).not.toMatch(NO_MOTION)
      expect(html).not.toMatch(/data-section-notice="consent"[^>]*hidden/)
    }
    const onChip = statusChip(onHtml)
    expect(onChip?.text).toBe('On')
    expect(onChip?.className).toContain('rounded-full')
    expect(onChip?.className).toContain('text-[11px]')
    expect(onChip?.className).not.toMatch(/border|animate-|transition|motion-safe|motion-reduce/)
    expect(onHtml).not.toMatch(/<button[^>]*>On<\/button>/)
    expect(statusChip(offHtml)).toBeNull()
    expect(statusChip(askingHtml)).toBeNull()
    expect(statusChip(missingHtml)).toBeNull()
    expect(consentClassNames(askingHtml)).toEqual([inCallClass(), inCallClass()])
    expect(consentClassNames(missingHtml)).toEqual([inCallClass(), inCallClass()])
  })

  it('keeps the pinned notice when coaching is locked off but the switch is saved on', () => {
    const html = markup({ liveCoach: true, orgCoachingOff: true, managedKeys: ['liveCoach'] })
    const notice = consentNotice(html)
    expect(notice.text).toBe(PINNED)
    expect(notice.text).not.toContain(LIVE_COACH_COPY.orgOff)
    expect(statusChip(html)?.text).toBe(CHIP)
    expect(html).toContain(LIVE_COACH_COPY.orgOff)
    expect(html).toContain('Managed by your organization')
    expect(html).not.toContain('data-coach-consent')
  })

  it('prints the same notice and chip on darwin and win32', () => {
    const previous = process.platform
    try {
      setPlatform('darwin')
      const darwin = markup({ liveCoach: true })
      setPlatform('win32')
      const win = markup({ liveCoach: true })
      expect(win).toBe(darwin)
      expect(consentNotice(win).text).toBe(PINNED)
      expect(statusChip(win)?.text).toBe('On')
      expect(statusChip(darwin)?.text).toBe('On')
      expect(win).not.toMatch(/macOS|Windows|darwin|win32/i)
    } finally {
      setPlatform(previous)
    }
  })

  it('does not turn the coach on when Refuse is chosen', () => {
    const { buttons, onAnswer, patch, toggle } = setup({ asking: true })
    buttons[1]?.props.onClick()
    expect(onAnswer).toHaveBeenCalledWith(false)
    expect(onAnswer).not.toHaveBeenCalledWith(true)
    expect(patch).not.toHaveBeenCalled()
    expect(toggle?.props.on).toBe(false)
  })

  it('shows no consent actions when coaching is locked off', () => {
    expect(setup({ asking: true, orgCoachingOff: true }).buttons).toHaveLength(0)
    expect(setup({ asking: true, managedKeys: ['liveCoach'] }).buttons).toHaveLength(0)
    expect(setup({ asking: false }).buttons).toHaveLength(0)
    expect(setup({ asking: true, liveCoach: true }).buttons).toHaveLength(0)
  })
})
