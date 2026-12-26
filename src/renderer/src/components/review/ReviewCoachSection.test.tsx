import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { actionItemFor, agendaLineFor, emailDraftFor, teamsMessageFor } from '../live-coach/action-cards'
import { ReviewCoachSection, type ReviewCoachSectionProps } from './ReviewCoachSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const T0 = 1_700_000_000_000
const line = (speaker: TranscriptLine['speaker'], text: string, sec: number): TranscriptLine => ({
  speaker,
  text,
  t: T0 + sec * 1000
})
const COMMIT = "I'll send the deck by Friday."
const CALL: TranscriptLine[] = [
  line('you', 'Thanks for joining. The goal of today is your reporting. We have thirty minutes.', 0),
  line('them', 'Our weekly reporting takes 6 hours a week and we use spreadsheets.', 20),
  line('you', 'Who else is involved in this decision?', 40),
  line('them', 'Marie in finance and Paul in IT, we need it by Friday.', 55),
  line('you', COMMIT, 80)
]
const commitmentItem = {
  kind: 'commitment' as const,
  text: COMMIT,
  t: T0 + 80_000,
  by: 'you' as const,
  source: 'local' as const
}

let writeText: ReturnType<typeof vi.fn>
const mounted: Array<Mounted<never>> = []

function propsOf(over: Partial<ReviewCoachSectionProps> = {}): ReviewCoachSectionProps {
  return {
    lines: CALL,
    startedAt: T0,
    savedPath: '/meetings/2026-11-18-weekly.md',
    meetingTitle: 'Weekly sync',
    coach: null,
    enabled: true,
    youLabel: 'You',
    canDraftEmail: true,
    onDraftEmail: vi.fn(async () => ({ ok: true })),
    onSaveAction: vi.fn(async () => true),
    onJumpTo: vi.fn(),
    ...over
  }
}
function show(over: Partial<ReviewCoachSectionProps> = {}) {
  const props = propsOf(over)
  const m = mountComponent(ReviewCoachSection as never, props as never) as Mounted<never>
  mounted.push(m)
  const button = (name: string): El | undefined => m.all().find((e) => e.type === 'button' && textOf(e).trim() === name)
  const must = (name: string): El => {
    const found = button(name)
    expect(found, `button named ${name}`).toBeDefined()
    return found as El
  }
  const click = async (name: string): Promise<void> => {
    await must(name).props.onClick()
    await m.settle()
  }
  const rowOf = (id: string): El => {
    const found = m.all().filter((e) => e.props['data-score-row'] === id)
    expect(found, `row ${id}`).toHaveLength(1)
    return found[0] as El
  }
  return { props, m, button, click, rowOf }
}

beforeEach(() => {
  writeText = vi.fn(async () => undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount()
  vi.unstubAllGlobals()
})

describe('ReviewCoachSection scorecard', () => {
  it('shows the title and six rows with the labels from the copy', () => {
    const { m } = show()
    expect(m.text()).toContain(LIVE_COACH_COPY.scorecard.title)
    const rows = m.all().filter((e) => e.props['data-score-row'] !== undefined)
    expect(rows).toHaveLength(6)
    for (const label of Object.values(LIVE_COACH_COPY.scorecard.dimensions)) expect(m.text()).toContain(label)
  })

  it('shows level as text and the quote for a scored row', () => {
    const { rowOf } = show()
    const next = textOf(rowOf('nextSteps'))
    expect(next).toContain('Strong')
    expect(next).toContain(COMMIT)
  })

  it('says Not enough evidence for a row without evidence and shows no quote there', () => {
    const { rowOf } = show()
    const people = rowOf('stakeholders')
    expect(textOf(people)).toContain('Not enough evidence')
    expect(textOf(people)).not.toContain('Marie')
    expect(elementsWithJump(people)).toHaveLength(0)
  })

  it('jumps to the quoted line from a timestamp button', () => {
    const { rowOf, props } = show()
    const jump = elementsWithJump(rowOf('nextSteps'))
    expect(jump).toHaveLength(1)
    expect(textOf(jump[0]).trim()).toBe('01:20')
    jump[0].props.onClick()
    expect(props.onJumpTo).toHaveBeenCalledTimes(1)
    expect(props.onJumpTo).toHaveBeenCalledWith(T0 + 80_000)
  })

  it('shows one tip tied to its quote when there is something to work on', () => {
    const talky = [line('you', Array.from({ length: 75 }, (_, i) => `w${i}`).join(' '), 0), line('them', 'ok yes', 50)]
    const { m } = show({ lines: talky })
    expect(m.text()).toContain(LIVE_COACH_COPY.scorecard.tipHeading)
    expect(m.text()).toContain(LIVE_COACH_COPY.scorecard.tips.listening)
  })

  it('renders nothing for a transcript without diarization', () => {
    const { m } = show({ lines: [line('unknown', 'I will send the deck by Friday', 5)] })
    expect(m.text()).toBe('')
    expect(m.all()).toHaveLength(0)
  })

  it('renders nothing when the coach or the organisation turned it off', () => {
    const { m } = show({ enabled: false })
    expect(m.text()).toBe('')
  })
})

function elementsWithJump(root: El): El[] {
  const out: El[] = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (typeof node !== 'object' || node === null || !('props' in node)) return
    const el = node as El
    if (el.props['data-score-jump'] !== undefined) out.push(el)
    visit(el.props.children)
  }
  visit(root)
  return out
}

describe('ReviewCoachSection commitments', () => {
  it('does nothing until a button is clicked', () => {
    const { props } = show()
    expect(props.onDraftEmail).not.toHaveBeenCalled()
    expect(props.onSaveAction).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('shows the commitment, who made it and the note that nothing is sent', () => {
    const { m } = show()
    expect(m.text()).toContain(LIVE_COACH_COPY.actions.heading)
    expect(m.text()).toContain(COMMIT)
    expect(m.text()).toContain(LIVE_COACH_COPY.actions.note)
    for (const name of ['Draft email', 'Copy Teams message', 'Save as action', 'Copy for agenda']) {
      expect(m.text()).toContain(name)
    }
  })

  it('drafts the email once per click and then says it was created', async () => {
    const { props, click, m } = show()
    await click('Draft email')
    expect(props.onDraftEmail).toHaveBeenCalledTimes(1)
    expect(props.onDraftEmail).toHaveBeenCalledWith(emailDraftFor(commitmentItem, 'Weekly sync'))
    expect(m.text()).toContain('Draft created in Outlook.')
  })

  it('shows the reason and lets the person try again when the draft fails', async () => {
    const onDraftEmail = vi.fn(async () => ({ ok: false, error: 'Connect Outlook first.' }))
    const { click, m, button } = show({ onDraftEmail })
    await click('Draft email')
    expect(m.text()).toContain('Connect Outlook first.')
    expect(button('Draft email')?.props.disabled).toBeFalsy()
  })

  it('offers Copy email instead of Draft email when Outlook cannot draft', async () => {
    const { m, click, button } = show({ canDraftEmail: false })
    expect(button('Draft email')).toBeUndefined()
    expect(m.text()).not.toContain('Draft email')
    await click('Copy email')
    const { subject, body } = emailDraftFor(commitmentItem, 'Weekly sync')
    expect(writeText).toHaveBeenCalledWith(`${subject}\n\n${body}`)
    expect(m.text()).toContain('Copied.')
  })

  it('copies the Teams message and the agenda line to the clipboard', async () => {
    const { click, m } = show()
    await click('Copy Teams message')
    expect(writeText).toHaveBeenLastCalledWith(teamsMessageFor(commitmentItem))
    await click('Copy for agenda')
    expect(writeText).toHaveBeenLastCalledWith(agendaLineFor(commitmentItem))
    expect(m.text()).toContain('Copied.')
  })

  it('saves the commitment as an action with the owner label and says so', async () => {
    const { props, click, m } = show({ youLabel: 'Tony' })
    await click('Save as action')
    expect(props.onSaveAction).toHaveBeenCalledTimes(1)
    expect(props.onSaveAction).toHaveBeenCalledWith(actionItemFor(commitmentItem, 'Tony'))
    expect(m.text()).toContain('Saved to actions.')
  })

  it('says when saving failed and lets the person try again', async () => {
    const { click, m, button } = show({ onSaveAction: vi.fn(async () => false) })
    await click('Save as action')
    expect(m.text()).toContain(LIVE_COACH_COPY.actions.failed)
    expect(button('Save as action')?.props.disabled).toBeFalsy()
  })

  it('has no Save as action button for a meeting that is not saved yet', () => {
    const { button } = show({ savedPath: null })
    expect(button('Save as action')).toBeUndefined()
  })

  it('shows the failure and goes back to idle when the clipboard refuses', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    const { click, m } = show()
    await click('Copy Teams message')
    expect(m.text()).toContain(LIVE_COACH_COPY.actions.failed)
  })
})
