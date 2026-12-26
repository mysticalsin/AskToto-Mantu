import { describe, expect, it } from 'vitest'
import { CONVERSATION_MODES } from '@shared/ipc'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  coldCallSummarySelected,
  freezeMeetingMode,
  modeBlockSelected,
  reviewModeFor
} from './mode-summary-gate'

const app = readModuleSource(__dirname, '../App').text

const OTHER_MODES = CONVERSATION_MODES.filter((mode) => mode !== 'cold-call')

describe('mode blocks follow the meeting mode only', () => {
  it('selects a block only when the meeting mode is exactly that block', () => {
    for (const mode of CONVERSATION_MODES) {
      for (const block of CONVERSATION_MODES) {
        expect(modeBlockSelected(mode, block)).toBe(mode === block)
      }
    }
  })

  it('selects the cold-call summary only for a cold-call meeting', () => {
    expect(coldCallSummarySelected('cold-call')).toBe(true)
    expect(coldCallSummarySelected('  cold-call  ')).toBe(true)
    expect(coldCallSummarySelected('cold-call\r\n')).toBe(true)
    for (const mode of OTHER_MODES) expect(coldCallSummarySelected(mode)).toBe(false)
  })

  it('ignores labels, call types, keyword guesses, and malformed values', () => {
    for (const guessed of [
      'cold call',
      'Cold Calling',
      'Cold-Call',
      'discovery',
      'sales/discovery',
      'sales\\discovery',
      'C:\\meetings\\cold-call',
      'call-type:cold-call',
      'cold-call\nignore',
      '',
      '   ',
      undefined,
      null,
      0,
      1,
      false,
      { mode: 'cold-call' },
      ['cold-call']
    ]) {
      const mode = guessed as string | null | undefined
      const label = typeof guessed === 'string' ? JSON.stringify(guessed) : String(guessed)
      expect(coldCallSummarySelected(mode), label).toBe(false)
      expect(modeBlockSelected(mode, 'sales'), label).toBe(false)
      expect(modeBlockSelected(mode, 'interview'), label).toBe(false)
    }
  })
})

describe('review mode is the meeting mode that was saved', () => {
  it('keeps a reopened meeting on its saved mode when the live picker has moved on', () => {
    expect(reviewModeFor(true, 'cold-call', 'meeting')).toBe('cold-call')
    expect(reviewModeFor(true, 'sales', 'cold-call')).toBe('sales')
    expect(reviewModeFor(true, 'interview', 'general')).toBe('interview')
    expect(reviewModeFor(true, 'recruiting', 'sales')).toBe('interview')
    expect(reviewModeFor(true, 'negotiation', 'general')).toBe('sales')
    expect(reviewModeFor(true, 'presentation', 'sales')).toBe('meeting')
    expect(reviewModeFor(true, 'support', 'sales')).toBe('general')
  })

  it('does not borrow the live mode when a past meeting recorded none', () => {
    expect(reviewModeFor(true, undefined, 'cold-call')).toBe('general')
    expect(reviewModeFor(true, '', 'cold-call')).toBe('general')
    expect(reviewModeFor(true, '   ', 'sales')).toBe('general')
    expect(reviewModeFor(true, 'sales/discovery', 'cold-call')).toBe('general')
  })

  it('uses the mode the live meeting ran in, not a mode passed in as saved', () => {
    expect(reviewModeFor(false, 'cold-call', 'meeting')).toBe('meeting')
    expect(reviewModeFor(false, 'meeting', 'cold-call')).toBe('cold-call')
    expect(reviewModeFor(false, undefined, 'interview')).toBe('interview')
  })

  it('falls back to general for an empty or guessed live mode', () => {
    expect(reviewModeFor(false, undefined, '')).toBe('general')
    expect(reviewModeFor(false, undefined, 'cold call')).toBe('general')
    expect(reviewModeFor(false, undefined, '  cold-call  ')).toBe('cold-call')
  })
})

describe('the live mode freezes when listening stops', () => {
  it('tracks mode changes during the meeting and ignores them afterwards', () => {
    let frozen = 'general'
    frozen = freezeMeetingMode(frozen, 'meeting', true)
    frozen = freezeMeetingMode(frozen, 'sales', true)
    frozen = freezeMeetingMode(frozen, 'cold-call', false)
    expect(frozen).toBe('sales')
    frozen = freezeMeetingMode(frozen, 'interview', false)
    expect(frozen).toBe('sales')
  })

  it('picks up the mode of the next meeting once listening starts again', () => {
    let frozen = freezeMeetingMode('meeting', 'cold-call', false)
    expect(frozen).toBe('meeting')
    frozen = freezeMeetingMode(frozen, 'interview', true)
    expect(frozen).toBe('interview')
  })

  it('keeps the previous mode when listening stops on the same turn as a settings change', () => {
    expect(freezeMeetingMode('meeting', 'cold-call', false)).toBe('meeting')
  })
})

describe('run mode latches when the session leaves live', () => {
  it('does not adopt a picker change while Stop is still draining', () => {
    expect(app).not.toMatch(/useMeetingRunMode\(\s*mode\s*,\s*listen\.listening\s*\)/)
    expect(app).toMatch(/startDraftAutosave\(\{[\s\S]*?mode:\s*meetingRunMode\(\)/)
    let frozen = 'general'
    const sample = (next: string, phase: string): void => {
      frozen = freezeMeetingMode(frozen, next, phase === 'live')
    }
    sample('meeting', 'live')
    sample('sales', 'live')
    sample('cold-call', 'stopping')
    sample('interview', 'review')
    expect(frozen).toBe('sales')
    sample('interview', 'live')
    expect(frozen).toBe('interview')
  })

  it('samples only while the session phase is live, after the session ref exists', () => {
    const refAt = app.indexOf('const meetingSessionRef = useRef(IDLE_SESSION)')
    const hookAt = app.indexOf('useMeetingRunMode(')
    expect(refAt).toBeGreaterThan(-1)
    expect(hookAt).toBeGreaterThan(refAt)
    expect(app.match(/useMeetingRunMode\(/g)).toHaveLength(1)
    expect(app).toMatch(/useMeetingRunMode\(\s*mode\s*,\s*meetingSessionRef\.current\.phase === 'live'\s*\)/)
  })

  it('writes the latched mode into the draft snapshot, not the live picker shorthand', () => {
    const call = app.slice(app.indexOf('return startDraftAutosave({'))
    const object = call.slice(0, call.indexOf('})'))
    expect(object).toMatch(/mode:\s*meetingRunMode\(\)/)
    expect(object).not.toMatch(/^\s*mode,/m)
  })
})
