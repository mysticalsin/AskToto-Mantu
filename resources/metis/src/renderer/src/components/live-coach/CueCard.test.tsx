import { describe, expect, it, vi } from 'vitest'
import type { CoachCue } from '@shared/live-coach/types'
import { accelLabel } from '../../lib/keys'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { CueCard } from './CueCard'

/** React 18 keeps a host ref on the element, and props.ref is a warning getter that returns undefined. */
const refOf = (el: El | undefined): unknown => (el as (El & { ref?: unknown }) | undefined)?.ref

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const cue: CoachCue = {
  id: 'pace:share:1',
  type: 'pace',
  key: 'pace:share:1',
  chip: 'Hand over',
  say: 'What is your take on this?',
  why: 'You are doing most of the talking.',
  createdAtMs: 0,
  evidenceT: null,
  priority: 40
}

/** Accessible text of a node, skipping aria-hidden decorative children like keyboard hints. */
function labelOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(labelOf).join('')
  if (typeof node === 'object' && node !== null && 'props' in node) {
    const props = (node as El).props
    if (props['aria-hidden'] === true || props['aria-hidden'] === 'true') return ''
    return labelOf(props.children)
  }
  return ''
}

function setup(over: Partial<CoachCue> = {}) {
  const onDone = vi.fn()
  const onNotUseful = vi.fn()
  const mounted = mountComponent(CueCard, { cue: { ...cue, ...over }, onDone, onNotUseful })
  const root = (): El => mounted.tree() as El
  const button = (name: string): El => {
    const found = mounted
      .all()
      .filter((e) => e.type === 'button')
      .find((b) => labelOf(b).trim() === name)
    expect(found, `a button named ${name}`).toBeDefined()
    return found as El
  }
  const key = (name: string, onButton = false): void => {
    const card = root()
    const target = onButton ? button('Used it') : card
    expect(typeof card.props.onKeyDown).toBe('function')
    card.props.onKeyDown({
      key: name,
      target,
      currentTarget: card,
      preventDefault: () => {},
      stopPropagation: () => {}
    })
  }
  return { root, button, key, onDone, onNotUseful, mounted }
}

describe('CueCard', () => {
  it('renders the say line, the why and the chip once each', () => {
    const mounted = mountComponent(CueCard, { cue, onDone: () => {}, onNotUseful: () => {} })
    const text = mounted.text()
    for (const part of [cue.say, cue.why, cue.chip]) expect(text.split(part).length - 1, part).toBe(1)
    mounted.unmount()
  })

  it('is a polite status region the keyboard can reach', () => {
    const { root, mounted } = setup()
    expect(root().props.role).toBe('status')
    expect(root().props['aria-live']).toBe('polite')
    expect(root().props.tabIndex).toBe(0)
    mounted.unmount()
  })

  it('has real buttons named Used it and Skip', () => {
    const { button, mounted } = setup()
    expect(button('Used it').props.type).toBe('button')
    expect(button('Skip').props.type).toBe('button')
    mounted.unmount()
  })

  it('calls the right handler once per click', () => {
    const { button, onDone, onNotUseful, mounted } = setup()
    button('Used it').props.onClick()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onNotUseful).not.toHaveBeenCalled()
    button('Skip').props.onClick()
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    mounted.unmount()
  })

  it('treats Escape on the card as Skip', () => {
    const { key, onNotUseful, onDone, mounted } = setup()
    key('Escape')
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('keeps Escape on the card from reaching any other Escape handler', () => {
    const { root, mounted } = setup()
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    const card = root()
    card.props.onKeyDown({ key: 'Escape', target: card, currentTarget: card, preventDefault, stopPropagation })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    mounted.unmount()
  })

  it('treats Enter on the card as Used it', () => {
    const { key, onNotUseful, onDone, mounted } = setup()
    key('Enter')
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onNotUseful).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('does not double-fire when Enter is pressed on a button inside the card', () => {
    const { key, onDone, onNotUseful, mounted } = setup()
    key('Enter', true)
    expect(onDone).not.toHaveBeenCalled()
    expect(onNotUseful).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('renders a citation pill only when the cue has one', () => {
    const plain = mountComponent(CueCard, { cue, onDone: () => {}, onNotUseful: () => {} })
    expect(plain.text()).not.toContain('data-cue-citation')
    plain.unmount()
    const cited = { ...cue, citation: '[Reuters, 12 Nov]' }
    const html = mountComponent(CueCard, { cue: cited, onDone: () => {}, onNotUseful: () => {} })
    const text = html.text()
    expect(text).toContain('[Reuters, 12 Nov]')
    expect(text).toContain(cue.chip)
    const pill = html.all().find((node) => node.props['data-cue-citation'] !== undefined)
    expect(pill).toBeDefined()
    expect(String(pill?.props.className)).toContain('max-w-[180px]')
    html.unmount()
  })

  it('ignores other keys', () => {
    const { key, onDone, onNotUseful, mounted } = setup()
    key('a')
    expect(onDone).not.toHaveBeenCalled()
    expect(onNotUseful).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('pauses and resumes the hairline, and does not animate it under reduced motion', async () => {
    const pause = vi.fn()
    const play = vi.fn()
    const cancel = vi.fn()
    const animate = vi.fn(() => ({ pause, play, cancel }))
    const Host = globalThis.HTMLElement ?? class HTMLElement {}
    const previous = Host.prototype.animate
    Host.prototype.animate = animate
    vi.stubGlobal('HTMLElement', Host)
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, media: '(prefers-reduced-motion: reduce)' })
    })
    try {
      const el = Object.create(Host.prototype) as HTMLDivElement
      const mounted = mountComponent(CueCard, {
        cue,
        onDone: () => {},
        onNotUseful: () => {},
        paused: false
      })
      const hairlineOf = (all: El[]): ((node: HTMLDivElement | null) => void) => {
        const found = all.find((node) => {
          const hidden = node.props['aria-hidden']
          return (hidden === true || hidden === 'true') && typeof refOf(node) === 'function'
        })
        const ref = refOf(found)
        expect(ref).toEqual(expect.any(Function))
        return ref as (node: HTMLDivElement | null) => void
      }
      hairlineOf(mounted.all())(el)
      await mounted.settle()
      expect(animate).toHaveBeenCalled()
      mounted.update({ paused: true })
      expect(pause).toHaveBeenCalled()
      mounted.update({ paused: false })
      const order = pause.mock.invocationCallOrder[0] ?? 0
      expect(play.mock.invocationCallOrder.some((n: number) => n > order)).toBe(true)
      mounted.unmount()

      animate.mockClear()
      vi.stubGlobal('window', {
        matchMedia: () => ({ matches: true, media: '(prefers-reduced-motion: reduce)' })
      })
      const reduced = mountComponent(CueCard, { cue, onDone: () => {}, onNotUseful: () => {}, paused: false })
      hairlineOf(reduced.all())(el)
      await reduced.settle()
      expect(animate).not.toHaveBeenCalled()
      reduced.unmount()
    } finally {
      Host.prototype.animate = previous
      vi.unstubAllGlobals()
    }
  })
})

function citationPill(mounted: { all: () => El[] }): El | undefined {
  return mounted.all().find((node) => node.props['data-cue-citation'] !== undefined)
}

describe('CueCard citation tooltip', () => {
  const onDone = (): void => {}
  const onNotUseful = (): void => {}

  it('names the citation with the full string and omits the pill when there is none', () => {
    const citation = 'Northwind note, 12 Nov'
    const mounted = mountComponent(CueCard, { cue: { ...cue, citation }, onDone, onNotUseful })
    const pill = citationPill(mounted)
    expect(pill?.props.title).toBe(citation)
    expect(mounted.text()).toContain(citation)
    expect(String(pill?.props.className)).toContain('truncate')
    expect(String(pill?.props.className)).toContain('text-[11px]')
    expect(String(pill?.props.className)).toContain('max-w-[180px]')
    expect(String(pill?.props.className)).not.toMatch(/text-\[(?:9|10)px\]/)
    const chip = mounted.all().find((node) => node.props.children === cue.chip)
    expect(chip?.props.title).toBeUndefined()
    mounted.unmount()

    for (const missing of [undefined, '', null] as const) {
      const plain = mountComponent(CueCard, {
        cue: { ...cue, citation: missing as unknown as string },
        onDone,
        onNotUseful
      })
      expect(plain.all().some((node) => node.props['data-cue-citation'] !== undefined)).toBe(false)
      expect(plain.text()).toContain(cue.say)
      plain.unmount()
    }
  })

  it('does not slice a long citation down to the 180px box or the 56-character note', () => {
    const fiftySix = 'N'.repeat(56)
    const long = `Northwind ${'detail '.repeat(40)}end`
    expect(long.length).toBeGreaterThan(180)
    for (const citation of [fiftySix, long]) {
      const mounted = mountComponent(CueCard, { cue: { ...cue, citation }, onDone, onNotUseful })
      expect(citationPill(mounted)?.props.title).toBe(citation)
      expect(mounted.text()).toContain(citation)
      mounted.unmount()
    }
  })

  it('keeps quotes, ampersands, and brackets in the citation title', () => {
    const citation = 'Say "hello" & <wait>'
    const mounted = mountComponent(CueCard, { cue: { ...cue, citation }, onDone, onNotUseful })
    expect(citationPill(mounted)?.props.title).toBe(citation)
    expect(citationPill(mounted)?.props.title).not.toContain('&quot;')
    mounted.unmount()
  })

  it('keeps surrounding spaces and a line break in the citation title', () => {
    for (const citation of ['   ', '  Northwind  ', 'Line one\nLine two', '\t']) {
      const mounted = mountComponent(CueCard, { cue: { ...cue, citation }, onDone, onNotUseful })
      expect(citationPill(mounted)?.props.title).toBe(citation)
      mounted.unmount()
    }
  })

  it('still names the citation when reduced motion is on', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true, media: '(prefers-reduced-motion: reduce)' })
    })
    try {
      const citation = 'Northwind, reduced motion'
      const mounted = mountComponent(CueCard, { cue: { ...cue, citation }, onDone, onNotUseful })
      expect(citationPill(mounted)?.props.title).toBe(citation)
      mounted.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('CueCard semantic tone, keyboard hints, and copy phrasing', () => {
  it('sets semantic data-cue-tone for every cue urgency tier', () => {
    const cases: Array<[CoachCue['type'], string]> = [
      ['answer', 'urgent'],
      ['objection', 'urgent'],
      ['risk', 'caution'],
      ['close', 'caution'],
      ['next-move', 'context'],
      ['action', 'context'],
      ['reference', 'context'],
      ['context', 'context'],
      ['pace', 'default'],
      ['clarity', 'default'],
      ['commitment', 'default'],
      ['discovery', 'default'],
      ['next', 'default'],
      ['recap', 'default']
    ]
    for (const [type, expected] of cases) {
      const { root, mounted } = setup({ type })
      expect(root().props['data-cue-tone'], type).toBe(expected)
      mounted.unmount()
    }
  })

  it('shows subtle keyboard hints on Used it and Skip that stay aria-hidden', () => {
    const { button, mounted } = setup()
    const expectedReturn = accelLabel('Return')
    const usedKbd = mounted
      .all()
      .filter((node) => node.type === 'kbd')
      .map((node) => ({ text: textOf(node), hidden: node.props['aria-hidden'], cls: String(node.props.className) }))
    expect(usedKbd).toContainEqual(expect.objectContaining({ text: expectedReturn, hidden: 'true' }))
    expect(usedKbd).toContainEqual(expect.objectContaining({ text: 'Esc', hidden: 'true' }))
    expect(textOf(button('Used it'))).toContain(expectedReturn)
    expect(textOf(button('Skip'))).toContain('Esc')
    mounted.unmount()
  })

  it('formats the Used it return hint as Enter on Windows instead of the macOS glyph', async () => {
    vi.resetModules()
    vi.stubGlobal('navigator', { platform: 'Win32' })
    try {
      const { CueCard: WinCueCard } = await import('./CueCard')
      const mounted = mountComponent(WinCueCard, { cue, onDone: () => {}, onNotUseful: () => {} })
      try {
        expect(textOf(mounted.tree())).toContain('Enter')
        expect(textOf(mounted.tree())).not.toContain('↵')
      } finally {
        mounted.unmount()
      }
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })

  it('copies cue.say on click, shows Copied for 1.5s, and does not dismiss the cue', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      const { onDone, onNotUseful, mounted } = setup()
      const copyBtn = (): El =>
        mounted.one((node) => node.type === 'button' && node.props['data-cue-copy'] !== undefined, 'copy button')
      expect(copyBtn().props['aria-label']).toBe('Copy phrasing')
      expect(copyBtn().props['data-copied']).toBe('false')

      copyBtn().props.onClick({ stopPropagation: () => {} })
      await Promise.resolve()
      expect(writeText).toHaveBeenCalledWith(cue.say)
      expect(onDone).not.toHaveBeenCalled()
      expect(onNotUseful).not.toHaveBeenCalled()
      expect(copyBtn().props['data-copied']).toBe('true')
      expect(textOf(copyBtn())).toContain('Copied')

      vi.advanceTimersByTime(1499)
      await Promise.resolve()
      expect(copyBtn().props['data-copied']).toBe('true')

      vi.advanceTimersByTime(1)
      await Promise.resolve()
      expect(copyBtn().props['data-copied']).toBe('false')
      expect(textOf(copyBtn())).not.toContain('Copied')
      mounted.unmount()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('omits Pin and Deeper buttons when handlers are not provided', () => {
    const { mounted } = setup()
    expect(mounted.all().some((node) => node.props['data-cue-pin'] !== undefined)).toBe(false)
    expect(mounted.all().some((node) => node.props['data-cue-deeper'] !== undefined)).toBe(false)
    mounted.unmount()
  })

  it('renders Pin pill when onPin is provided, calls onPin(cue), and shows Pinned for 1.5s', async () => {
    vi.useFakeTimers()
    try {
      const onPin = vi.fn()
      const onDone = vi.fn()
      const onNotUseful = vi.fn()
      const mounted = mountComponent(CueCard, { cue, onDone, onNotUseful, onPin })
      const pinBtn = (): El =>
        mounted.one((node) => node.type === 'button' && node.props['data-cue-pin'] !== undefined, 'pin button')

      expect(pinBtn().props['aria-label']).toBe('Pin to scratchpad')
      expect(pinBtn().props['data-pinned']).toBe('false')
      expect(textOf(pinBtn())).toContain('Pin')

      pinBtn().props.onClick({ stopPropagation: () => {} })
      await Promise.resolve()
      expect(onPin).toHaveBeenCalledTimes(1)
      expect(onPin).toHaveBeenCalledWith(cue)
      expect(onDone).not.toHaveBeenCalled()
      expect(onNotUseful).not.toHaveBeenCalled()
      expect(pinBtn().props['data-pinned']).toBe('true')
      expect(textOf(pinBtn())).toContain('Pinned')

      vi.advanceTimersByTime(1499)
      await Promise.resolve()
      expect(pinBtn().props['data-pinned']).toBe('true')

      vi.advanceTimersByTime(1)
      await Promise.resolve()
      expect(pinBtn().props['data-pinned']).toBe('false')
      expect(textOf(pinBtn())).not.toContain('Pinned')
      mounted.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders Deeper pill when onAskDeeper is provided and invokes onAskDeeper(cue)', () => {
    const onAskDeeper = vi.fn()
    const onDone = vi.fn()
    const onNotUseful = vi.fn()
    const mounted = mountComponent(CueCard, { cue, onDone, onNotUseful, onAskDeeper })
    const deeperBtn = mounted.one(
      (node) => node.type === 'button' && node.props['data-cue-deeper'] !== undefined,
      'deeper button'
    )
    expect(deeperBtn.props['aria-label']).toBe('Go deeper')
    expect(textOf(deeperBtn)).toContain('Deeper')

    deeperBtn.props.onClick({ stopPropagation: () => {} })
    expect(onAskDeeper).toHaveBeenCalledTimes(1)
    expect(onAskDeeper).toHaveBeenCalledWith(cue)
    expect(onDone).not.toHaveBeenCalled()
    expect(onNotUseful).not.toHaveBeenCalled()
    mounted.unmount()
  })
})
