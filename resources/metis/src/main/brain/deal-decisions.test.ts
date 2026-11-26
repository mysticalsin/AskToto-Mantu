import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { DealEntitySchema } from '@shared/brain'
import type { DealDecision } from '@shared/brain-decision'
import { brainDir, readDeal, writeDeal, setDealOutcome, purgeBrain } from './store'
import { setDealDecision } from './deal-decision-store'
import { DEAL_DECISIONS_FILE, readDealDecisions, readDealDecisionsReadOnly, recordDealDecision } from './deal-decisions'
import * as humanMarks from './human-marks'
import { readHumanMarks } from './human-marks'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { mergeEntities, readAliasMap, resolveEntitySlug } from './corrections'
import { mainLog } from '../logger'

vi.mock('electron')

/**
 * setDealDecision: the deal decision record (result, dates, reason) is a human capture that lives in the
 * `.brain/deal-decisions.json` sidecar, next to the legacy open/won/lost mark. Plants a deal straight onto a
 * temp .brain/ dir and drives the store function, in both storage modes (same split as outcome.test.ts).
 */
const decision = (overrides: Partial<DealDecision> = {}): DealDecision => ({
  result: 'lost',
  decided_on: '2026-03-10',
  opened_on: '2026-01-05',
  reason_category: 'price',
  reason: 'The client chose a cheaper incumbent.',
  evidence: ['2026-02-01-acme-call.md'],
  at: '2026-03-10T09:00:00.000Z',
  ...overrides
})

describe.each([
  ['plaintext', false],
  ['encrypted-at-rest', true]
])('setDealDecision (%s)', (_mode, encrypt) => {
  let folder: string
  let s: Settings
  const SLUG = 'acme-core-banking'

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-decision-test-'))
    s = { meetingsFolder: folder, encryptTranscripts: encrypt } as Settings
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const plant = async (): Promise<void> => {
    await writeDeal(s, SLUG, DealEntitySchema.parse({ name: 'Acme Core Banking', account: 'Acme' }))
  }

  it('round-trips a decision through the sidecar', async () => {
    await plant()
    const d = decision()
    await setDealDecision(s, SLUG, d)
    expect((await readDealDecisions(s)).decisions[SLUG]).toEqual(d)
    const raw = readFileSync(join(brainDir(s), DEAL_DECISIONS_FILE))
    if (encrypt) expect(raw.subarray(0, 8).toString('utf8')).toBe('ATKENC2\n')
    else expect(raw.toString('utf8')).toContain('"v": 1')
  })

  it.each([
    ['won', 'won'],
    ['lost', 'lost'],
    ['killed', 'lost'],
    ['no_bid', 'lost']
  ] as const)('result %s sets deal.outcome %s', async (result, outcome) => {
    await plant()
    const updated = await setDealDecision(s, SLUG, decision({ result }))
    expect(updated?.outcome).toBe(outcome)
    expect(readDeal(s, SLUG)?.outcome).toBe(outcome)
  })

  it('also writes the legacy human mark', async () => {
    await plant()
    await setDealDecision(s, SLUG, decision({ result: 'killed' }))
    expect((await readHumanMarks(s)).dealOutcomes[SLUG]?.outcome).toBe('lost')
  })

  it('null clears the deal to open, the sidecar entry and the legacy mark', async () => {
    await plant()
    await setDealDecision(s, SLUG, decision({ result: 'won' }))
    const cleared = await setDealDecision(s, SLUG, null)
    expect(cleared?.outcome).toBe('open')
    expect(readDeal(s, SLUG)?.outcome).toBe('open')
    expect((await readDealDecisions(s)).decisions[SLUG]).toBeUndefined()
    expect((await readHumanMarks(s)).dealOutcomes[SLUG]).toBeUndefined()
  })

  it('setDealOutcome drops a recorded decision, so a later plain change cannot resurrect it', async () => {
    await plant()
    await setDealDecision(s, SLUG, decision({ result: 'killed' }))
    await setDealOutcome(s, SLUG, 'open')
    expect((await readDealDecisions(s)).decisions[SLUG]).toBeUndefined()
    await setDealOutcome(s, SLUG, 'lost')
    expect((await readDealDecisions(s)).decisions[SLUG]).toBeUndefined()
  })

  it('setDealOutcome with an unchanged outcome keeps the recorded decision', async () => {
    await plant()
    await setDealDecision(s, SLUG, decision({ result: 'lost' }))
    await setDealOutcome(s, SLUG, 'lost')
    expect((await readDealDecisions(s)).decisions[SLUG]?.reason_category).toBe('price')
  })

  it('writes neither store when the human marks are unreadable', async () => {
    await plant()
    const spy = vi.spyOn(humanMarks, 'readHumanMarks').mockRejectedValueOnce(new Error('marks unreadable'))
    await expect(setDealDecision(s, SLUG, decision())).rejects.toThrow('marks unreadable')
    spy.mockRestore()
    expect(existsSync(join(brainDir(s), DEAL_DECISIONS_FILE))).toBe(false)
    expect(readDeal(s, SLUG)?.outcome).toBe('open')
  })

  it('writes neither store when the decisions file is unreadable', async () => {
    await plant()
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), JSON.stringify({ v: 2, decisions: {} }), 'utf8')
    await expect(setDealDecision(s, SLUG, decision())).rejects.toThrow('not readable on this device')
    expect((await readHumanMarks(s)).dealOutcomes[SLUG]).toBeUndefined()
    expect(readDeal(s, SLUG)?.outcome).toBe('open')
  })

  it('setDealOutcome with an unreadable decisions sidecar still changes the outcome and leaves the sidecar alone', async () => {
    await plant()
    const raw = JSON.stringify({ v: 2, decisions: {} })
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), raw, 'utf8')
    const warn = vi.spyOn(mainLog, 'warn')
    const updated = await setDealOutcome(s, SLUG, 'lost')
    expect(updated?.outcome).toBe('lost')
    expect(readDeal(s, SLUG)?.outcome).toBe('lost')
    expect((await readHumanMarks(s)).dealOutcomes[SLUG]?.outcome).toBe('lost')
    expect(readFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), 'utf8')).toBe(raw)
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(folder)
    warn.mockRestore()
  })

  it('setDealOutcome writes nothing, and keeps the decision, when the human marks are unreadable', async () => {
    await plant()
    await setDealDecision(s, SLUG, decision({ result: 'won' }))
    const spy = vi.spyOn(humanMarks, 'readHumanMarks').mockRejectedValueOnce(new Error('marks unreadable'))
    await expect(setDealOutcome(s, SLUG, 'open')).rejects.toThrow('marks unreadable')
    spy.mockRestore()
    expect((await readDealDecisions(s)).decisions[SLUG]?.result).toBe('won')
    expect(readDeal(s, SLUG)?.outcome).toBe('won')
    expect((await readHumanMarks(s)).dealOutcomes[SLUG]?.outcome).toBe('won')
  })

  it('returns null and records nothing for an unknown deal slug', async () => {
    expect(await setDealDecision(s, 'does-not-exist', decision())).toBeNull()
    expect(existsSync(join(brainDir(s), DEAL_DECISIONS_FILE))).toBe(false)
  })
})

describe('deal-decisions.json sidecar', () => {
  let folder: string
  let s: Settings
  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-deal-decisions-file-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const plant = async (): Promise<void> => {
    await writeDeal(s, 'acme', DealEntitySchema.parse({ name: 'Acme', account: 'Acme' }))
  }

  it('reads empty when the file is missing', async () => {
    expect(await readDealDecisions(s)).toEqual({ v: 1, decisions: {} })
  })

  it('an invalid sidecar is set aside and reads empty', async () => {
    await plant()
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), '{ not json', 'utf8')
    expect(await readDealDecisions(s)).toEqual({ v: 1, decisions: {} })
    expect(readdirSync(brainDir(s)).some((n) => n.startsWith('deal-decisions.corrupt-'))).toBe(true)
  })

  it('a sidecar without a decisions map is set aside too', async () => {
    await plant()
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), JSON.stringify({ v: 1, decisions: 'nope' }), 'utf8')
    expect(await readDealDecisions(s)).toEqual({ v: 1, decisions: {} })
    expect(readdirSync(brainDir(s)).some((n) => n.startsWith('deal-decisions.corrupt-'))).toBe(true)
  })

  it('an unknown envelope version is unavailable, never set aside', async () => {
    await plant()
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), JSON.stringify({ v: 2, decisions: {} }), 'utf8')
    await expect(readDealDecisions(s)).rejects.toThrow('not readable on this device')
    await expect(readDealDecisionsReadOnly(s)).rejects.toThrow('not readable on this device')
    expect(readdirSync(brainDir(s)).some((n) => n.startsWith('deal-decisions.corrupt-'))).toBe(false)
    expect(existsSync(join(brainDir(s), DEAL_DECISIONS_FILE))).toBe(true)
  })

  it('skips an invalid entry on read but keeps it verbatim when another decision is written', async () => {
    await plant()
    const bad = { result: 'maybe', note: 'from a newer build' }
    writeFileSync(
      join(brainDir(s), DEAL_DECISIONS_FILE),
      JSON.stringify({ v: 1, decisions: { other: bad, acme: decision() } }),
      'utf8'
    )
    expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual(['acme'])
    expect(readdirSync(brainDir(s)).some((n) => n.startsWith('deal-decisions.corrupt-'))).toBe(false)
    await recordDealDecision(s, 'acme', decision({ reason: 'Changed my mind.' }))
    const onDisk = JSON.parse(readFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), 'utf8'))
    expect(onDisk.decisions.other).toEqual(bad)
    expect(onDisk.decisions.acme.reason).toBe('Changed my mind.')
  })

  it('keeps unknown fields of a valid entry across a rewrite', async () => {
    await plant()
    writeFileSync(
      join(brainDir(s), DEAL_DECISIONS_FILE),
      JSON.stringify({ v: 1, decisions: { acme: { ...decision(), future_field: { a: 1 } } } }),
      'utf8'
    )
    await recordDealDecision(s, 'beta', decision())
    const onDisk = JSON.parse(readFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), 'utf8'))
    expect(onDisk.decisions.acme.future_field).toEqual({ a: 1 })
    expect(onDisk.decisions.beta.result).toBe('lost')
  })

  it('the read-only reader never sets a corrupt file aside, it reports unavailable', async () => {
    await plant()
    writeFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), '{ not json', 'utf8')
    await expect(readDealDecisionsReadOnly(s)).rejects.toThrow('not readable on this device')
    expect(readdirSync(brainDir(s)).some((n) => n.startsWith('deal-decisions.corrupt-'))).toBe(false)
    expect(readFileSync(join(brainDir(s), DEAL_DECISIONS_FILE), 'utf8')).toBe('{ not json')
  })

  it('the read-only reader returns the valid decisions', async () => {
    await plant()
    await recordDealDecision(s, 'acme', decision())
    expect((await readDealDecisionsReadOnly(s)).decisions.acme).toEqual(decision())
  })

  describe('after a deal is merged into another', () => {
    const resolve = (key: string): string => resolveEntitySlug(readAliasMap(s), 'deal', key)
    const plantMerged = async (): Promise<void> => {
      await writeDeal(s, 'alpha', DealEntitySchema.parse({ name: 'Alpha', account: 'Acme' }))
      await writeDeal(s, 'beta', DealEntitySchema.parse({ name: 'Beta', account: 'Acme' }))
      await setDealDecision(s, 'alpha', decision({ reason: 'Alpha reason.' }))
      expect((await mergeEntities(s, { kind: 'deal', fromId: 'alpha', intoId: 'beta' })).ok).toBe(true)
    }

    it('clearing the decision on the target also removes the merged-away entry', async () => {
      await plantMerged()
      await setDealDecision(s, 'beta', null, resolve)
      expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual([])
    })

    it('a plain outcome change on the target removes the merged-away entry', async () => {
      await plantMerged()
      await setDealOutcome(s, 'beta', 'lost', resolve)
      expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual([])
      await setDealOutcome(s, 'beta', 'lost')
      expect((await readDealDecisions(s)).decisions.alpha).toBeUndefined()
    })

    it('recording on the target stores one entry under the target key only', async () => {
      await plantMerged()
      await recordDealDecision(s, 'beta', decision({ reason: 'Beta reason.' }), resolve)
      const stored = (await readDealDecisions(s)).decisions
      expect(Object.keys(stored)).toEqual(['beta'])
      expect(stored.beta?.reason).toBe('Beta reason.')
    })

    it('leaves the entry of an unrelated deal alone', async () => {
      await plantMerged()
      await recordDealDecision(s, 'gamma', decision({ reason: 'Gamma reason.' }))
      await setDealDecision(s, 'beta', null, resolve)
      expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual(['gamma'])
    })
  })

  it('survives purgeBrain(rebuild) next to corrections.json', async () => {
    await plant()
    await setDealDecision(s, 'acme', decision())
    writeFileSync(join(brainDir(s), 'corrections.json'), '[]', 'utf8')

    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true })).toEqual({ ok: true })

    expect(readdirSync(brainDir(s)).sort()).toEqual(['corrections.json', 'deal-decisions.json', 'human-marks.json'])
    expect((await readDealDecisions(s)).decisions.acme?.reason_category).toBe('price')
    expect(readDeal(s, 'acme')).toBeNull()
  })

  it('purgeBrain(erase) removes the sidecar with everything else', async () => {
    await plant()
    await setDealDecision(s, 'acme', decision())
    expect(purgeBrain(s, { mode: 'erase' })).toEqual({ ok: true })
    expect(existsSync(brainDir(s))).toBe(false)
  })
})
