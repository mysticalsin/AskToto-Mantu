import { describe, expect, it } from 'vitest'
import type { SaveMeeting, TranscriptLine } from '@shared/ipc'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { readLegacyTranscript } from './legacy-transcript'
import { formatTranscript } from './transcript-format'

/** Local wall-clock offset, the same fields the saved HH:MM:SS clock is drawn from. */
function wallOffset(t: number): number {
  const date = new Date(t)
  return date.getHours() * 3_600_000 + date.getMinutes() * 60_000 + date.getSeconds() * 1_000 + date.getMilliseconds()
}

const started = new Date(2026, 7, 1, 12, 34, 56, 0).getTime()

function saved(lines: TranscriptLine[]): string {
  const meeting: SaveMeeting = { title: 'Offset order', mode: 'meeting', startedAt: started, lines, recap: '' }
  return buildMeetingSaveDocument({
    meeting,
    title: meeting.title,
    mode: meeting.mode,
    started,
    durationMin: 1,
    participants: ['You', 'Them'],
    tags: [],
    summaryOnly: false,
    transcript: formatTranscript(lines)
  })
}

describe('offsets inside one second', () => {
  it('sorts restored times by the offset inside the second, not by file order', () => {
    // 900, 100 and 400 share 12:34:56. 1_050 is 12:34:57.050, so its smaller
    // millisecond must not sort ahead of the earlier second.
    const lines: TranscriptLine[] = [
      { speaker: 'you', text: 'third', t: started + 900 },
      { speaker: 'them', text: 'first', t: started + 100 },
      { speaker: 'you', text: 'second', t: started + 400 },
      { speaker: 'them', text: 'next second', t: started + 1_050 }
    ]
    const ordered = [...readLegacyTranscript(saved(lines), started)].sort((a, b) => a.t - b.t)
    expect(ordered.map((line) => line.text)).toEqual(['first', 'second', 'third', 'next second'])
    expect(ordered.map((line) => line.t)).toEqual([started + 100, started + 400, started + 900, started + 1_050])
    expect(saved(lines)).toContain(`offset_ms: [${lines.map((line) => wallOffset(line.t)).join(',')}]`)
  })

  it('does not write an offset array when a timestamp is not a finite time', () => {
    const lines: TranscriptLine[] = [
      { speaker: 'you', text: 'kept', t: started },
      { speaker: 'them', text: 'not a time', t: Number.NaN }
    ]
    const doc = saved(lines)
    const frontmatter = doc.slice(0, doc.indexOf('\n---\n', 4))
    expect(doc).toContain('kept')
    expect(frontmatter).not.toContain('offset_ms:')
    expect(frontmatter).not.toContain('NaN')
  })

  it('leaves a whole-second meeting without an offset field', () => {
    const lines: TranscriptLine[] = [
      { speaker: 'you', text: 'on the second', t: started },
      { speaker: 'them', text: 'one second later', t: started + 1_000 }
    ]
    expect(saved(lines)).not.toContain('offset_ms:')
  })

  it('does not apply an offset whose second does not match the clock', () => {
    const text = [
      '---',
      'offset_ms: [100, 800]',
      '---',
      '## Full transcript',
      '',
      '**[12:34:56] You:** stays',
      '',
      '**[12:34:57] Them:** also stays',
      ''
    ].join('\n')
    const read = readLegacyTranscript(text, started)
    expect(read.map((line) => line.t % 1000)).toEqual([0, 0])
    expect(read[1].t - read[0].t).toBe(1_000)
  })
})
