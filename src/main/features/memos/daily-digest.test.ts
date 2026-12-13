import { describe, expect, it } from 'vitest'
import { buildDailyDigest } from './daily-digest'

describe('daily-digest', () => {
  it('groups meetings, voice memos, and dictations chronologically into 15-minute blocks with word counts and markdown', () => {
    const digest = buildDailyDigest({
      date: '2026-12-08',
      meetings: [
        {
          id: 'mtg-1',
          title: 'Q4 SteerCo',
          timestamp: '2026-12-08T09:05:00Z',
          text: 'Reviewed budget and approved milestone one for January.',
          durationSec: 1800
        },
        {
          id: 'mtg-prev-day',
          title: 'Yesterday Call',
          timestamp: '2026-12-07T15:00:00Z',
          text: 'Should not appear in today digest.'
        }
      ],
      memos: [
        {
          id: 'memo-1',
          title: 'Quick reminder',
          createdAt: '2026-12-08T09:12:00Z',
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
          timestamp: '2026-12-08T11:34:00Z',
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
