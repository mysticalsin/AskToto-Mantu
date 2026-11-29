import { describe, expect, it, vi } from 'vitest'
import type { CoachCue } from '@shared/live-coach/types'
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

function setup() {
  const onDone = vi.fn()
  const onNotUseful = vi.fn()
  const mounted = mountComponent(CueCard, { cue, onDone, onNotUseful })
  const root = (): El => mounted.tree() as El
  const button = (name: string): El => {
    const found = mounted.all().filter((e) => e.type === 'button').find((b) => textOf(b).trim() === name)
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
  it('renders the say line, the why and the priority word once each', () => {
    const mounted = mountComponent(CueCard, { cue, onDone: () => {}, onNotUseful: () => {} })
    const text = mounted.text()
    for (const part of [cue.say, cue.why, 'ACT NOW']) expect(text.split(part).length - 1, part).toBe(1)
    expect(text).not.toContain(cue.chip)
    expect(mounted.all().some((node) => String(node.props.className).includes('glass-strong'))).toBe(false)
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
    expect(text).toContain('ACT NOW')
    const pill = html.all().find((node) => node.props['data-cue-citation'] !== undefined)
    expect(pill).toBeDefined()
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
