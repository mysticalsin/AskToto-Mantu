import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILT_IN_RECAP_TEMPLATES } from './recap-templates'
import { readMeetingFields } from './meeting-document'
import {
  appendMeetingContinuation,
  appendScratchpadNotes,
  buildFusedRecapPromptInput,
  continueMeetingFile,
  saveScratchpadToMeetingFile
} from './meeting-continuation'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

const SAMPLE_MEETING = [
  '---',
  'title: "Q4 Platform SteerCo"',
  'date: 2026-12-08',
  'duration_min: 25',
  'mode: "meeting"',
  '---',
  '',
  '## Full transcript',
  '[00:01] Tony: Let us review the Q4 rollout timeline.',
  '[00:05] Claire: Audio dropped briefly, reconnecting now.'
].join('\n')

describe('meeting-continuation', () => {
  it('preserves frontmatter, increments duration and segment count, and appends divider + scratchpad + transcript', () => {
    const res = appendMeetingContinuation(SAMPLE_MEETING, {
      transcript: '[00:00] Claire: Back on the line. Approved for Jan 15.',
      scratchpadNotes: ['Confirm Jan 15 go-live date', '- Send sign-off email'],
      durationMin: 12,
      continuedAt: '2026-12-08T14:30:00.000Z'
    })

    expect(res.segmentNumber).toBe(2)
    expect(res.totalDurationMin).toBe(37)

    const fields = readMeetingFields(res.document)
    expect(fields.title).toBe('Q4 Platform SteerCo')
    expect(fields.date).toBe('2026-12-08')
    expect(fields.duration_min).toBe('37')
    expect(fields.continued_count).toBe('1')

    expect(res.document).toContain('## Continuation (Segment 2 - 2026-12-08 14:30 UTC)')
    expect(res.document).toContain('### Scratchpad Notes')
    expect(res.document).toContain('- Confirm Jan 15 go-live date')
    expect(res.document).toContain('- Send sign-off email')
    expect(res.document).toContain('Back on the line. Approved for Jan 15.')
  })

  it('appends scratchpad bullets without clobbering existing transcript or duplicating headings', () => {
    const once = appendScratchpadNotes(
      SAMPLE_MEETING,
      ['Budget locked at 120k'],
      '2026-12-08T14:10:00.000Z'
    )
    const twice = appendScratchpadNotes(
      once,
      ['Security review Friday'],
      '2026-12-08T14:15:00.000Z'
    )

    expect(twice.match(/## Scratchpad Notes/g)?.length).toBe(1)
    expect(twice).toContain('- Budget locked at 120k')
    expect(twice).toContain('- Security review Friday')
    expect(twice).toContain('## Full transcript')
    expect(readMeetingFields(twice).title).toBe('Q4 Platform SteerCo')
  })

  it('builds a fused recap prompt combining segments, scratchpad notes, and optional template', () => {
    const continued = appendMeetingContinuation(SAMPLE_MEETING, {
      transcript: '[00:02] Tony: Agreed on milestones.',
      scratchpadNotes: ['Executive sign-off required'],
      durationMin: 10,
      continuedAt: '2026-12-08T15:00:00.000Z'
    })

    const steerco = BUILT_IN_RECAP_TEMPLATES.find((t) => t.id === 'steerco')
    const fused = buildFusedRecapPromptInput(continued.document, steerco)

    expect(fused.title).toBe('Q4 Platform SteerCo')
    expect(fused.segmentCount).toBe(2)
    expect(fused.scratchpadBullets).toEqual(['Executive sign-off required'])
    expect(fused.promptText).toContain('Template: SteerCo')
    expect(fused.promptText).toContain('Executive sign-off required')
    expect(fused.promptText).toContain('Agreed on milestones.')
  })

  it('persists continuation and scratchpad updates to disk via fs/promises', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'metis-cont-'))
    tempDirs.push(dir)
    const meetingPath = join(dir, 'meeting.md')
    await writeFile(meetingPath, SAMPLE_MEETING, 'utf8')

    await saveScratchpadToMeetingFile(meetingPath, ['Ask about SLA penalty'], '2026-12-08T14:05:00.000Z')
    const cont = await continueMeetingFile(meetingPath, {
      transcript: '[00:01] Claire: SLA capped at 5 percent.',
      durationMin: 8,
      continuedAt: '2026-12-08T14:40:00.000Z'
    })

    expect(cont.segmentNumber).toBe(2)
    const onDisk = await readFile(meetingPath, 'utf8')
    expect(onDisk).toContain('- Ask about SLA penalty')
    expect(onDisk).toContain('SLA capped at 5 percent.')
  })
})
