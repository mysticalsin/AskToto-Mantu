import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { refineSavedSpeakerLabels, type SpeakerRefineDeps } from './speaker-refine'

const saved: TranscriptLine[] = [
  { speaker: 'them', text: 'a', t: 1, name: 'Speaker 3', unsure: true },
  { speaker: 'them', text: 'b', t: 2, name: 'Speaker 2' },
  { speaker: 'them', text: 'c', t: 3, name: 'Jane Doe' },
  { speaker: 'you', text: 'd', t: 4, name: 'Tony' },
  { speaker: 'them', text: 'e', t: 5 }
]

function depsFor(lines: TranscriptLine[] | null) {
  const write = vi.fn(async (_file: string, _lines: TranscriptLine[]) => ({ ok: true }))
  const audit = vi.fn()
  const deps: SpeakerRefineDeps = {
    // Like the real lane: the lines are read, the transform decides, and only what it returns is written.
    update: vi.fn(async (file, transform) => {
      if (!lines) return { ok: false }
      const next = transform(lines)
      return next ? write(file, next) : { ok: true }
    }),
    audit
  }
  return { deps, write, audit }
}

describe('refineSavedSpeakerLabels', () => {
  it('moves absorbed labels to the survivor, keeps person names and operator lines, and counts the lines', async () => {
    const { deps, write, audit } = depsFor(saved)
    const result = await refineSavedSpeakerLabels(deps, 'meeting.md', new Map([['Speaker 3', 'Speaker 1']]))
    expect(result).toEqual({ ok: true, relabelled: 1 })
    expect(write).toHaveBeenCalledTimes(1)
    const [file, written] = write.mock.calls[0]
    expect(file).toBe('meeting.md')
    expect(written.map((l) => l.name)).toEqual(['Speaker 1', 'Speaker 2', 'Jane Doe', 'Tony', undefined])
    expect(written[0].unsure).toBe(true)
    expect(audit).toHaveBeenCalledWith('transcript.speakers_refined', { relabelled: 1 })
  })

  it('never rewrites an operator line, whatever its name', async () => {
    const lines: TranscriptLine[] = [{ speaker: 'you', text: 'd', t: 4, name: 'Speaker 3' }]
    const { deps, write } = depsFor(lines)
    await expect(refineSavedSpeakerLabels(deps, 'meeting.md', new Map([['Speaker 3', 'Speaker 1']]))).resolves.toEqual({
      ok: true,
      relabelled: 0
    })
    expect(write).not.toHaveBeenCalled()
  })

  it('does not write when nothing changes, and does not even read for an empty map', async () => {
    const { deps, write, audit } = depsFor(saved)
    await expect(refineSavedSpeakerLabels(deps, 'meeting.md', new Map([['Speaker 9', 'Speaker 1']]))).resolves.toEqual({
      ok: true,
      relabelled: 0
    })
    await expect(refineSavedSpeakerLabels(deps, 'meeting.md', new Map())).resolves.toEqual({ ok: true, relabelled: 0 })
    expect(write).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
    expect(deps.update).toHaveBeenCalledTimes(1)
  })

  it('answers not ok and never writes when the meeting cannot be read', async () => {
    const { deps, write } = depsFor(null)
    await expect(refineSavedSpeakerLabels(deps, 'meeting.md', new Map([['Speaker 3', 'Speaker 1']]))).resolves.toEqual({
      ok: false,
      relabelled: 0
    })
    expect(write).not.toHaveBeenCalled()
  })

  it('reports a failed write as not ok without auditing it', async () => {
    const { deps, write, audit } = depsFor(saved)
    write.mockImplementation(async () => ({ ok: false, error: 'disk full' }))
    await expect(refineSavedSpeakerLabels(deps, 'meeting.md', new Map([['Speaker 3', 'Speaker 1']]))).resolves.toEqual({
      ok: false,
      relabelled: 0
    })
    expect(audit).not.toHaveBeenCalled()
  })
})
