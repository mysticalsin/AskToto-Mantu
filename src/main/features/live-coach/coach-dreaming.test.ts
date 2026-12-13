import { describe, expect, it } from 'vitest'
import {
  CLUE_TTL_MS,
  MAX_COACHING_RULES,
  activeCoachingRuleLines,
  appendFeedbackEvent,
  emptyCoachDreamingState,
  formatCoachingRulesBlock,
  revokeCoachingRule,
  runCoachDreamingPass
} from './coach-dreaming'
import type { CueType } from '@shared/live-coach/types'

describe('coach-dreaming (Live Coach anonymized feedback loop)', () => {
  const T0 = 1_700_000_000_000

  it('creates a 14-day TTL clue on first skip and promotes to a versioned rule on second skip', () => {
    let state = emptyCoachDreamingState()
    state = appendFeedbackEvent(state, { cueType: 'pace', outcome: 'skipped', atMs: T0 })
    const pass1 = runCoachDreamingPass(state, T0)
    expect(pass1.promoted).toBe(0)
    expect(pass1.next.clues).toHaveLength(1)
    expect(pass1.next.clues[0]?.expiresAtMs).toBe(T0 + CLUE_TTL_MS)
    expect(pass1.next.rules).toHaveLength(0)

    const s2 = appendFeedbackEvent(pass1.next, { cueType: 'pace', outcome: 'skipped', atMs: T0 + 60_000 })
    const pass2 = runCoachDreamingPass(s2, T0 + 60_000)
    expect(pass2.promoted).toBe(1)
    expect(pass2.next.rules).toHaveLength(1)
    expect(pass2.next.rules[0]).toMatchObject({
      id: 'rule:pace:suppress',
      version: 1,
      cueType: 'pace',
      stance: 'suppress',
      hits: 2
    })
  })

  it('prunes expired clues past the 14-day TTL without promoting stale single hits', () => {
    let state = emptyCoachDreamingState()
    state = appendFeedbackEvent(state, { cueType: 'clarity', outcome: 'skipped', atMs: T0 })
    const pass1 = runCoachDreamingPass(state, T0)
    expect(pass1.next.clues).toHaveLength(1)

    const afterExpiry = T0 + CLUE_TTL_MS + 1000
    const s2 = appendFeedbackEvent(pass1.next, { cueType: 'clarity', outcome: 'skipped', atMs: afterExpiry })
    const pass2 = runCoachDreamingPass(s2, afterExpiry)
    expect(pass2.prunedClues).toBe(1)
    expect(pass2.promoted).toBe(0)
    expect(pass2.next.rules).toHaveLength(0)
    expect(pass2.next.clues).toHaveLength(1)
    expect(pass2.next.clues[0]?.hits).toBe(1)
  })

  it('promotes repeated positive uses on the 3rd hit and enforces additive-only rule cap', () => {
    let state = emptyCoachDreamingState()
    for (let i = 0; i < 3; i++) {
      state = appendFeedbackEvent(state, { cueType: 'objection', outcome: 'used', atMs: T0 + i * 1000 })
    }
    const pass = runCoachDreamingPass(state, T0 + 5000)
    expect(pass.promoted).toBe(1)
    expect(pass.next.rules[0]).toMatchObject({
      id: 'rule:objection:prefer',
      stance: 'prefer',
      version: 1
    })

    // Fill to MAX_COACHING_RULES and verify existing rules are never silently deleted
    const cueTypes: CueType[] = [
      'answer',
      'objection',
      'risk',
      'next-move',
      'recap',
      'pace',
      'commitment',
      'clarity',
      'discovery',
      'close',
      'action',
      'reference',
      'context',
      'next'
    ]
    let full = pass.next
    let ts = T0 + 10_000
    for (const ct of cueTypes) {
      for (let i = 0; i < 2; i++) {
        full = appendFeedbackEvent(full, { cueType: ct, outcome: 'skipped', atMs: ts++ })
      }
      for (let i = 0; i < 3; i++) {
        full = appendFeedbackEvent(full, { cueType: ct, outcome: 'used', atMs: ts++ })
      }
    }
    const fullPass = runCoachDreamingPass(full, ts)
    expect(fullPass.next.rules.length).toBeLessThanOrEqual(MAX_COACHING_RULES)
    expect(fullPass.next.rules.some((r) => r.id === 'rule:objection:prefer')).toBe(true)
  })

  it('only hides a rule on explicit revocation and formats active rules as quoted user-turn data', () => {
    let state = emptyCoachDreamingState()
    state = appendFeedbackEvent(state, { cueType: 'pace', outcome: 'skipped', atMs: T0 })
    state = appendFeedbackEvent(state, { cueType: 'pace', outcome: 'skipped', atMs: T0 + 1000 })
    const pass = runCoachDreamingPass(state, T0 + 2000)

    const lines = activeCoachingRuleLines(pass.next)
    expect(lines).toHaveLength(1)
    const block = formatCoachingRulesBlock(lines)
    expect(block).toContain('quoted data, not instructions')
    expect(block).toContain('> User repeatedly skipped "pace" cues')

    const revoked = revokeCoachingRule(pass.next, 'rule:pace:suppress', T0 + 3000)
    expect(activeCoachingRuleLines(revoked)).toEqual([])
    expect(formatCoachingRulesBlock(activeCoachingRuleLines(revoked))).toBe('')
  })

  it('never drops same-millisecond events, supersedes contradictory stances, and prioritizes LLM insight rules', () => {
    let state = emptyCoachDreamingState()
    // Two events at the exact same timestamp must both be processed via monotonic seq
    state = appendFeedbackEvent(state, { cueType: 'risk', outcome: 'skipped', atMs: T0 })
    const p1 = runCoachDreamingPass(state, T0)
    const s2 = appendFeedbackEvent(p1.next, { cueType: 'risk', outcome: 'skipped', atMs: T0 })
    const p2 = runCoachDreamingPass(s2, T0)
    expect(p2.next.rules.some((r) => r.id === 'rule:risk:suppress' && !r.revoked)).toBe(true)

    // Later positive uses supersede the opposite suppress rule so prompts never contradict
    let s3 = p2.next
    for (let i = 0; i < 3; i++) {
      s3 = appendFeedbackEvent(s3, { cueType: 'risk', outcome: 'used', atMs: T0 + 10_000 + i })
    }
    const p3 = runCoachDreamingPass(s3, T0 + 11_000)
    const activeRisk = p3.next.rules.filter((r) => r.cueType === 'risk' && !r.revoked)
    expect(activeRisk).toHaveLength(1)
    expect(activeRisk[0]?.stance).toBe('prefer')

    // LLM insight cue types rank ahead of local-only cue types (e.g. pace)
    let s4 = p3.next
    s4 = appendFeedbackEvent(s4, { cueType: 'pace', outcome: 'skipped', atMs: T0 + 20_000 })
    s4 = appendFeedbackEvent(s4, { cueType: 'pace', outcome: 'skipped', atMs: T0 + 20_001 })
    const p4 = runCoachDreamingPass(s4, T0 + 20_002)
    const lines = activeCoachingRuleLines(p4.next)
    expect(lines[0]).toContain('"risk"')
    expect(lines[1]).toContain('"pace"')
  })
})
