import { describe, expect, it } from 'vitest'
import {
  appendDeterministicChangeLog,
  applyIdKeyedListOps,
  detectPlaceholderLeaks,
  extractBracketCitations,
  validateSectionPatch
} from './section-patch-validator'

describe('section-patch-validator (checked diffs & deterministic change log)', () => {
  it('allows explicit keep patches without modification', () => {
    const res = validateSectionPatch('Budget approved [Q3 Review, 2026-10-01].', { keep: true })
    expect(res).toEqual({
      ok: true,
      changed: false,
      text: 'Budget approved [Q3 Review, 2026-10-01].',
      reason: null
    })
  })

  it('blocks silently dropped [meeting, date] citations unless declared in removedRefs', () => {
    const current = 'Sponsor is Claire [Kickoff, 2026-10-01]. Pricing reviewed [Pricing Call, 2026-10-15].'
    const silentDrop = validateSectionPatch(current, {
      text: 'Sponsor is Claire [Kickoff, 2026-10-01]. Pricing finalized.',
      reason: 'Tightened wording'
    })
    expect(silentDrop.ok).toBe(false)
    if (!silentDrop.ok) {
      expect(silentDrop.violations.some((v) => v.code === 'dropped-citation')).toBe(true)
    }

    const explicitDrop = validateSectionPatch(current, {
      text: 'Sponsor is Claire [Kickoff, 2026-10-01]. Pricing finalized.',
      reason: 'Pricing call superseded by signed SOW',
      removedRefs: ['Pricing Call, 2026-10-15']
    })
    expect(explicitDrop.ok).toBe(true)
  })

  it('blocks unresolved placeholders like [TBD], TODO:, and {{var}}', () => {
    expect(detectPlaceholderLeaks('Close date is [TBD] and owner TODO: confirm')).toHaveLength(2)
    const res = validateSectionPatch('Existing note.', {
      text: 'Existing note. Next step: [TBD] by {{owner}}.',
      reason: 'Added draft step'
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.violations.filter((v) => v.code === 'placeholder-leak').length).toBeGreaterThanOrEqual(2)
    }
  })

  it('enforces citation preservation across ID-keyed add, edit, merge, and retract ops', () => {
    const initial = [
      { id: 'c1', text: 'Send security questionnaire [Kickoff, 2026-10-01].' },
      { id: 'c2', text: 'Include SOC2 report [Security Sync, 2026-10-08].' }
    ]

    const badMerge = applyIdKeyedListOps(initial, [
      {
        op: 'merge',
        fromIds: ['c2'],
        intoId: 'c1',
        text: 'Send security questionnaire and SOC2 report [Kickoff, 2026-10-01].',
        reason: 'Combined duplicate security tasks'
      }
    ])
    expect(badMerge.ok).toBe(false)

    const goodOps = applyIdKeyedListOps(initial, [
      {
        op: 'merge',
        fromIds: ['c2'],
        intoId: 'c1',
        text: 'Send security questionnaire [Kickoff, 2026-10-01] with SOC2 report [Security Sync, 2026-10-08].',
        reason: 'Combined duplicate security tasks'
      },
      {
        op: 'add',
        item: { id: 'c3', text: 'Review MSA redlines [Legal Sync, 2026-10-20].' },
        reason: 'New legal follow-up'
      }
    ])
    expect(goodOps.ok).toBe(true)
    if (!goodOps.ok) return
    expect(goodOps.items.map((x) => x.id)).toEqual(['c1', 'c3'])
    expect(goodOps.changeReasons).toHaveLength(2)
    expect(extractBracketCitations(goodOps.items[0]!.text)).toEqual([
      'Kickoff, 2026-10-01',
      'Security Sync, 2026-10-08'
    ])
  })

  it('appends deterministic app-owned Change Log entries while filtering placeholders and duplicates', () => {
    const existing = [
      { date: '2026-10-01', text: 'Role was Director [m1.md]' }
    ]
    const merged = appendDeterministicChangeLog(existing, [
      { date: '2026-10-01', text: 'Role was Director [m1.md]' },
      { date: '2026-10-15', text: 'Stage was discovery [m2.md]' },
      { date: '2026-10-16', text: 'Owner is [TBD]' }
    ])
    expect(merged).toEqual([
      { date: '2026-10-15', text: 'Stage was discovery [m2.md]' },
      { date: '2026-10-01', text: 'Role was Director [m1.md]' }
    ])
  })
})
