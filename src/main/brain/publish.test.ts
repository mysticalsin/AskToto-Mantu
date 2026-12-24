import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import {
  DealEntitySchema,
  AccountEntitySchema,
  PersonEntitySchema,
  MeetingExtractionSchema,
  BrainIndexSchema,
  type DealEntity,
  type ProvenanceState,
  type Confidence,
  type MeetingExtraction
} from '@shared/brain'
import { brainDir, writeDeal, writeAccount, writePerson, writeMeetingExtraction, writeIndex, slugify } from './store'
import { readAliasMap } from './corrections'
import { ingestExtraction } from './ingest'
import { AliasMapUnavailableError } from './alias-map-load'
import { storageAt, useStorageForTests } from '../infra/storage/meetings-storage'
import * as transcripts from '../transcripts'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import {
  publishEntity,
  publishMeetingCard,
  publishIndexes,
  publishAll,
  publishForExtraction,
  removeMeetingCard,
  removeFromWiki,
  removeWiki,
  wikiDir,
  readConfidentialMeetings
} from './publish'

/**
 * Task MI-5 — the four load-bearing guarantees the brief calls out explicitly:
 *  1. Render gate: a deal amount/close_date NEVER renders anywhere in the wiki unless
 *     state ∈ {verified, pinned, edited} — property test over a synthetic brain.
 *  2. Confidential exclusion across all three surfaces (note card, entity pages, indexes).
 *  3. Publish determinism: publishAll run twice over the same brain state is byte-identical.
 *  4. Consent no-op: every publish entry point is a true no-op when publishBrainPages is off.
 */

vi.mock('electron')

/**
 * QA MQA-031 — every saved meeting is read + decrypted through transcripts.ts's readSavedFile, so
 * wrapping that one export is how this file counts full-corpus rescans. Partial mock (real
 * implementation plus a path log), so every other test here keeps exercising the real filesystem;
 * vi.hoisted because the log has to exist before the mocked module is first evaluated. Entity and
 * extraction JSON reads go through the same helper and are filtered out at the assertion site — only
 * the meeting .md files in the meetings-folder root are what this defect rescans.
 */
const readLog = vi.hoisted(() => ({ paths: [] as string[] }))

/**
 * QA MQA-074 / MQA-077 — the two ways a saved meeting becomes unreadable at publish time, keyed by
 * basename: `throwOn` is readFileSync throwing (EBUSY/EPERM under an AV or OneDrive sync handle, a
 * cloud-only Files-On-Demand placeholder while offline), `emptyOn` is readSavedFile's own degradation to
 * '' for an envelope this device's keychain cannot unwrap (transcripts.ts's decodeSaved). Neither is
 * reproducible with a real file on a test machine, and both must fail closed.
 */
const readFaults = vi.hoisted(() => ({ throwOn: new Set<string>(), emptyOn: new Set<string>() }))
vi.mock('../transcripts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../transcripts')>()
  return {
    ...actual,
    readSavedFile: (path: string): string => {
      readLog.paths.push(path)
      const base = path.split(/[\\/]/).pop() ?? ''
      if (readFaults.throwOn.has(base)) {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: 'EBUSY' })
      }
      if (readFaults.emptyOn.has(base)) return ''
      return actual.readSavedFile(path)
    }
  }
})

/**
 * QA MQA-152 — the alias map is the OTHER full-corpus scan a publish run makes: it reads every entity file and the
 * corrections journal. Counting its loads is how this file proves a batch publish builds it ONCE instead of once per
 * note card. Partial mock — real implementation plus a counter — mirroring the ../transcripts wrapper above.
 */
const aliasScans = vi.hoisted(() => ({ n: 0 }))
vi.mock('./alias-map-load', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./alias-map-load')>()
  return {
    ...actual,
    loadAliasMap: (...args: Parameters<typeof actual.loadAliasMap>) => {
      aliasScans.n += 1
      return actual.loadAliasMap(...args)
    }
  }
})

const settingsFor = (folder: string, overrides: Partial<Settings> = {}): Settings =>
  ({ meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true, ...overrides }) as Settings

function meetingMd(opts: { date: string; title?: string; confidential?: boolean; recap?: string }): string {
  const lines = [
    '---',
    'type: meeting-transcript',
    'source: Métis',
    'mode: "meeting"',
    `date: ${opts.date}`,
    `title: "${opts.title ?? 'Test meeting'}"`,
    'status: ready-for-followup',
    ...(opts.confidential ? ['confidential: true'] : []),
    '---',
    '',
    `# ${opts.title ?? 'Test meeting'}`,
    '',
    '## Notes & follow-ups',
    '',
    opts.recap ??
      '## Overview\n\nDiscussed the renewal.\n\n## Decisions\n\n- Proceed with the pilot\n\n## Action items\n\n- Send the proposal (You)',
    '',
    '## Full transcript',
    '',
    '**[10:00:00] Them:** hello there',
    ''
  ]
  return lines.join('\n')
}

function writeMeetingFile(
  folder: string,
  name: string,
  opts: { date: string; title?: string; confidential?: boolean; recap?: string }
): void {
  writeFileSync(join(folder, name), meetingMd(opts), 'utf8')
}

/** Every file under `dir`, recursively, keyed by its path relative to `dir` — used to prove determinism
 *  (two publishAll runs produce byte-identical content) and to sweep the whole corpus for a leaked value. */
function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(dir)) return out
  const walk = (d: string, prefix: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      const rel = prefix ? `${prefix}/${name}` : name
      if (statSync(p).isDirectory()) walk(p, rel)
      else out[rel] = readFileSync(p, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

/** Mirrors publish.ts's private formatNumber grouping exactly, for constructing expected assertion
 *  strings — publish.ts deliberately avoids Number.toLocaleString() (locale-dependent, would break
 *  determinism), so tests must match that same hand-rolled comma grouping, not the locale-formatted one. */
function fmtAmount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function baseDeal(overrides: Partial<DealEntity> & { id: string; name: string }): DealEntity {
  return DealEntitySchema.parse({ schema_version: 2, aliases: [], stage: '', ...overrides })
}

describe('publish.ts — Task MI-5 markdown mirror', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-publish-test-'))
    s = settingsFor(folder)
    readFaults.throwOn.clear()
    readFaults.emptyOn.clear()
  })
  // MQA-007: settle the index-write lane BEFORE removing the profile. updateIndex writes
  // index.json through a tmp+rename, and a detached one can still be in flight here — under
  // parallel load the rename then lands on a directory this line already deleted, failing an
  // unrelated test in whichever file happened to be running.
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  // ── 1. Render gate — the LOAD-BEARING guarantee, extended from MI-4 to the wiki ────────────────────

  describe('render gate — a numeric field never renders unless state ∈ {verified, pinned, edited}', () => {
    const cases: Array<{ label: string; state: ProvenanceState; confidence: Confidence; shouldRender: boolean }> = [
      { label: 'extracted + AMBIGUOUS', state: 'extracted', confidence: 'AMBIGUOUS', shouldRender: false },
      // The strict numeric gate: EXTRACTED confidence ALONE is not enough — this is the case a naive
      // "confidence-only" gate would get wrong, and exactly what MI-4's money-card gate guards against.
      { label: 'extracted + EXTRACTED', state: 'extracted', confidence: 'EXTRACTED', shouldRender: false },
      { label: 'extracted + INFERRED', state: 'extracted', confidence: 'INFERRED', shouldRender: false },
      { label: 'verified', state: 'verified', confidence: 'EXTRACTED', shouldRender: true },
      { label: 'pinned', state: 'pinned', confidence: 'EXTRACTED', shouldRender: true },
      { label: 'edited', state: 'edited', confidence: 'EXTRACTED', shouldRender: true }
    ]

    it('property test over a synthetic brain: an AMBIGUOUS/unverified amount never appears in any wiki file, ever', async () => {
      const ambiguousValues: number[] = []
      const verifiedValues: number[] = []
      // Amount values are deliberately UNRELATED to the deal's id/name/index (7-digit, far from the
      // small loop index) so the sweep below can never false-positive on the deal's own identity
      // metadata (title/resource path/filename) — only a genuine render-gate leak trips it.
      let amountCounter = 8_000_001
      let dealIndex = 0
      for (const c of cases) {
        const amountValue = amountCounter++
        const idx = dealIndex++
        ;(c.shouldRender ? verifiedValues : ambiguousValues).push(amountValue)
        const deal = baseDeal({
          id: `deal-${idx}`,
          name: `Deal ${idx}`,
          amount: {
            value: { value: amountValue, currency: 'EUR' },
            source_file: 'm1.md',
            date: '2026-01-01',
            quote: 'stated aloud',
            confidence: c.confidence,
            state: c.state,
            superseded: []
          }
        })
        await writeDeal(s, deal.id, deal)
        await publishEntity(s, 'deal', deal.id)
      }

      // Sweep EVERY file under wiki/ — the ambiguous/unverified amounts must never appear ANYWHERE
      // (not just on their own deal's page), while every verified/pinned/edited amount appears somewhere.
      // Checked in BOTH the raw digit string and publish.ts's comma-grouped rendering (fmtAmount mirrors
      // formatNumber's grouping exactly) — a real leak would appear comma-grouped, not as raw digits.
      const allText = Object.values(snapshotDir(wikiDir(s))).join('\n')
      for (const v of ambiguousValues) {
        expect(allText).not.toContain(String(v))
        expect(allText).not.toContain(fmtAmount(v))
      }
      for (const v of verifiedValues) expect(allText).toContain(fmtAmount(v))
    })

    for (const c of cases) {
      it(`amount with state=${c.state}, confidence=${c.confidence} (${c.label}) renders=${c.shouldRender}`, async () => {
        const deal = baseDeal({
          id: 'single-deal',
          name: 'Single Deal',
          amount: {
            value: { value: 424242, currency: 'USD' },
            source_file: 'm1.md',
            date: '2026-01-01',
            quote: 'stated aloud',
            confidence: c.confidence,
            state: c.state,
            superseded: []
          }
        })
        await writeDeal(s, deal.id, deal)
        await publishEntity(s, 'deal', deal.id)
        const content = readFileSync(join(wikiDir(s), 'deals', 'single-deal.md'), 'utf8')
        if (c.shouldRender) {
          expect(content).toContain('424,242 USD')
        } else {
          expect(content).not.toContain('424242')
          expect(content).not.toContain('424,242')
          expect(content).toMatch(/\| Amount \| not established \|/)
        }
      })
    }

    it('a confidential-sourced numeric field NEVER falls back into superseded — even a "verified-shaped" history entry is not enough', async () => {
      writeMeetingFile(folder, 'confidential.md', { date: '2026-02-01', confidential: true })
      const deal = baseDeal({
        id: 'fallback-deal',
        name: 'Fallback Deal',
        amount: {
          value: { value: 555000, currency: 'EUR' },
          source_file: 'confidential.md',
          date: '2026-02-01',
          quote: 'stated aloud',
          confidence: 'EXTRACTED',
          state: 'verified', // would normally render — but its ONLY source is confidential
          superseded: []
        }
      })
      await writeDeal(s, deal.id, deal)
      await publishEntity(s, 'deal', deal.id)
      const content = readFileSync(join(wikiDir(s), 'deals', 'fallback-deal.md'), 'utf8')
      expect(content).not.toContain('555000')
      expect(content).not.toContain('555,000')
      expect(content).toMatch(/\| Amount \| not established \|/)
    })
  })

  // ── 2. Confidential exclusion — all three surfaces ──────────────────────────────────────────────────

  describe('confidential meetings are excluded from all three published surfaces', () => {
    it('surface 1 — a confidential meeting gets NO note card (and any stale one is removed)', async () => {
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01' })
      writeMeetingFile(folder, 'secret.md', { date: '2026-01-02', confidential: true })

      await publishMeetingCard(s, 'open.md')
      await publishMeetingCard(s, 'secret.md')
      expect(existsSync(join(wikiDir(s), 'meetings', 'open-md.md'))).toBe(true)
      expect(existsSync(join(wikiDir(s), 'meetings', 'secret-md.md'))).toBe(false)

      // Flagging AFTER a card already exists removes the stale card.
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01' })
      await publishMeetingCard(s, 'open.md')
      expect(existsSync(join(wikiDir(s), 'meetings', 'open-md.md'))).toBe(true)
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01', confidential: true })
      await publishMeetingCard(s, 'open.md')
      expect(existsSync(join(wikiDir(s), 'meetings', 'open-md.md'))).toBe(false)
    })

    it('a recruiting call never gets a note card, and a stale one is removed (D4)', async () => {
      writeMeetingFile(folder, 'sales.md', { date: '2026-01-01' })
      writeMeetingFile(folder, 'interview.md', { date: '2026-01-02' })
      const x = (file: string, category: 'sales' | 'recruiting') =>
        MeetingExtractionSchema.parse({
          source_file: file,
          date: '2026-01-02',
          people: [{ name: 'Candidate Person' }],
          call_type: { category, source: 'user', confidence: 1 }
        })
      await writeMeetingExtraction(s, slugify('sales.md'), x('sales.md', 'sales'))
      await writeMeetingExtraction(s, slugify('interview.md'), x('interview.md', 'sales'))
      await publishMeetingCard(s, 'interview.md')
      expect(existsSync(join(wikiDir(s), 'meetings', 'interview-md.md'))).toBe(true)
      await writeMeetingExtraction(s, slugify('interview.md'), x('interview.md', 'recruiting'))
      await publishMeetingCard(s, 'interview.md')
      expect(existsSync(join(wikiDir(s), 'meetings', 'interview-md.md'))).toBe(false)
      await publishAll(s)
      expect(existsSync(join(wikiDir(s), 'meetings', 'interview-md.md'))).toBe(false)
      expect(existsSync(join(wikiDir(s), 'meetings', 'sales-md.md'))).toBe(true)
    })

    it('surface 2 — entity pages exclude timeline rows and fall back current-facts values sourced from a confidential meeting', async () => {
      writeMeetingFile(folder, 'a.md', { date: '2026-01-01' })
      writeMeetingFile(folder, 'b.md', { date: '2026-02-01', confidential: true })

      const account = AccountEntitySchema.parse({
        id: 'acme',
        name: 'Acme',
        aliases: [],
        meetings: [
          { file: 'a.md', date: '2026-01-01', title: 'Kickoff' },
          { file: 'b.md', date: '2026-02-01', title: 'Confidential follow-up' }
        ],
        // The CURRENT sector sighting came from the confidential meeting; a non-confidential, EXTRACTED
        // superseded entry exists — the fallback should surface IT instead of going straight to "not
        // established" (proving the fallback isn't just "always fail closed").
        sector_provenance: {
          value: 'banking',
          source_file: 'b.md',
          date: '2026-02-01',
          confidence: 'EXTRACTED',
          state: 'extracted',
          superseded: [{ value: 'technology', date: '2026-01-01', source_file: 'a.md', confidence: 'EXTRACTED' }]
        }
      })
      await writeAccount(s, 'acme', account)
      await publishEntity(s, 'account', 'acme')

      const content = readFileSync(join(wikiDir(s), 'accounts', 'acme.md'), 'utf8')
      // Timeline: the confidential meeting is gone, the open one remains.
      expect(content).toContain('Kickoff')
      expect(content).not.toContain('Confidential follow-up')
      // Current facts: falls back to the non-confidential superseded sighting ("technology"), never the
      // confidential-sourced "banking".
      expect(content).toContain('technology')
      expect(content).not.toContain('banking')
    })

    it('surface 2b — falls back to "not established" when EVERY sighting of a field is confidential-sourced', async () => {
      // The entity has a NON-confidential meeting (so it still gets a page — see surface 2c for the
      // all-confidential case), but the sector's only sighting is the confidential meeting: it must fall
      // back to "not established", never surfacing the confidential value or the confidential meeting name.
      writeMeetingFile(folder, 'open.md', { date: '2026-01-02', title: 'Open sync' })
      writeMeetingFile(folder, 'only-secret.md', { date: '2026-01-01', confidential: true })
      const account = AccountEntitySchema.parse({
        id: 'shadow-co',
        name: 'Shadow Co',
        aliases: [],
        meetings: [
          { file: 'open.md', date: '2026-01-02', title: 'Open sync' },
          { file: 'only-secret.md', date: '2026-01-01', title: 'Secret meeting' }
        ],
        sector_provenance: {
          value: 'banking',
          source_file: 'only-secret.md',
          date: '2026-01-01',
          confidence: 'EXTRACTED',
          state: 'extracted',
          superseded: []
        }
      })
      await writeAccount(s, 'shadow-co', account)
      await publishEntity(s, 'account', 'shadow-co')
      const content = readFileSync(join(wikiDir(s), 'accounts', 'shadow-co.md'), 'utf8')
      expect(content).not.toContain('banking')
      expect(content).toMatch(/\| Sector \| not established \|/)
      expect(content).not.toContain('Secret meeting')
    })

    it('surface 2c — an entity whose EVERY meeting is confidential gets NO page at all (QA #11 — identity not leaked)', async () => {
      // A page for such an entity would be fully redacted in its body, but its HEADER still prints the
      // entity's real name + aliases (and the index would list it) — itself a leak of an account that
      // exists only in confidential meetings. So no page is written, and any stale one is removed.
      writeMeetingFile(folder, 'only-secret.md', { date: '2026-01-01', confidential: true })
      const account = AccountEntitySchema.parse({
        id: 'shadow-co',
        name: 'Shadow Co',
        aliases: [],
        meetings: [{ file: 'only-secret.md', date: '2026-01-01', title: 'Secret meeting' }],
        sector_provenance: {
          value: 'banking',
          source_file: 'only-secret.md',
          date: '2026-01-01',
          confidence: 'EXTRACTED',
          state: 'extracted',
          superseded: []
        }
      })
      await writeAccount(s, 'shadow-co', account)
      await publishEntity(s, 'account', 'shadow-co')
      expect(existsSync(join(wikiDir(s), 'accounts', 'shadow-co.md'))).toBe(false)
    })

    it('surface 3 — indexes (index.md) exclude confidential meetings from Recent meetings', async () => {
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01', title: 'Open Meeting' })
      writeMeetingFile(folder, 'secret.md', { date: '2026-01-02', title: 'Secret Meeting', confidential: true })
      const account = AccountEntitySchema.parse({
        id: 'acme',
        name: 'Acme',
        aliases: [],
        meetings: [
          { file: 'open.md', date: '2026-01-01', title: 'Open Meeting' },
          { file: 'secret.md', date: '2026-01-02', title: 'Secret Meeting' }
        ]
      })
      await writeAccount(s, 'acme', account)
      await publishIndexes(s)
      const index = readFileSync(join(wikiDir(s), 'index.md'), 'utf8')
      expect(index).toContain('Open Meeting')
      expect(index).not.toContain('Secret Meeting')
    })

    it('readConfidentialMeetings picks up exactly the meetings flagged in their frontmatter', async () => {
      writeMeetingFile(folder, 'a.md', { date: '2026-01-01' })
      writeMeetingFile(folder, 'b.md', { date: '2026-01-02', confidential: true })
      const set = await readConfidentialMeetings(s)
      expect(set.has('b.md')).toBe(true)
      expect(set.has('a.md')).toBe(false)
    })

    it('readConfidentialMeetings excludes a CRLF meeting flagged confidential (a synced/edited file keeps its flag)', async () => {
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01' })
      writeFileSync(
        join(folder, 'crlf-secret.md'),
        meetingMd({ date: '2026-01-02', confidential: true }).replace(/\n/g, '\r\n'),
        'utf8'
      )
      const set = await readConfidentialMeetings(s)
      expect(set.has('crlf-secret.md')).toBe(true)
      expect(set.has('open.md')).toBe(false)
    })

    it('readConfidentialMeetings excludes a confidential meeting whose closing delimiter has trailing whitespace', async () => {
      writeFileSync(
        join(folder, 'spaced-secret.md'),
        meetingMd({ date: '2026-01-02', confidential: true }).replace(/\n---\n/, '\n--- \n'),
        'utf8'
      )
      expect((await readConfidentialMeetings(s)).has('spaced-secret.md')).toBe(true)
    })

    it('readConfidentialMeetings excludes a meeting when any duplicated confidential line is true', async () => {
      writeFileSync(
        join(folder, 'dup-secret.md'),
        meetingMd({ date: '2026-01-02', confidential: true }).replace(/\n---\n/, '\nconfidential: false\n---\n'),
        'utf8'
      )
      expect((await readConfidentialMeetings(s)).has('dup-secret.md')).toBe(true)
    })
  })

  // ── MQA-074 / MQA-077: the confidential gate must fail CLOSED on a meeting it cannot read ────────────

  describe('MQA-074 / MQA-077 — a meeting the publisher cannot read is never published as non-confidential', () => {
    it('readConfidentialMeetings excludes a file whose read throws, and one that decrypts to nothing', async () => {
      writeMeetingFile(folder, 'readable.md', { date: '2026-01-01' })
      writeMeetingFile(folder, 'locked.md', { date: '2026-01-02' })
      writeMeetingFile(folder, 'foreign-key.md', { date: '2026-01-03' })
      // Neither faulted file carries `confidential: true` on disk — what puts them in the set is that this
      // device cannot establish that they DON'T, and every consumer treats absence as permission to render.
      // The asynchronous meeting path consumes gateway results and decoded bytes; the older
      // readSavedFile fault wrapper above still serves the synchronous brain readers.
      const gateway = storageAt(folder)
      const originalRead = gateway.read.bind(gateway)
      const originalDecode = transcripts.decodeSavedMeetingAsync
      const readSpy = vi.spyOn(gateway, 'read').mockImplementation(async (path, options) => {
        if (path === 'locked.md') return { status: 'unavailable', code: 'EBUSY' }
        return originalRead(path, options)
      })
      const decodeSpy = vi.spyOn(transcripts, 'decodeSavedMeetingAsync').mockImplementation(async (...args) => {
        if (args[2] === join(folder, 'foreign-key.md')) return { ok: true, text: '' }
        return originalDecode(...args)
      })

      try {
        const set = await readConfidentialMeetings(s)
        expect(set.has('locked.md')).toBe(true)
        expect(set.has('foreign-key.md')).toBe(true)
        expect(set.has('readable.md')).toBe(false)
        expect(readSpy).toHaveBeenCalledWith('locked.md', expect.any(Object))
        expect(decodeSpy).toHaveBeenCalledWith(expect.any(Buffer), false, join(folder, 'foreign-key.md'))
      } finally {
        readSpy.mockRestore()
        decodeSpy.mockRestore()
      }
    })

    it('a confidential meeting locked at publish time keeps its amount, commitment and title out of every wiki surface', async () => {
      writeMeetingFile(folder, 'open.md', { date: '2026-01-01', title: 'Open Meeting' })
      writeMeetingFile(folder, 'acme-pricing.md', { date: '2026-02-01', title: 'Acme Pricing', confidential: true })
      await writeDeal(
        s,
        'acme-renewal',
        baseDeal({
          id: 'acme-renewal',
          name: 'Acme Renewal',
          meetings: [
            { file: 'open.md', date: '2026-01-01', title: 'Open Meeting' },
            { file: 'acme-pricing.md', date: '2026-02-01', title: 'Acme Pricing' }
          ],
          amount: {
            value: { value: 777000, currency: 'EUR' },
            source_file: 'acme-pricing.md',
            date: '2026-02-01',
            quote: 'stated aloud',
            confidence: 'EXTRACTED',
            state: 'verified', // would render if the source meeting were publishable
            superseded: []
          },
          commitments: [
            {
              text: 'send the revised pricing',
              by: 'you',
              meeting: 'acme-pricing.md',
              date: '2026-02-01',
              status: 'open',
              confidence: 'EXTRACTED',
              quote: 'stated aloud',
              due_hint: ''
            }
          ]
        })
      )

      // The flag IS on disk — the file is merely unreadable for the length of this publish run, which is
      // exactly the window setMeetingConfidential's own tmp+rename opens under OneDrive/AV on Windows.
      readFaults.throwOn.add('acme-pricing.md')
      await publishAll(s)

      const deal = readFileSync(join(wikiDir(s), 'deals', 'acme-renewal.md'), 'utf8')
      expect(deal).not.toContain('777,000')
      expect(deal).toMatch(/\| Amount \| not established \|/)
      expect(deal).not.toContain('Acme Pricing')
      expect(deal).not.toContain('send the revised pricing')
      expect(deal).toContain('Open Meeting') // the readable meeting still publishes as before
      expect(readFileSync(join(wikiDir(s), 'index.md'), 'utf8')).not.toContain('Acme Pricing')
    })

    it('a note card already published for a meeting that later becomes unreadable is removed, not left behind', async () => {
      writeMeetingFile(folder, 'acme-pricing.md', { date: '2026-02-01', title: 'Acme Pricing' })
      await publishMeetingCard(s, 'acme-pricing.md')
      const card = join(wikiDir(s), 'meetings', `${slugify('acme-pricing.md')}.md`)
      expect(existsSync(card)).toBe(true)

      // Flagged, then locked before the republish reaches it: publishMeetingCard's own read fails too, so
      // the exclusion set is the only thing left that can still drop the stale card.
      writeMeetingFile(folder, 'acme-pricing.md', { date: '2026-02-01', title: 'Acme Pricing', confidential: true })
      readFaults.throwOn.add('acme-pricing.md')
      await publishMeetingCard(s, 'acme-pricing.md')
      expect(existsSync(card)).toBe(false)
    })
  })

  // ── 3. Determinism ──────────────────────────────────────────────────────────────────────────────────

  describe('determinism — publishing twice over the same brain state is byte-identical', () => {
    it('publishAll run twice produces identical bytes for every wiki file', async () => {
      writeMeetingFile(folder, join('2026-01-01_100000-kickoff.md'), {
        date: '2026-01-01T10:00:00.000Z',
        title: 'Kickoff call'
      })
      writeMeetingFile(folder, join('2026-02-01_110000-followup.md'), {
        date: '2026-02-01T11:00:00.000Z',
        title: 'Follow-up call'
      })

      const meeting1: MeetingExtraction = MeetingExtractionSchema.parse({
        account: { name: 'Acme Corp', sector: 'banking', confidence: 'EXTRACTED' },
        people: [{ name: 'Maria Silva', role: 'CFO', org: null, confidence: 'EXTRACTED' }],
        deal: { name: 'Acme Core Banking', stage: 'discovery' },
        commitments: [{ text: 'send the deck', by: 'you', quote: 'I will send the deck', confidence: 'EXTRACTED' }]
      })
      const meeting2: MeetingExtraction = MeetingExtractionSchema.parse({
        account: { name: 'Acme Corp', sector: 'banking', confidence: 'EXTRACTED' },
        people: [{ name: 'Maria Silva', role: 'CFO', org: null, confidence: 'EXTRACTED' }],
        deal: { name: 'Acme Core Banking', stage: 'proposal' }
      })
      await ingestExtraction(
        s,
        meeting1,
        readFileSync(join(folder, '2026-01-01_100000-kickoff.md'), 'utf8'),
        join(folder, '2026-01-01_100000-kickoff.md')
      )
      await ingestExtraction(
        s,
        meeting2,
        readFileSync(join(folder, '2026-02-01_110000-followup.md'), 'utf8'),
        join(folder, '2026-02-01_110000-followup.md')
      )

      await publishAll(s)
      const first = snapshotDir(wikiDir(s))
      expect(Object.keys(first).length).toBeGreaterThan(0)

      await publishAll(s)
      const second = snapshotDir(wikiDir(s))
      expect(second).toEqual(first)
    })
  })

  // ── MQA-031: one confidential scan per publish operation, not one per page ──────────────────────────

  describe('MQA-031 — a publish operation reads each saved meeting at most once, not once per page', () => {
    const MEETINGS = ['2026-01-01_100000-alpha.md', '2026-02-01_100000-bravo.md', '2026-03-01_100000-charlie.md']

    /** How many times each saved meeting .md in the meetings-folder root was read+decrypted since the
     *  last reset — the .brain JSON reads that share readSavedFile are excluded by the dirname check. */
    function meetingReadCounts(): Map<string, number> {
      const counts = new Map<string, number>()
      for (const p of readLog.paths) {
        if (!p.endsWith('.md') || dirname(p) !== folder) continue
        counts.set(p, (counts.get(p) ?? 0) + 1)
      }
      return counts
    }

    /** 2 people + 1 account + 1 deal, all three meetings, plus one extraction per meeting — enough pages
     *  that a per-page rescan is unmistakable against a single one. */
    async function seedCorpus(): Promise<void> {
      writeMeetingFile(folder, MEETINGS[0], { date: '2026-01-01', title: 'Alpha' })
      writeMeetingFile(folder, MEETINGS[1], { date: '2026-02-01', title: 'Bravo' })
      writeMeetingFile(folder, MEETINGS[2], { date: '2026-03-01', title: 'Charlie', confidential: true })
      const refs = MEETINGS.map((file, i) => ({ file, date: `2026-0${i + 1}-01`, title: file }))
      await writeAccount(
        s,
        'acme',
        AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [], meetings: refs })
      )
      await writePerson(
        s,
        'maria-silva',
        PersonEntitySchema.parse({ id: 'maria-silva', name: 'Maria Silva', aliases: [], meetings: refs })
      )
      await writePerson(
        s,
        'jean-dupont',
        PersonEntitySchema.parse({ id: 'jean-dupont', name: 'Jean Dupont', aliases: [], meetings: refs })
      )
      await writeDeal(s, 'acme-renewal', baseDeal({ id: 'acme-renewal', name: 'Acme Renewal', meetings: refs }))
      for (const file of MEETINGS) {
        await writeMeetingExtraction(
          s,
          slugify(file),
          MeetingExtractionSchema.parse({
            account: { name: 'Acme' },
            people: [{ name: 'Maria Silva' }],
            source_file: file
          })
        )
      }
    }

    it('publishAll scans the meetings folder once — not once per entity page, note card and index', async () => {
      await seedCorpus()
      readLog.paths.length = 0

      await publishAll(s)

      // Before the fix: 4 entity pages + 3 note cards + 1 index each re-read all 3 meetings (24 reads) on
      // top of the 2 cards' own reads. The ceiling here is one full scan plus one own-read per card.
      const counts = meetingReadCounts()
      const total = [...counts.values()].reduce((a, b) => a + b, 0)
      expect(total).toBeLessThanOrEqual(MEETINGS.length * 2)
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(2)

      // The single scan is still the real confidential gate, not a skipped one.
      expect(existsSync(join(wikiDir(s), 'meetings', `${slugify(MEETINGS[0])}.md`))).toBe(true)
      expect(existsSync(join(wikiDir(s), 'meetings', `${slugify(MEETINGS[2])}.md`))).toBe(false)
    })

    it('publishForExtraction scans once per merge — the storm that repeats for every meeting of a backfill', async () => {
      await seedCorpus()
      readLog.paths.length = 0

      const x = MeetingExtractionSchema.parse({
        account: { name: 'Acme' },
        people: [{ name: 'Maria Silva' }, { name: 'Jean Dupont' }],
        deal: { name: 'Acme Renewal' },
        source_file: MEETINGS[0]
      })
      await publishForExtraction(s, x, { file: MEETINGS[0], date: '2026-01-01', title: 'Alpha' })

      // Before the fix: 1 account + 2 people + 1 deal + 1 card = 5 scans x 3 meetings, per merged meeting.
      const counts = meetingReadCounts()
      const total = [...counts.values()].reduce((a, b) => a + b, 0)
      expect(total).toBeLessThanOrEqual(MEETINGS.length + 1)
    })

    it('publishForExtraction writes no page or note card for a recruiting extraction', async () => {
      await seedCorpus()
      const x = MeetingExtractionSchema.parse({
        people: [{ name: 'Candidate Example' }],
        source_file: MEETINGS[0],
        call_type: { category: 'recruiting', subtype: 'technical_interview', source: 'mode', confidence: 1 }
      })
      await publishForExtraction(s, x, { file: MEETINGS[0], date: '2026-01-01', title: 'Alpha' })
      expect(existsSync(join(wikiDir(s), 'meetings', `${slugify(MEETINGS[0])}.md`))).toBe(false)
      expect(existsSync(join(wikiDir(s), 'people', `${slugify('Candidate Example')}.md`))).toBe(false)
    })
  })

  // ── MQA-152: the alias map is built once per batch publish, not once per note card ──────────────────

  describe('MQA-152 — a batch publish builds the alias map once, not once per note card', () => {
    const CARDS = ['2026-01-01_100000-alpha.md', '2026-02-01_100000-bravo.md', '2026-03-01_100000-charlie.md']

    /** Three publishable note cards over a two-entity brain — enough that one scan per card is
     *  unmistakable against one scan for the whole run. */
    async function seedCards(): Promise<void> {
      await writeAccount(s, 'acme', AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] }))
      await writePerson(
        s,
        'maria-silva',
        PersonEntitySchema.parse({ id: 'maria-silva', name: 'Maria Silva', aliases: [] })
      )
      for (const [i, file] of CARDS.entries()) {
        writeMeetingFile(folder, file, { date: `2026-0${i + 1}-01`, title: `Card ${i}` })
        await writeMeetingExtraction(
          s,
          slugify(file),
          MeetingExtractionSchema.parse({
            account: { name: 'Acme' },
            people: [{ name: 'Maria Silva' }],
            source_file: file
          })
        )
      }
    }

    it('MQA-152 — publishAll builds the alias map once for the whole regeneration, not once per meeting card', async () => {
      await seedCards()
      aliasScans.n = 0

      await publishAll(s)

      expect(aliasScans.n).toBe(1)
      // The single scan is still the real alias resolution, not a skipped one.
      const card = readFileSync(join(wikiDir(s), 'meetings', `${slugify(CARDS[0])}.md`), 'utf8')
      expect(card).toContain('../people/maria-silva.md')
      expect(card).toContain('../accounts/acme.md')
    })

    it('MQA-152 — publishForExtraction reuses the map ingest already built instead of rebuilding it for the card', async () => {
      await seedCards()
      const aliasMap = readAliasMap(s) // exactly what ingestExtraction hands it, one statement before the call
      aliasScans.n = 0

      const x = MeetingExtractionSchema.parse({
        account: { name: 'Acme' },
        people: [{ name: 'Maria Silva' }],
        source_file: CARDS[0]
      })
      await publishForExtraction(s, x, { file: CARDS[0], date: '2026-01-01', title: 'Card 0' }, aliasMap)

      expect(aliasScans.n).toBe(0)
      expect(readFileSync(join(wikiDir(s), 'meetings', `${slugify(CARDS[0])}.md`), 'utf8')).toContain(
        '../people/maria-silva.md'
      )
    })
  })

  // ── MQA-159: the confidential flag must reach team-folder transcripts too ───────────────────────────

  describe("MQA-159 — a teammate's confidential meeting never reaches the published wiki", () => {
    let teamFolder: string
    let teamKey: string

    beforeEach(() => {
      teamFolder = mkdtempSync(join(tmpdir(), 'asktoto-team-test-'))
      teamKey = `team/${teamFolder.split(/[\\/]/).pop()}/alice-pricing.md`
      s = settingsFor(folder, { teamTranscriptFolders: [teamFolder] })
    })
    afterEach(() => rmSync(teamFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

    /** The deal this device's brain built out of the shared meeting. Ingest files a team transcript under
     *  `team/<owner>/<file>` (ingest.ts's backfill scan), so that key — not a basename — is what its
     *  MeetingRef and its commitments carry. The own meeting keeps the deal publishable, so the
     *  assertions below are about what the page contains, not about whether it exists at all. */
    async function seedDealFromTeamMeeting(): Promise<void> {
      writeMeetingFile(folder, 'own.md', { date: '2026-01-01', title: 'Bob Kickoff' })
      await writeDeal(
        s,
        'acme-renewal',
        baseDeal({
          id: 'acme-renewal',
          name: 'Acme Renewal',
          meetings: [
            { file: 'own.md', date: '2026-01-01', title: 'Bob Kickoff' },
            { file: teamKey, date: '2026-02-01', title: 'Alice Pricing Negotiation' }
          ],
          commitments: [
            {
              text: 'drop the floor price to 40k',
              by: 'Alice',
              meeting: teamKey,
              date: '2026-02-01',
              status: 'open',
              confidence: 'EXTRACTED',
              quote: 'stated aloud',
              due_hint: ''
            }
          ]
        })
      )
    }

    it('MQA-159 — a team-folder meeting flagged confidential is excluded from every published page', async () => {
      writeMeetingFile(teamFolder, 'alice-pricing.md', {
        date: '2026-02-01',
        title: 'Alice Pricing Negotiation',
        confidential: true
      })
      await seedDealFromTeamMeeting()

      await publishAll(s)

      const all = Object.values(snapshotDir(wikiDir(s))).join('\n')
      expect(all).not.toContain('Alice Pricing Negotiation')
      expect(all).not.toContain('drop the floor price to 40k')
      expect(all).toContain('Bob Kickoff') // the own meeting still publishes as before
    })

    it('MQA-159 — an unreachable team folder fails CLOSED: an already-ingested team meeting stays unpublished', async () => {
      // The refs live in .brain and outlive the share; the ingest index is the only durable record that
      // this key is a team key at all once the folder is gone (revoked, offline, not yet synced).
      await writeIndex(s, BrainIndexSchema.parse({ ingested: { [teamKey]: { at: 1, ok: true } } }))
      await seedDealFromTeamMeeting()
      rmSync(teamFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })

      await publishAll(s)

      const all = Object.values(snapshotDir(wikiDir(s))).join('\n')
      expect(all).not.toContain('Alice Pricing Negotiation')
      expect(all).not.toContain('drop the floor price to 40k')
      expect(all).toContain('Bob Kickoff')
    })

    it('MQA-159 — a team meeting never publishes a note card built from the own same-named meeting', async () => {
      writeMeetingFile(teamFolder, 'alice-pricing.md', { date: '2026-02-01', title: 'Alice Pricing Negotiation' })
      writeMeetingFile(folder, 'alice-pricing.md', { date: '2026-03-01', title: 'Bob Unrelated Meeting' })

      await publishMeetingCard(s, teamKey)

      expect(existsSync(join(wikiDir(s), 'meetings', `${slugify('alice-pricing.md')}.md`))).toBe(false)
    })
  })

  describe('a meeting that must stay hidden gets no card while its publication waits or the disk is silent', () => {
    const name = 'pricing.md'
    const card = (): string => join(wikiDir(s), 'meetings', `${slugify(name)}.md`)
    const write = (confidential: boolean): void =>
      writeMeetingFile(folder, name, { date: '2026-01-01', title: 'Pricing', confidential })

    beforeEach(async () => {
      write(false)
      await publishMeetingCard(s, name)
      expect(existsSync(card())).toBe(true)
    })
    afterEach(() => useStorageForTests())

    /** The real disk, with a step before each question about a path. */
    const onEveryAsk = (step: (path: string) => void): void => {
      const ask = (path: string): string => {
        step(path)
        return path
      }
      useStorageForTests({
        fs: {
          readdir: async (path) => readdir(ask(path)),
          readFile: async (path) => readFile(ask(path)),
          readFileBounded: async (path) => readFile(ask(path)),
          realpath: async (path) => realpath(path),
          stat: async (path) => stat(ask(path)),
          lstat: async (path) => {
            const stats = await lstat(ask(path))
            return { isSymbolicLink: stats.isSymbolicLink(), stats }
          }
        }
      })
    }

    it('takes the card of a deleted meeting away without first matching any name', async () => {
      rmSync(join(folder, name))
      // The knowledge store is silent; the card's own folder still answers.
      onEveryAsk((path) => {
        if (path.startsWith(brainDir(s))) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      })
      aliasScans.n = 0

      expect(await publishMeetingCard(s, name)).toBe(true)

      expect(existsSync(card())).toBe(false)
      expect(aliasScans.n).toBe(0)
    })

    it('takes the card of a known confidential meeting away without first matching any name', async () => {
      // The knowledge store is silent; the card's own folder still answers.
      onEveryAsk((path) => {
        if (path.startsWith(brainDir(s))) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      })
      aliasScans.n = 0

      expect(await publishMeetingCard(s, name, new Set([name]))).toBe(true)

      expect(existsSync(card())).toBe(false)
      expect(aliasScans.n).toBe(0)
    })

    it('removes the hidden cards, says the others are not written yet, and writes them on the next run', async () => {
      const cardOf = (file: string): string => join(wikiDir(s), 'meetings', `${slugify(file)}.md`)
      for (const file of [name, 'gone.md', 'secret.md']) {
        writeMeetingFile(folder, file, { date: '2026-01-01' })
        await writeMeetingExtraction(s, slugify(file), MeetingExtractionSchema.parse({ source_file: file }))
      }
      await publishAll(s)
      rmSync(join(folder, 'gone.md'))
      writeMeetingFile(folder, 'secret.md', { date: '2026-01-01', confidential: true })
      rmSync(card())
      // A new record, so the names are read from the disk again, and this one does not answer.
      await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
      onEveryAsk((path) => {
        if (path.endsWith('sam-sample.json')) throw Object.assign(new Error('no answer'), { code: 'EIO' })
      })

      await expect(publishAll(s)).rejects.toBeInstanceOf(AliasMapUnavailableError)
      expect(existsSync(cardOf('gone.md'))).toBe(false)
      expect(existsSync(cardOf('secret.md'))).toBe(false)
      expect(existsSync(card())).toBe(false)

      useStorageForTests()
      await publishAll(s)
      expect(existsSync(card())).toBe(true)
    })

    it('finishes a run that only had cards to remove, though the names give no answer', async () => {
      const cardOf = (file: string): string => join(wikiDir(s), 'meetings', `${slugify(file)}.md`)
      for (const file of ['gone.md', 'secret.md']) {
        writeMeetingFile(folder, file, { date: '2026-01-01' })
        await writeMeetingExtraction(s, slugify(file), MeetingExtractionSchema.parse({ source_file: file }))
      }
      await publishAll(s)
      expect(existsSync(cardOf('gone.md'))).toBe(true)
      expect(existsSync(cardOf('secret.md'))).toBe(true)
      rmSync(join(folder, 'gone.md'))
      writeMeetingFile(folder, 'secret.md', { date: '2026-01-01', confidential: true })
      // A new record, so the names are read from the disk again, and this one does not answer.
      await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
      onEveryAsk((path) => {
        if (path.endsWith('sam-sample.json')) throw Object.assign(new Error('no answer'), { code: 'EIO' })
      })

      await publishAll(s)

      expect(existsSync(cardOf('gone.md'))).toBe(false)
      expect(existsSync(cardOf('secret.md'))).toBe(false)
    })

    // Its file name can be one of the owner's own meetings, and the card there is that meeting's.
    it('keeps the own card when a shared-folder meeting of the same name is removed', async () => {
      expect(await removeMeetingCard(s, `team/sample/${name}`)).toBe(true)
      expect(existsSync(card())).toBe(true)
    })

    it('takes the card away when the meeting is flagged while names are being matched', async () => {
      // A new record, so the names are read from the disk again.
      await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
      let flagged = false
      onEveryAsk((path) => {
        if (!path.endsWith('sam-sample.json')) return
        flagged = true
        write(true)
      })

      await publishMeetingCard(s, name)

      expect(flagged).toBe(true)
      expect(existsSync(card())).toBe(false)
    })

    it('trusts the flag in the meeting over an older list handed to it', async () => {
      write(true)

      await publishMeetingCard(s, name, new Set())

      expect(existsSync(card())).toBe(false)
    })
  })

  // ── 4. Consent no-op ─────────────────────────────────────────────────────────────────────────────────

  describe('consent gate — publishBrainPages off is a true no-op everywhere', () => {
    it('publishEntity/publishMeetingCard/publishIndexes/publishAll never touch disk when the setting is off', async () => {
      const off = settingsFor(folder, { publishBrainPages: false })
      writeMeetingFile(folder, 'm1.md', { date: '2026-01-01' })
      const account = AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] })
      await writeAccount(off, 'acme', account)

      await publishEntity(off, 'account', 'acme')
      await publishMeetingCard(off, 'm1.md')
      await publishIndexes(off)
      await publishAll(off)

      expect(existsSync(wikiDir(off))).toBe(false)
    })

    it('removeWiki deletes an existing mirror (the publishBrainPages-disabled flow)', async () => {
      writeMeetingFile(folder, 'm1.md', { date: '2026-01-01' })
      const account = AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] })
      await writeAccount(s, 'acme', account)
      await publishAll(s)
      expect(existsSync(wikiDir(s))).toBe(true)

      const r = await removeWiki(s)
      expect(r.ok).toBe(true)
      expect(existsSync(wikiDir(s))).toBe(false)
    })

    // MQA-149: recallDeleteAll erases the mirror too, and `wiki/` sits INSIDE the user's own meetings
    // folder — an arbitrary directory they chose (often OneDrive). An rm -rf of that root would take
    // their unrelated files with it: the same unowned-data hazard isOwnedMeetingFile guards against in
    // recall.ts's delete-all. So the wipe covers exactly what the publisher authors, nothing else.
    it('MQA-149 — removeWiki erases every published page but never a file the user keeps under wiki/', async () => {
      writeMeetingFile(folder, 'm1.md', { date: '2026-01-01' })
      await writeAccount(s, 'acme', AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] }))
      await publishAll(s)
      const mine = join(wikiDir(s), 'my-own-notes.md')
      writeFileSync(mine, '# not published by Metis\n', 'utf8')
      mkdirSync(join(wikiDir(s), 'personal'), { recursive: true })
      writeFileSync(join(wikiDir(s), 'personal', 'journal.md'), 'private\n', 'utf8')

      const r = await removeWiki(s)

      expect(existsSync(mine)).toBe(true)
      expect(readFileSync(join(wikiDir(s), 'personal', 'journal.md'), 'utf8')).toBe('private\n')
      for (const own of [
        'accounts',
        'people',
        'deals',
        'meetings',
        'index.md',
        'AGENTS.md',
        'README.md',
        'CLAUDE.md'
      ]) {
        expect(existsSync(join(wikiDir(s), own)), own).toBe(false)
      }
      expect(r.ok).toBe(true)
    })
  })

  // ── Sanity: entity removal / basic content shape ────────────────────────────────────────────────────

  describe('entity removal + basic page shape', () => {
    it('removeFromWiki deletes a stale entity page, and publishEntity self-heals a tombstoned entity', async () => {
      const account = AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] })
      await writeAccount(s, 'acme', account)
      await publishEntity(s, 'account', 'acme')
      expect(existsSync(join(wikiDir(s), 'accounts', 'acme.md'))).toBe(true)

      await removeFromWiki(s, 'account', 'acme')
      expect(existsSync(join(wikiDir(s), 'accounts', 'acme.md'))).toBe(false)
    })

    it('every wiki page carries the Article 50 frontmatter marking', async () => {
      const account = AccountEntitySchema.parse({ id: 'acme', name: 'Acme', aliases: [] })
      await writeAccount(s, 'acme', account)
      await publishEntity(s, 'account', 'acme')
      const content = readFileSync(join(wikiDir(s), 'accounts', 'acme.md'), 'utf8')
      expect(content).toMatch(/ai_generated: true/)
      expect(content).toMatch(/generated_by: "asktoto\//)
      expect(content).toContain('AI-generated summary — verify before relying.')
    })

    it('publishIndexes writes index.md, AGENTS.md, and README.md', async () => {
      await publishIndexes(s)
      expect(existsSync(join(wikiDir(s), 'index.md'))).toBe(true)
      expect(existsSync(join(wikiDir(s), 'AGENTS.md'))).toBe(true)
      expect(existsSync(join(wikiDir(s), 'README.md'))).toBe(true)
      const agents = readFileSync(join(wikiDir(s), 'AGENTS.md'), 'utf8')
      expect(agents).toContain('File schema')
    })
  })
})
