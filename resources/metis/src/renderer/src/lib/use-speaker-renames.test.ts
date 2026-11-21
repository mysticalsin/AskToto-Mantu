import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent } from '../test-helpers/hook-runtime'
import { labelCommittedLine } from './meeting-journal-seam'
import { liveSpeakerLines } from './speaker-rename-bridge'
import { useSpeakerRenames } from './use-speaker-renames'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('./meeting-journal-seam', () => ({ labelCommittedLine: vi.fn() }))

const them = (t: number, name: string, extra: Partial<TranscriptLine> = {}): TranscriptLine => ({
  speaker: 'them',
  text: `line ${t}`,
  t,
  name,
  ...extra
})

function mountLive(lines: TranscriptLine[], startedAt: number | undefined = 1_700_000_000_000) {
  const linesRef = { current: lines }
  const startedAtRef = { current: startedAt }
  const setLines = vi.fn((next: TranscriptLine[]) => void (linesRef.current = next))
  const m = mountComponent((_props: Record<string, never>) => {
    useSpeakerRenames(linesRef as never, setLines as never, startedAtRef as never)
    return null
  }, {})
  return { m, linesRef, startedAtRef, setLines }
}

afterEach(() => vi.clearAllMocks())

describe('renaming speakers in the live transcript', () => {
  it('offers the live meeting as the scope while the transcript is mounted, and withdraws it on unmount', () => {
    const { m, startedAtRef } = mountLive([])
    expect(liveSpeakerLines.scope()).toEqual({ kind: 'live', startedAt: 1_700_000_000_000 })
    startedAtRef.current = undefined
    expect(liveSpeakerLines.scope()).toBeNull()
    m.unmount()
    expect(liveSpeakerLines.scope()).toBeNull()
  })

  it('renames the lines, clears the guess mark and tells main about each changed line', () => {
    const lines = [them(1, 'Speaker 2', { unsure: true }), them(2, 'Speaker 1'), them(3, 'Speaker 2')]
    const { m, linesRef, setLines } = mountLive(lines)
    liveSpeakerLines.rename('Speaker 2', 'Jane Doe')

    expect(linesRef.current.map((l) => l.name)).toEqual(['Jane Doe', 'Speaker 1', 'Jane Doe'])
    expect(linesRef.current[0].unsure).toBeUndefined()
    expect(setLines).toHaveBeenCalledOnce()
    expect(vi.mocked(labelCommittedLine).mock.calls.map(([startedAt, line]) => [startedAt, line.t])).toEqual([
      [1_700_000_000_000, 1],
      [1_700_000_000_000, 3]
    ])
    m.unmount()
  })

  it('This is me moves the lines by the relabel and tells main about each changed line', () => {
    const you = (t: number, name?: string): TranscriptLine => ({ speaker: 'you', text: `mine ${t}`, t, ...(name ? { name } : {}) })
    const lines = [you(1), you(2, 'Speaker 2'), them(3, 'Speaker 1')]
    const { m, linesRef, setLines } = mountLive(lines)
    liveSpeakerLines.relabel({ 'Speaker 2': 'Tony', '': 'Speaker 3', Tony: 'Speaker 3' })

    expect(linesRef.current.map((l) => l.name)).toEqual(['Speaker 3', 'Tony', 'Speaker 1'])
    expect(setLines).toHaveBeenCalledOnce()
    expect(vi.mocked(labelCommittedLine).mock.calls.map(([startedAt, line]) => [startedAt, line.t])).toEqual([
      [1_700_000_000_000, 1],
      [1_700_000_000_000, 2]
    ])
    m.unmount()
  })

  it('does nothing when no line carries the name', () => {
    const { m, setLines } = mountLive([them(1, 'Speaker 1')])
    liveSpeakerLines.rename('Speaker 9', 'Jane Doe')
    expect(setLines).not.toHaveBeenCalled()
    expect(labelCommittedLine).not.toHaveBeenCalled()
    m.unmount()
  })

  it('ignores a rename once unmounted', () => {
    const { m, setLines } = mountLive([them(1, 'Speaker 2')])
    m.unmount()
    liveSpeakerLines.rename('Speaker 2', 'Jane Doe')
    expect(setLines).not.toHaveBeenCalled()
  })
})
