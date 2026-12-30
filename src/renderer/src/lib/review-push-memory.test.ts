import { describe, expect, it } from 'vitest'
import {
  clickupPayloadKey,
  clickupPushDone,
  crmPushDone,
  crmPushKey,
  markClickupPushed,
  markCrmPushed,
  markNextStepPushed,
  nextStepPushKey,
  nextStepPushed,
  seedClickupPushed,
  seedNextStepsPushed,
  type CrmPayload,
  type NextStepArgs
} from './review-push-memory'

// Q07 (D4-6): ClickUp's "sent" state was component state, so leaving Review and coming back re-offered the push
// and a second Confirm created a duplicate task. The module memory now outlives the component, and the durable
// meeting marker seeds it after a relaunch.
describe('ClickUp push memory', () => {
  const payload = (name: string): CrmPayload => ({
    title: name,
    date: '2026-06-12T09:00:00.000Z',
    summary: `## Overview\nNotes for ${name}.`
  })

  it('a ClickUp push that landed is remembered across a remount', () => {
    const p = payload('acme pricing review')
    expect(clickupPushDone('idle', p)).toBe(false)
    expect(clickupPushDone('error', p)).toBe(false)
    markClickupPushed(p)
    // A remount resets the component phase to idle; the memory still answers.
    expect(clickupPushDone('idle', p)).toBe(true)
  })

  it('is seeded from the durable marker so a push made before a relaunch is known', () => {
    const p = payload('globex kickoff')
    expect(clickupPushDone('idle', p)).toBe(false)
    seedClickupPushed(clickupPayloadKey(p))
    expect(clickupPushDone('idle', p)).toBe(true)
  })

  it('re-arms when the recap changed, and never follows the user to another meeting', () => {
    const p = payload('initech discovery')
    markClickupPushed(p)
    expect(clickupPushDone('idle', { ...p, summary: `${p.summary}\n- new action item` })).toBe(false)
    expect(clickupPushDone('idle', payload('some other meeting'))).toBe(false)
  })

  it('keys fit the frontmatter scalar contract main enforces', () => {
    expect(clickupPayloadKey(payload('has: a colon\nand a newline'))).toMatch(/^[a-z0-9]{1,32}$/)
  })
})

describe('next-steps push memory seeded from the durable marker', () => {
  const args: NextStepArgs = { title: 'Send the deck', description: 'Send the deck\n\nFrom meeting: Q3 sync' }

  it('a next step that landed before a relaunch is still known', () => {
    expect(nextStepPushed('idle', 'plane', args)).toBe(false)
    seedNextStepsPushed([nextStepPushKey('plane', args)])
    expect(nextStepPushed('idle', 'plane', args)).toBe(true)
    expect(nextStepPushed('idle', 'clickup', args)).toBe(false)
  })

  it('exposes a key that fits the frontmatter scalar contract', () => {
    expect(nextStepPushKey('plane', { ...args, project_id: 'proj: 1\n2' })).toMatch(/^[a-z0-9]{1,32}$/)
  })

  it('marking a push uses the same identity as the durable key', () => {
    const other: NextStepArgs = { title: 'Book the venue', description: 'Book the venue' }
    markNextStepPushed('plane', other)
    seedNextStepsPushed([nextStepPushKey('plane', other)])
    expect(nextStepPushed('idle', 'plane', other)).toBe(true)
  })
})

describe('a push is remembered by what the saved meeting keeps', () => {
  const startedAt = 1_735_689_600_000
  const sent = '## Overview\r\nPrice the pilot.\r\n\r\n## Action items\r\n- Send the deck\r\n'
  const read = '## Overview\nPrice the pilot.\n\n## Action items\n- Send the deck'

  it('knows a CRM push when the summary comes back without its ends, CRLF, and with marked moments', () => {
    markCrmPushed({ summary: sent, startedAt }, 'crm')
    const marked = `${read}\n\n## Marked moments\n\n- 10:00:05: budget`
    expect(crmPushDone('idle', { summary: marked, startedAt }, 'crm')).toBe(true)
  })

  it('offers it again for an edited summary and for another meeting', () => {
    expect(crmPushKey({ summary: `${read}\n- Book the room`, startedAt }, 'crm')).not.toBe(
      crmPushKey({ summary: read, startedAt }, 'crm')
    )
    expect(crmPushKey({ summary: read, startedAt: startedAt + 1 }, 'crm')).not.toBe(
      crmPushKey({ summary: read, startedAt }, 'crm')
    )
  })

  it('knows a next step under a new title and date of the same meeting', () => {
    const step = (from: string): NextStepArgs => ({
      title: 'Send the deck',
      description: `Send the deck\n\nFrom meeting: ${from}\nOwner: Dana`
    })
    markNextStepPushed('plane', step('Untitled meeting (2025-01-01T00:00:00.000Z)'), startedAt)
    expect(nextStepPushed('idle', 'plane', step('Pilot plan (1/1/2025)'), startedAt)).toBe(true)
    expect(nextStepPushed('idle', 'plane', step('Pilot plan (1/1/2025)'), startedAt + 1)).toBe(false)
  })
})
