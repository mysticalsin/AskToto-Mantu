import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { getSettings, setSettings } from '../store'
import { exciseDeletedMeeting, extractionSlug, ingestExtraction } from './ingest'
import { readMeetingExtraction } from './store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')

const line = (clock: string, label: string, text: string) => `**[${clock}] ${label}:** ${text}`
const BODY = [
  line('10:00:00', 'You', 'What does your approval process look like?'),
  line('10:00:20', 'Them (Dana)', 'The price is too high and the CFO has the final say.'),
  line('10:00:40', 'You', 'We have forty features and an audit trail and many dashboards.'),
  line('10:01:10', 'Them (Dana)', 'Send the proposal by Friday please.'),
  line('10:01:20', 'You', 'I will send the proposal by Friday.')
].join('\n\n')
const doc = (fields: string) => `---\n${fields}\ndate: 2026-02-01\n---\n\n${BODY}`

const extraction = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    opportunity: {
      run: { status: 'complete', tier: 'full', windows_run: 1, windows_total: 1 },
      objections: [
        { objection: 'Price', category: 'price', quote: 'The price is too high', resolved: 'open' },
        { objection: 'Fabricated', quote: 'This was never said in the call', resolved: 'open' }
      ],
      next_steps: [
        {
          step: 'Send proposal',
          owner: 'you',
          date: 'Friday',
          agreed: true,
          quote: 'I will send the proposal by Friday'
        }
      ],
      do_differently: [
        {
          theme: 'objection_handling',
          moment: 'Feature dump',
          what_happened: 'Listed features',
          better_alternative: 'Ask what they compare against',
          why: 'Price is about value',
          quote: 'We have forty features and an audit trail and many dashboards'
        }
      ]
    }
  })

describe('opportunity data through the real ingest path (BRAIN-S3B)', () => {
  let userData: string
  let meetingsFolder: string
  let restore: () => void = () => {}

  beforeEach(() => {
    restore = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-opp-userdata-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-opp-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    setSettings({ meetingsFolder, publishBrainPages: false })
  })

  afterEach(async () => {
    try {
      await settleBrainWritesForTests()
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } finally {
      restore()
    }
  })

  async function ingest(file: string, md: string) {
    const path = join(meetingsFolder, file)
    writeFileSync(path, md, 'utf8')
    await ingestExtraction(getSettings(), extraction(), md, path, md)
    await settleBrainWritesForTests()
    return path
  }

  it('sales: stores the filtered block and the deterministic metrics on the meeting record', async () => {
    await ingest('sales.md', doc('mode: "sales"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('sales.md'))
    expect(stored?.opportunity?.objections.map((o) => o.objection)).toEqual(['Price'])
    expect(stored?.opportunity?.do_differently).toHaveLength(1)
    expect(stored?.call_metrics).toMatchObject({
      words_you: 25,
      next_step_agreed: true,
      next_step_dated: true,
      next_step_source: 'pass',
      questions_you: 1,
      open_questions_you: 1
    })
    expect(stored?.call_metrics?.talk_ratio_you).toBeGreaterThan(0.5)
  })

  it('recruiting never stores opportunity data or sales metrics', async () => {
    await ingest('interview.md', doc('mode: "interview"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('interview.md'))
    expect(stored?.call_type?.category).toBe('recruiting')
    expect(stored?.opportunity).toBeUndefined()
    expect(stored?.call_metrics).toBeUndefined()
  })

  it('internal calls hold no opportunity data', async () => {
    await ingest('standup.md', doc('mode: "meeting"\ncall_type: "internal/team_sync"'))
    const stored = readMeetingExtraction(getSettings(), extractionSlug('standup.md'))
    expect(stored?.opportunity).toBeUndefined()
    expect(stored?.call_metrics).toBeUndefined()
  })

  it('deleting the meeting removes its opportunity data with it (derived data lives only on the meeting record)', async () => {
    const path = await ingest('gone.md', doc('mode: "sales"'))
    expect(readMeetingExtraction(getSettings(), extractionSlug('gone.md'))?.opportunity).toBeDefined()
    rmSync(path)
    await exciseDeletedMeeting(getSettings(), 'gone.md')
    expect(readMeetingExtraction(getSettings(), extractionSlug('gone.md'))).toBeNull()
  })
})
