import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { applySpeakerRelabel, applySpeakerRename, attachSpeakerLabel, withoutLineAt } from './listen-speaker-lines'

const them = (t: number, name?: string, extra: Partial<TranscriptLine> = {}): TranscriptLine => ({
  speaker: 'them',
  text: `line ${t}`,
  t,
  ...(name ? { name } : {}),
  ...extra
})
const you = (t: number): TranscriptLine => ({ speaker: 'you', text: `mine ${t}`, t })

describe('attachSpeakerLabel', () => {
  it('sets the name and the unsure mark on the them line at t', () => {
    const lines = [them(1), them(2), you(3)]
    const { lines: next, index } = attachSpeakerLabel(lines, 2, { name: 'Speaker 2', unsure: true })
    expect(index).toBe(1)
    expect(next[1]).toEqual({ speaker: 'them', text: 'line 2', t: 2, name: 'Speaker 2', unsure: true })
    expect(next[0]).toBe(lines[0])
    expect(lines[1].name).toBeUndefined() // the input is not mutated
  })

  it('drops an earlier unsure mark when the new label is confident', () => {
    const { lines } = attachSpeakerLabel([them(1, 'Speaker 2', { unsure: true })], 1, { name: 'Speaker 2' })
    expect(lines[0]).toEqual({ speaker: 'them', text: 'line 1', t: 1, name: 'Speaker 2' })
  })

  it('upgrades a session label but never overwrites a confirmed person name', () => {
    const upgraded = attachSpeakerLabel([them(1, 'Speaker 1')], 1, { name: 'Jane Doe' })
    expect(upgraded.lines[0].name).toBe('Jane Doe')
    const confirmed = [them(1, 'Alice Johnson')]
    const refused = attachSpeakerLabel(confirmed, 1, { name: 'Speaker 2', unsure: true })
    expect(refused.lines).toBe(confirmed)
    expect(refused.index).toBe(-1)
  })

  it('returns the same array when nothing changes or there is no such line', () => {
    const lines = [them(1, 'Speaker 2', { unsure: true }), you(2)]
    expect(attachSpeakerLabel(lines, 1, { name: 'Speaker 2', unsure: true }).lines).toBe(lines)
    expect(attachSpeakerLabel(lines, 99, { name: 'Speaker 2' })).toEqual({ lines, index: -1 })
    expect(attachSpeakerLabel(lines, 2, { name: 'Speaker 2' }).lines).toBe(lines) // an operator line
    expect(attachSpeakerLabel([them(1)], 1, {}).lines).toHaveLength(1)
  })
})

describe('applySpeakerRelabel', () => {
  it('renames only them lines whose name is an absorbed label, keeping the unsure mark', () => {
    const lines = [them(1, 'Speaker 3', { unsure: true }), them(2, 'Speaker 2'), them(3, 'Jane Doe'), them(4)]
    const next = applySpeakerRelabel(lines, { 'Speaker 3': 'Speaker 1' })
    expect(next[0]).toEqual({ speaker: 'them', text: 'line 1', t: 1, name: 'Speaker 1', unsure: true })
    expect(next[1]).toBe(lines[1])
    expect(next[2]).toBe(lines[2])
    expect(next[3]).toBe(lines[3])
  })

  it('leaves you lines alone even when they carry an absorbed label', () => {
    const lines: TranscriptLine[] = [{ ...you(1), name: 'Speaker 3' }]
    expect(applySpeakerRelabel(lines, { 'Speaker 3': 'Speaker 1' })).toBe(lines)
  })

  it('returns the same array for an empty map or when no line matches', () => {
    const lines = [them(1, 'Speaker 2')]
    expect(applySpeakerRelabel(lines, {})).toBe(lines)
    expect(applySpeakerRelabel(lines, { 'Speaker 3': 'Speaker 1' })).toBe(lines)
  })
})

describe('applySpeakerRename', () => {
  it('renames the them lines named from and clears their not-sure mark', () => {
    const lines = [them(1, 'Speaker 2', { unsure: true }), them(2, 'Speaker 2'), them(3, 'Speaker 1'), you(4)]
    const next = applySpeakerRename(lines, 'Speaker 2', 'Jane Doe')
    expect(next[0]).toEqual({ speaker: 'them', text: 'line 1', t: 1, name: 'Jane Doe' })
    expect(next[1]).toEqual({ speaker: 'them', text: 'line 2', t: 2, name: 'Jane Doe' })
    expect(next[2]).toBe(lines[2])
    expect(next[3]).toBe(lines[3])
    expect(lines[0].name).toBe('Speaker 2') // the input is not mutated
  })

  it('never touches an operator line, whatever its name', () => {
    const lines: TranscriptLine[] = [{ ...you(1), name: 'Speaker 2' }]
    expect(applySpeakerRename(lines, 'Speaker 2', 'Jane Doe')).toBe(lines)
  })

  it('returns the same array when no line matches or the name is unchanged', () => {
    const lines = [them(1, 'Speaker 1'), them(2)]
    expect(applySpeakerRename(lines, 'Speaker 2', 'Jane Doe')).toBe(lines)
    expect(applySpeakerRename(lines, 'Speaker 1', 'Speaker 1')).toBe(lines)
  })
})

describe('withoutLineAt', () => {
  it('removes the line committed at t and keeps the rest in order', () => {
    expect(withoutLineAt([them(1), them(2), you(3)], 2).map((l) => l.t)).toEqual([1, 3])
  })
})
