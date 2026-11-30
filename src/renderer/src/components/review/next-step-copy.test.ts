import { describe, expect, it } from 'vitest'
import type { RecapExport } from '@shared/ipc'
import { nextStepDescription } from './next-step-copy'

const STARTED_AT = 1_700_000_000_000
const STARTED_ISO = '2023-11-14T22:13:20.000Z'

function item(patch: Partial<RecapExport['actionItems'][number]> = {}): RecapExport['actionItems'][number] {
  return { text: 'Send the recap', owner: null, dueDateText: null, ...patch }
}

describe('nextStepDescription', () => {
  it('includes the item text, meeting title, and ISO date from startedAt when meeting.date is missing', () => {
    const text = nextStepDescription(item(), { title: 'Q4 planning' }, STARTED_AT)
    expect(text).toContain('Send the recap')
    expect(text).toContain('From meeting: Q4 planning (2023-11-14T22:13:20.000Z)')
    expect(text).toContain(STARTED_ISO)
    expect(text).not.toContain('Owner:')
    expect(text).not.toContain('Mentioned due:')
  })

  it('uses Untitled meeting when the title is missing', () => {
    expect(nextStepDescription(item(), { date: 'Nov 14' }, STARTED_AT)).toContain(
      'From meeting: Untitled meeting (Nov 14)'
    )
    expect(nextStepDescription(item(), null, STARTED_AT)).toContain(`From meeting: Untitled meeting (${STARTED_ISO})`)
    expect(nextStepDescription(item(), undefined, STARTED_AT)).toContain(
      `From meeting: Untitled meeting (${STARTED_ISO})`
    )
  })

  it('appends Owner and Mentioned due only when they are present', () => {
    const withBoth = nextStepDescription(
      item({ owner: 'Ada', dueDateText: 'Friday' }),
      { title: 'Q4 planning', date: 'Nov 14' },
      STARTED_AT
    )
    expect(withBoth).toContain('Owner: Ada')
    expect(withBoth).toContain('Mentioned due: Friday')

    const ownerOnly = nextStepDescription(item({ owner: 'Ada' }), { title: 'Q4 planning' }, STARTED_AT)
    expect(ownerOnly).toContain('Owner: Ada')
    expect(ownerOnly).not.toContain('Mentioned due:')

    const dueOnly = nextStepDescription(item({ dueDateText: 'Friday' }), { title: 'Q4 planning' }, STARTED_AT)
    expect(dueOnly).not.toContain('Owner:')
    expect(dueOnly).toContain('Mentioned due: Friday')
  })
})
