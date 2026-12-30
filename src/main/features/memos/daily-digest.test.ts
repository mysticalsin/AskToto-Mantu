import { describe, expect, it } from 'vitest'
import { buildDailyDigest, meetingsOfDay } from './daily-digest'

describe('daily-digest', () => {
  it('groups meetings, voice memos, and dictations chronologically into 15-minute blocks with word counts and markdown', () => {
    const digest = buildDailyDigest({
      date: '2026-12-08',
      meetings: [
        {
          id: 'mtg-1',
          title: 'Q4 SteerCo',
          timestamp: '2026-12-08T09:05:00',
          text: 'Reviewed budget and approved milestone one for January.',
          durationSec: 1800
        },
        {
          id: 'mtg-prev-day',
          title: 'Yesterday Call',
          timestamp: '2026-12-07T15:00:00',
          text: 'Should not appear in today digest.'
        }
      ],
      memos: [
        {
          id: 'memo-1',
          title: 'Quick reminder',
          createdAt: '2026-12-08T09:12:00',
          durationSec: 15,
          transcript: 'Send updated slides to Claire after lunch.',
          source: 'desktop',
          tags: ['slides']
        }
      ],
      dictations: [
        {
          id: 'dict-1',
          title: 'Email draft',
          timestamp: '2026-12-08T11:34:00',
          text: 'Thanks for the productive session today.'
        }
      ]
    })

    expect(digest.date).toBe('2026-12-08')
    expect(digest.meetingCount).toBe(1)
    expect(digest.memoCount).toBe(1)
    expect(digest.dictationCount).toBe(1)
    expect(digest.totalWords).toBe(8 + 7 + 6)

    // 09:05 and 09:12 merge into the 09:00 - 09:15 block; 11:34 sits in 11:30 - 11:45
    expect(digest.blocks).toHaveLength(2)
    expect(digest.blocks[0].slotStart).toBe('09:00')
    expect(digest.blocks[0].slotEnd).toBe('09:15')
    expect(digest.blocks[0].entries.map((e) => e.id)).toEqual(['mtg-1', 'memo-1'])
    expect(digest.blocks[0].wordCount).toBe(15)

    expect(digest.blocks[1].slotStart).toBe('11:30')
    expect(digest.blocks[1].slotEnd).toBe('11:45')
    expect(digest.blocks[1].entries.map((e) => e.id)).toEqual(['dict-1'])

    expect(digest.markdown).toContain('# Daily Digest (2026-12-08)')
    expect(digest.markdown).toContain('## 09:00 - 09:15 (15 words)')
    expect(digest.markdown).toContain('[Meeting] Q4 SteerCo')
    expect(digest.markdown).toContain('[Voice Memo] Quick reminder')
    expect(digest.markdown).toContain('[Dictation] Email draft')
  })

  it('produces a clean empty digest when there is no activity for the requested date', () => {
    const empty = buildDailyDigest({ date: '2026-12-08' })
    expect(empty.blocks).toEqual([])
    expect(empty.totalWords).toBe(0)
    expect(empty.markdown).toContain('No captured activity for this day.')
  })
})

describe('the saved meetings of one day', () => {
  const day = '2026-03-02'
  const row = (file: string, date: string) => ({ file, title: file, date })
  // 80 saved meetings, newest first. Three are of the asked day, one of them older than the 60 newest.
  const rows = Array.from({ length: 80 }, (_, i) =>
    row(`m${i}.md`, [1, 2, 70].includes(i) ? `${day}T10:00:00` : '2026-03-09T10:00:00')
  )
  const said = '## Full transcript\n\n**[10:00:00] You:** we will send the plan\n'

  it('opens only the files of that day, however old, and counts their words', async () => {
    const opened: string[] = []
    const meetings = await meetingsOfDay(day, rows, async (files) => {
      opened.push(...files)
      return files.map(() => ({ text: said }))
    })
    expect(opened).toEqual(['m1.md', 'm2.md', 'm70.md'])
    expect(buildDailyDigest({ date: day, meetings }).totalWords).toBe(15)
    expect(JSON.stringify(meetings)).not.toContain('send the plan')
  })

  it('never says 0 words for a meeting it could not read', async () => {
    const meetings = await meetingsOfDay(day, rows, async (files) =>
      files.map((file) => ({ text: file === 'm2.md' ? '' : said }))
    )
    const digest = buildDailyDigest({ date: day, meetings })
    expect(digest.markdown).toContain('Words: at least 10')
    expect(digest.markdown).toContain('m2.md (words not read)')
    expect(digest.markdown).not.toContain('(0 words')
    const none = buildDailyDigest({ date: day, meetings: await meetingsOfDay(day, rows, async () => []) })
    expect(none.markdown).toContain('Words: not read')
    expect(none.markdown).not.toContain('0 words')
  })
})
