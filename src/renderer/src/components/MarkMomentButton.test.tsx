import { afterEach, describe, expect, it, vi } from 'vitest'
import { MARK_NOTE_MAX, MARKS_MAX } from '@shared/meeting-marks'
import { liveMeetingMarks } from '../lib/meeting-marks-live'
import { mountComponent, type El } from '../test-helpers/hook-runtime'
import { MarkMomentButton } from './MarkMomentButton'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const NOTE_WINDOW_MS = 8_000

afterEach(() => {
  liveMeetingMarks.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function mount(startedAt: number | null = 1_000) {
  const mounted = mountComponent(MarkMomentButton, { startedAt })
  const button = (): El =>
    mounted.one(
      (el) => el.type === 'button' && String(el.props['aria-label'] ?? '').startsWith('Mark this moment'),
      'mark button'
    )
  const countOf = (): number | null => {
    const el = mounted.all().find((item) => item.props['data-mark-count'] != null)
    return el ? Number(el.props['data-mark-count']) : null
  }
  const badgeInsideButton = (): boolean => {
    const walk = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(walk)
      if (typeof node !== 'object' || node === null || !('props' in node)) return false
      const props = (node as El).props
      if (props['data-mark-count'] != null) return true
      return walk(props.children)
    }
    return walk(button().props.children)
  }
  const note = (): El | undefined =>
    mounted.all().find((el) => el.props['aria-label'] === 'Note for this marked moment')
  return { mounted, button, countOf, note, badgeInsideButton }
}

async function click(startedAt: number | null, at: number): Promise<ReturnType<typeof mount>> {
  vi.spyOn(Date, 'now').mockReturnValue(at)
  const ui = mount(startedAt)
  await ui.mounted.settle()
  ui.button().props.onClick()
  await ui.mounted.settle()
  return ui
}

describe('Mark this moment count', () => {
  it('shows no count before a mark, and the name stays Mark this moment', async () => {
    const ui = mount()
    await ui.mounted.settle()
    expect(ui.countOf()).toBeNull()
    expect(ui.button().props['aria-label']).toBe('Mark this moment')
    expect(ui.button().props.title).toBe('Mark this moment')
    expect(ui.button().props.type).toBe('button')
    ui.mounted.unmount()
  })

  it('shows 1 after a mark, including one already stored, and names it', async () => {
    liveMeetingMarks.add(1_000, 'mark-one', 5_000)
    const ui = mount(1_000)
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(1)
    expect(ui.button().props['aria-label']).toBe('Mark this moment, 1 mark')
    expect(ui.button().props.title).toBe('Mark this moment, 1 mark')
    const badge = ui.mounted.all().find((el) => el.props['data-mark-count'] != null)
    const badgeClass = String(badge?.props.className ?? '')
    expect(badge?.props.children).toBe(1)
    expect(badgeClass).toMatch(/bg-\[var\(--color-/)
    expect(badgeClass).toMatch(/bg-\[var\(--color-coach-surface-top\)\](?!\S)/)
    expect(badgeClass).toMatch(/text-\[11px\]/)
    expect(badgeClass).toMatch(/text-\[color:var\(--color-ink\)\]/)
    expect(badgeClass).toMatch(/(?:^|\s)right-0(?:\s|$)/)
    expect(badgeClass).toMatch(/(?:^|\s)top-0(?:\s|$)/)
    expect(badgeClass).not.toMatch(/(?:^|\s)-(?:right|top)-/)
    expect(badgeClass).not.toMatch(/animate|transition/)
    expect(String(ui.button().props.className)).toContain('relative')
    expect(ui.badgeInsideButton()).toBe(true)
    expect(ui.mounted.text()).toContain('1 mark')
    ui.mounted.unmount()
  })

  it('counts a click, keeps that count while the note is saved, and ignores a same-instant second click', async () => {
    const ui = await click(1_000, 5_000)
    expect(ui.countOf()).toBe(1)
    expect(ui.note()).toBeDefined()
    ui.note()?.props.onChange({ target: { value: 'mark-one' } })
    await ui.mounted.settle()
    ui.note()?.props.onKeyDown({ key: 'Enter' })
    await ui.mounted.settle()
    expect(liveMeetingMarks.forMeeting(1_000)).toEqual([{ t: 5_000, note: 'mark-one' }])
    expect(ui.countOf()).toBe(1)
    expect(ui.note()).toBeUndefined()
    ui.button().props.onClick()
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(1)
    expect(liveMeetingMarks.forMeeting(1_000)).toHaveLength(1)
    ui.mounted.unmount()
  })

  it('shows 2 for two different instants and stops at the stored cap', async () => {
    const ui = await click(1_000, 5_000)
    vi.spyOn(Date, 'now').mockReturnValue(6_000)
    ui.button().props.onClick()
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(2)
    expect(ui.button().props['aria-label']).toBe('Mark this moment, 2 marks')
    for (let i = liveMeetingMarks.forMeeting(1_000).length; i < MARKS_MAX + 3; i += 1) {
      liveMeetingMarks.add(1_000, '', 6_000 + i)
    }
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(MARKS_MAX)
    expect(liveMeetingMarks.forMeeting(1_000)).toHaveLength(MARKS_MAX)
    const capped = ui.mounted.all().find((el) => el.props['data-mark-count'] != null)
    expect(String(capped?.props.className ?? '')).toMatch(/bg-\[var\(--color-coach-surface-top\)\](?!\S)/)
    ui.mounted.unmount()
  })

  it('drops the count when the meeting changes or the list is cleared, and closes a leftover note', async () => {
    const ui = await click(1_000, 5_000)
    expect(ui.note()).toBeDefined()
    liveMeetingMarks.add(2_000, '', 9_000)
    ui.mounted.update({ startedAt: 2_000 })
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(1)
    expect(ui.button().props['aria-label']).toBe('Mark this moment, 1 mark')
    expect(ui.note()).toBeUndefined()
    liveMeetingMarks.clear()
    await ui.mounted.settle()
    expect(ui.countOf()).toBeNull()
    expect(ui.button().props['aria-label']).toBe('Mark this moment')
    ui.mounted.unmount()
  })

  it('does not mark or count when there is no meeting start', async () => {
    for (const startedAt of [null, 0, Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      const ui = await click(startedAt, 5_000)
      expect(ui.countOf()).toBeNull()
      expect(ui.note()).toBeUndefined()
      expect(ui.button().props['aria-label']).toBe('Mark this moment')
      expect(liveMeetingMarks.get()).toBeNull()
      ui.mounted.unmount()
    }
  })

  it('still shows the local mark when the save to main throws or returns false', async () => {
    vi.stubGlobal('window', {
      toto: {
        meetingMarkSet: () => {
          throw new Error('down')
        }
      }
    })
    const thrown = await click(1_000, 5_000)
    expect(thrown.countOf()).toBe(1)
    thrown.mounted.unmount()
    liveMeetingMarks.clear()
    vi.stubGlobal('window', { toto: { meetingMarkSet: async () => false } })
    const refused = await click(1_000, 7_000)
    expect(refused.countOf()).toBe(1)
    expect(liveMeetingMarks.forMeeting(1_000)).toHaveLength(1)
    refused.mounted.unmount()
  })

  it('saves a note on blur, drops a blank note, and caps a long one without changing the count', async () => {
    const ui = await click(1_000, 5_000)
    ui.note()?.props.onChange({ target: { value: '   ' } })
    await ui.mounted.settle()
    ui.note()?.props.onBlur()
    await ui.mounted.settle()
    expect(ui.note()).toBeUndefined()
    expect(ui.countOf()).toBe(1)
    expect(liveMeetingMarks.forMeeting(1_000)[0]?.note).toBe('')
    ui.button().props.onClick()
    await ui.mounted.settle()
    const long = `${'a'.repeat(MARK_NOTE_MAX)}-extra`
    ui.note()?.props.onChange({ target: { value: long } })
    await ui.mounted.settle()
    ui.note()?.props.onBlur()
    await ui.mounted.settle()
    expect(liveMeetingMarks.forMeeting(1_000)[0]?.note).toBe('a'.repeat(MARK_NOTE_MAX))
    expect(ui.countOf()).toBe(1)
    ui.mounted.unmount()
  })

  it('closes the note after the window, and a meeting change cancels that timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ui = await click(1_000, 5_000)
    vi.advanceTimersByTime(NOTE_WINDOW_MS - 1)
    await ui.mounted.settle()
    expect(ui.note()).toBeDefined()
    expect(ui.countOf()).toBe(1)
    vi.advanceTimersByTime(1)
    await ui.mounted.settle()
    expect(ui.note()).toBeUndefined()
    expect(ui.countOf()).toBe(1)
    ui.button().props.onClick()
    await ui.mounted.settle()
    expect(ui.note()).toBeDefined()
    ui.mounted.update({ startedAt: 2_000 })
    await ui.mounted.settle()
    vi.spyOn(Date, 'now').mockReturnValue(9_000)
    ui.button().props.onClick()
    await ui.mounted.settle()
    expect(ui.countOf()).toBe(1)
    expect(ui.note()).toBeDefined()
    vi.advanceTimersByTime(NOTE_WINDOW_MS - 1)
    await ui.mounted.settle()
    expect(ui.note()).toBeDefined()
    vi.advanceTimersByTime(1)
    await ui.mounted.settle()
    expect(ui.note()).toBeUndefined()
    expect(ui.countOf()).toBe(1)
    expect(liveMeetingMarks.forMeeting(2_000)).toHaveLength(1)
    ui.mounted.update({ startedAt: 1_000 })
    await ui.mounted.settle()
    expect(ui.countOf()).toBeNull()
    expect(ui.button().props['aria-label']).toBe('Mark this moment')
    ui.mounted.unmount()
    vi.useRealTimers()
  })

  it('keeps the mark and the count when Escape closes the note', async () => {
    const ui = await click(1_000, 5_000)
    ui.note()?.props.onKeyDown({ key: 'Escape' })
    await ui.mounted.settle()
    expect(ui.note()).toBeUndefined()
    expect(ui.countOf()).toBe(1)
    expect(liveMeetingMarks.forMeeting(1_000)).toEqual([{ t: 5_000, note: '' }])
    ui.mounted.unmount()
  })
})
