import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'

vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { addSuppressedForms } from './forget-suppress'
import { mergeExtraction } from './merge-extraction'
import { publishAll, wikiDir } from './publish'
import {
  brainDir,
  readMeetingExtraction,
  slugify,
  writeIndex,
  readIndex,
  writeMeetingExtraction,
  writeJson
} from './store'

/**
 * BRAIN-S4: the new derived fields are stored with the SAME encryption as every other extraction, and the plaintext wiki
 * mirror carries none of the opportunity, coaching or recruiting content. Verified on disk, not assumed.
 */

const SALES = '2026-09-01_100000-sales-call.md'
const INTERVIEW = '2026-09-02_100000-interview.md'
const SECRETS = {
  objection: 'ZXOBJECTION-price-too-high',
  doDiff: 'ZXDODIFFERENTLY-moment',
  quote: 'ZXQUOTE-verbatim-line',
  competitor: 'ZXCOMPETITOR-rivalcorp',
  candidate: 'ZXCANDIDATE-Rosalind',
  evidence: 'ZXEVIDENCE-knows-rust',
  metricsMarker: 'ZXNEXTSTEP'
}

let folder: string
let s: Settings

const md = (title: string, date: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'mode: "meeting"',
    `date: ${date}`,
    `title: "${title}"`,
    '---',
    '',
    `# ${title}`,
    ''
  ].join('\n')

const salesX = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    title24: 'sales',
    account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED' },
    people: [{ name: 'Dana Roe', role: 'CFO', org: 'Acme' }],
    deal: { name: 'Acme Core', stage: 'proposal' },
    call_type: { category: 'sales', subtype: 'demo', source: 'mode', confidence: 1 },
    opportunity: {
      run: { status: 'complete', tier: 'full', windows_run: 1, windows_total: 1, omitted: [] },
      objections: [{ objection: SECRETS.objection, quote: SECRETS.quote, resolved: 'open' }],
      competitors: [
        { name: SECRETS.competitor, context: 'in the running', position: 'evaluating', quote: SECRETS.quote }
      ],
      do_differently: [
        {
          theme: 'objection_handling',
          moment: SECRETS.doDiff,
          what_happened: 'x',
          better_alternative: 'y',
          why: 'z',
          quote: SECRETS.quote
        }
      ]
    },
    call_metrics: {
      talk_ratio_you: 0.61,
      words_you: 611,
      words_others: 389,
      unattributed_share: 0,
      questions_you: 7,
      open_questions_you: 3,
      longest_monologue_you_words: 99,
      longest_monologue_you_seconds: 40,
      interruptions_by_you: 1,
      interruptions_of_you: 0,
      next_step_agreed: true,
      next_step_dated: true,
      next_step_source: 'pass'
    }
  })

const interviewX = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    title24: 'interview',
    call_type: { category: 'recruiting', subtype: 'screening', source: 'user', confidence: 1 },
    retain_until: '2027-09-02',
    recruiting: {
      candidate: SECRETS.candidate,
      role: 'Engineer',
      evidence: [{ kind: 'skill', statement: SECRETS.evidence, quote: SECRETS.quote, confidence: 'EXTRACTED' }],
      questions: []
    }
  })

async function seed(settings: Settings): Promise<void> {
  writeFileSync(join(folder, SALES), md('sales', '2026-09-01'))
  writeFileSync(join(folder, INTERVIEW), md('interview', '2026-09-02'))
  const a = salesX()
  a.source_file = SALES
  a.date = '2026-09-01'
  await mergeExtraction(settings, a, { file: SALES, date: '2026-09-01', title: 'sales' })
  await writeMeetingExtraction(settings, slugify(SALES), a)
  const r = interviewX()
  r.source_file = INTERVIEW
  r.date = '2026-09-02'
  await writeMeetingExtraction(settings, slugify(INTERVIEW), r)
  const idx = readIndex(settings)
  idx.ingested[SALES] = { at: 1, ok: true }
  idx.ingested[INTERVIEW] = { at: 1, ok: true }
  await writeIndex(settings, idx)
}

function allFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...allFiles(p))
    else out.push(p)
  }
  return out
}

beforeEach(() => {
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-rest-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('encryption at rest of the S3/S4 derivatives', () => {
  beforeEach(async () => {
    s = { meetingsFolder: folder, encryptTranscripts: true, publishBrainPages: true } as Settings
    await seed(s)
    await addSuppressedForms(s, ['Quentin Vale'])
    await writeJson(s, 'second-pass.json', { v: 1, attempts: { [SALES]: 1 }, notApplicable: [] })
  })

  it('the opportunity block, call metrics and the recruiting slice are in the encrypted extraction file only', () => {
    for (const file of [SALES, INTERVIEW]) {
      const raw = readFileSync(join(brainDir(s), 'meetings', `${slugify(file)}.json`))
      expect(raw.subarray(0, 8).toString('utf8')).toBe('ATKENC2\n')
      const text = raw.toString('latin1')
      for (const marker of Object.values(SECRETS)) expect(text).not.toContain(marker)
      expect(text).not.toContain('retain_until')
      expect(text).not.toContain('talk_ratio_you')
    }
    // and they decrypt transparently
    expect(readMeetingExtraction(s, slugify(SALES))?.opportunity?.objections[0]?.objection).toBe(SECRETS.objection)
    expect(readMeetingExtraction(s, slugify(SALES))?.call_metrics?.words_you).toBe(611)
    expect(readMeetingExtraction(s, slugify(INTERVIEW))?.recruiting?.candidate).toBe(SECRETS.candidate)
    expect(readMeetingExtraction(s, slugify(INTERVIEW))?.retain_until).toBe('2027-09-02')
  })

  it('every derived file under .brain is encrypted, including the suppression list and the backfill state', () => {
    const files = allFiles(brainDir(s)).filter((f) => f.endsWith('.json'))
    expect(files.length).toBeGreaterThan(5)
    for (const f of files) {
      const head = readFileSync(f).subarray(0, 8).toString('utf8')
      expect(head, f.replace(folder, '')).toBe('ATKENC2\n')
    }
    expect(files.some((f) => f.endsWith('forgotten.json'))).toBe(true)
    expect(files.some((f) => f.endsWith('second-pass.json'))).toBe(true)
  })
})

describe('the plaintext wiki mirror carries no opportunity, coaching or recruiting content', () => {
  it('publishes entity pages and meeting cards without any of it', async () => {
    s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true } as Settings
    await seed(s)
    await publishAll(s)
    const pages = allFiles(wikiDir(s))
    expect(pages.length).toBeGreaterThan(3)
    const text = pages.map((p) => readFileSync(p, 'utf8')).join('\n')
    for (const marker of Object.values(SECRETS)) expect(text).not.toContain(marker)
    for (const word of [
      'objection',
      'do_differently',
      'call_metrics',
      'talk_ratio',
      'retain_until',
      'recruiting',
      'Rosalind'
    ])
      expect(text.toLowerCase()).not.toContain(word.toLowerCase())
    // the sales meeting still has its (non-coaching) card; the interview has none
    expect(pages.some((p) => p.includes(slugify(SALES).slice(0, 20)) || p.includes('sales-call'))).toBe(true)
    expect(pages.some((p) => p.includes('interview'))).toBe(false)
  })
})
