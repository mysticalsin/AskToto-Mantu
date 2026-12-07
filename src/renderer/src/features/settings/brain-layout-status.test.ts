import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrainStructureView } from '@shared/brain-structure'
import {
  brainLineAfterAction,
  brainLineAfterRead,
  brainLineAfterReadFailure,
  brainPollCurrent,
  layoutRemember,
  layoutSnapshot,
  shouldApplyBrainStatus
} from './brain-layout-status'

const failure = (line: string): BrainStructureView => ({ ok: false, line, items: [], progress: '' })

const initialLayout = { line: 'Organized', ok: true, busy: false }

describe('brain layout status line', () => {
  beforeEach(() => {
    layoutRemember(initialLayout)
  })
  afterEach(() => {
    layoutRemember(initialLayout)
  })

  it('keeps a failed restore line and never calls it Organized', () => {
    const next = brainLineAfterAction('restore', failure('Could not restore the previous layout.'))
    expect(next.ok).toBe(false)
    expect(next.line).toBe('Could not restore the previous layout.')
    expect(next.line).not.toBe('Organized')
  })

  it('says the layout may be incomplete when the action rejects or the view is empty', () => {
    expect(brainLineAfterAction('restore', undefined).line).toBe(
      'Could not restore the previous layout. The layout may be incomplete.'
    )
    expect(brainLineAfterAction('reorganize', null).line).toBe(
      'Could not reorganize the brain. The layout may be incomplete.'
    )
    expect(brainLineAfterAction('restore', failure('   ')).line).toContain('The layout may be incomplete.')
    expect(brainLineAfterAction('restore', undefined).ok).toBe(false)
  })

  it('uses a settled success line', () => {
    const next = brainLineAfterAction('restore', { ok: true, line: 'Organized', items: ['a'], progress: '' })
    expect(next).toEqual({ ok: true, line: 'Organized', items: ['a'] })
  })

  it('drops a status poll that was sent before the action settled', () => {
    expect(brainPollCurrent(0, 0)).toBe(true)
    expect(brainPollCurrent(0, 1)).toBe(false)
    expect(brainPollCurrent(2, 2)).toBe(true)
  })

  it('does not replace an in-flight action with Organized', () => {
    const healthy: BrainStructureView = { ok: true, line: 'Organized', items: [], progress: '' }
    expect(shouldApplyBrainStatus(healthy, true)).toBe(false)
    expect(shouldApplyBrainStatus(healthy, false)).toBe(true)
    const progress: BrainStructureView = {
      ok: true,
      line: 'Restoring the previous layout.',
      items: [],
      progress: 'Restoring the previous layout.'
    }
    expect(shouldApplyBrainStatus(progress, true)).toBe(true)
    expect(shouldApplyBrainStatus(failure('Could not restore the previous layout.'), true)).toBe(true)
    const health: BrainStructureView = { ok: true, line: '2 items need a look', items: ['a'], progress: '' }
    expect(shouldApplyBrainStatus(health, true)).toBe(false)
    expect(shouldApplyBrainStatus(health, false)).toBe(true)
  })

  it('surfaces a status read failure and drops malformed items', () => {
    expect(brainLineAfterReadFailure()).toEqual({
      ok: false,
      line: 'Could not read the brain status.',
      items: []
    })
    const dirty: BrainStructureView = {
      ok: true,
      line: '  2 items need a look  ',
      items: ['ok', 'has\nnewline', '', '   ', 4 as unknown as string],
      progress: ''
    }
    const next = brainLineAfterRead(dirty)
    expect(next.line).toBe('2 items need a look')
    expect(next.items).toEqual(['ok', 'has newline'])
    expect(next.items.some((item) => item.includes('\n'))).toBe(false)
  })

  it('does not turn a failed status read with a blank line into Organized', () => {
    expect(brainLineAfterRead(failure('')).line).toBe('Could not read the brain status.')
    expect(brainLineAfterRead(failure('')).ok).toBe(false)
    expect(brainLineAfterRead(failure('Organized')).line).toBe('Could not read the brain status.')
    expect(brainLineAfterAction('restore', failure('Organized')).line).toContain('The layout may be incomplete.')
    expect(brainLineAfterAction('restore', failure('Organized')).line).not.toBe('Organized')
    expect(brainLineAfterRead({ ok: true, line: '', items: [], progress: '' }).line).toBe('Organized')
  })

  it('remembers a layout snap and returns a copy', () => {
    expect(layoutSnapshot()).toEqual(initialLayout)
    layoutRemember({ line: 'Reorganizing the brain.', ok: true, busy: true })
    const first = layoutSnapshot()
    const second = layoutSnapshot()
    expect(first).toEqual({ line: 'Reorganizing the brain.', ok: true, busy: true })
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    first.line = 'changed'
    first.busy = false
    expect(layoutSnapshot().line).toBe('Reorganizing the brain.')
    expect(layoutSnapshot().busy).toBe(true)
    const stored = { line: 'Could not restore the previous layout.', ok: false, busy: false }
    layoutRemember(stored)
    stored.line = 'Organized'
    stored.ok = true
    stored.busy = true
    const snap = layoutSnapshot()
    expect(snap.line).toBe('Could not restore the previous layout.')
    expect(snap.ok).toBe(false)
    expect(snap.busy).toBe(false)
    expect(snap).not.toBe(stored)
  })
})
