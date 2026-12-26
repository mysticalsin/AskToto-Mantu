import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_WINDOW_TITLE, handoffCoachEdge } from './coach-edge-handoff'

function coachWindow(opts: { title?: string; visible?: boolean; destroyed?: boolean; boom?: boolean }) {
  const focus = vi.fn()
  const show = vi.fn()
  const showInactive = vi.fn()
  const setBounds = vi.fn()
  const moveTop = vi.fn()
  const window = {
    isDestroyed: vi.fn(() => {
      if (opts.boom) throw new Error('destroyed')
      return opts.destroyed === true
    }),
    isVisible: vi.fn(() => opts.visible !== false),
    getTitle: vi.fn(() => opts.title ?? COACH_EDGE_WINDOW_TITLE),
    moveTop,
    focus,
    show,
    showInactive,
    setBounds
  }
  return window
}

function untouched(window: ReturnType<typeof coachWindow>): void {
  expect(window.moveTop).not.toHaveBeenCalled()
  expect(window.focus).not.toHaveBeenCalled()
  expect(window.show).not.toHaveBeenCalled()
  expect(window.showInactive).not.toHaveBeenCalled()
  expect(window.setBounds).not.toHaveBeenCalled()
}

describe('second-instance coach-edge handoff', () => {
  it('matches the coach window title and does not own the coach modules', () => {
    expect(COACH_EDGE_WINDOW_TITLE).toBe('Métis Coach')
    const src = readFileSync(join(__dirname, 'coach-edge-handoff.ts'), 'utf8')
    expect(src).not.toMatch(
      /from 'electron'|coach-edge-ipc|coach\/main|setBounds|showInactive|reduceCoachHover|COACH_HOVER/
    )
    expect(src).not.toMatch(/\.focus\(|\.show\(/)
  })

  it('is a no-op when no coach window exists', () => {
    expect(() => handoffCoachEdge([])).not.toThrow()
  })

  it('raises a visible coach window without focusing, showing, or resizing it', () => {
    const coach = coachWindow({ visible: true })
    const main = coachWindow({ title: 'Métis', visible: true })

    handoffCoachEdge([main, coach])

    expect(coach.moveTop).toHaveBeenCalledTimes(1)
    expect(coach.focus).not.toHaveBeenCalled()
    expect(coach.show).not.toHaveBeenCalled()
    expect(coach.showInactive).not.toHaveBeenCalled()
    expect(coach.setBounds).not.toHaveBeenCalled()
    untouched(main)
  })

  it('leaves a hidden coach window alone so the raise cannot open the hover drawer', () => {
    const coach = coachWindow({ visible: false })

    handoffCoachEdge([coach])

    expect(coach.isVisible).toHaveBeenCalled()
    untouched(coach)
  })

  it('skips a destroyed coach window', () => {
    const coach = coachWindow({ destroyed: true, visible: true })

    handoffCoachEdge([coach])

    expect(coach.getTitle).not.toHaveBeenCalled()
    expect(coach.isVisible).not.toHaveBeenCalled()
    untouched(coach)
  })

  it('keeps going when one window cannot be read and still raises a later visible coach', () => {
    const broken = coachWindow({ boom: true })
    const coach = coachWindow({ visible: true })

    expect(() => handoffCoachEdge([broken, coach])).not.toThrow()
    expect(coach.moveTop).toHaveBeenCalledTimes(1)
  })
})

describe('second-instance wiring leaves the coach modules alone', () => {
  it('index hands existing windows to the handoff and does not register a second coach window', () => {
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(index).toContain('handoffCoachEdge: handoffVisibleCoachEdge')
    expect(index).toContain('authStatus().signedIn')
    expect(index).toContain('liveCoach')
    expect(index).toContain('handoffCoachEdge(BrowserWindow.getAllWindows())')
    expect(index).not.toMatch(/registerCoachEdgeIpc|coach-edge-ipc|coach\/main/)
  })
})
