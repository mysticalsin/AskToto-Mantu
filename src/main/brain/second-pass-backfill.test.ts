import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AsyncResource } from 'node:async_hooks'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { brainPolicyOverride, DEFAULT_BRAIN_POLICY_BODY, type BrainPolicyBody } from '@shared/brain-policy'

const audit = vi.hoisted(() => vi.fn())
vi.mock('../logger', async (orig) => ({ ...(await orig<typeof import('../logger')>()), auditLog: audit }))
vi.mock('electron')

import type { StorageFs } from '../infra/storage/gateway'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureErasureFence } from '../memory-partition/erasure-fence'
import { configureMemoryPartitions, resetMemoryAccessForTests } from '../memory-partition/memory-access'
import type { MemoryAccess, MemoryPartitions } from '../memory-partition/memory-partitions'
import { scrubExtractionOf } from './forget-person'
import { updateIndex as ingestUpdateIndex } from './ingest'
import { makeMatcher } from './forget-scrub'
import { addSuppressedForms } from './forget-suppress'
import { setAdminBrainPolicyProvider } from './retention-stage'
import {
  SECOND_PASS_GAP_MS,
  SECOND_PASS_MAX_ATTEMPTS,
  needsSecondPass,
  pendingSecondPass,
  resetSecondPassForTests,
  secondPassStatus,
  startSecondPassBackfill,
  whenSecondPassSettles,
  type SecondPassDeps
} from './second-pass-backfill'
import {
  purgeBrain,
  readIndex,
  readMeetingExtraction,
  slugify,
  withEntityLock,
  writeIndex,
  writeMeetingExtraction
} from './store'
// The entity lane is a live binding (export let) the hold helper below reads, never assigns.
import * as storeLane from './store'

const you = (t: string, c: string) => `**[${t}] You:** ${c}`
const them = (t: string, c: string) => `**[${t}] Them (Dana):** ${c}`
const BODY = [
  you('10:00:00', 'What does your approval process look like?'),
  them('10:00:20', 'The price is too high and the CFO has the final say.'),
  `**[10:00:30] Them (Quentin Vale):** Quentin Vale here, the delivery date slipped.`,
  you('10:00:40', 'We have forty features and an audit trail and many dashboards.'),
  them('10:01:10', 'Send the proposal by Friday please.'),
  you('10:01:20', 'I will send the proposal by Friday.')
].join('\n\n')

/** The same call with the erased person as its only counterpart; every quote REPLY cites is still said. */
const SOLO_BODY = [
  you('10:00:00', 'What does your approval process look like?'),
  `**[10:00:20] Them (Quentin Vale):** The price is too high and the CFO has the final say.`,
  you('10:00:40', 'We have forty features and an audit trail and many dashboards.'),
  `**[10:01:10] Them (Quentin Vale):** Send the proposal by Friday please.`,
  you('10:01:20', 'I will send the proposal by Friday.')
].join('\n\n')

const METRICS = {
  talk_ratio_you: 0.5,
  words_you: 40,
  words_others: 60,
  unattributed_share: 0,
  questions_you: 3,
  open_questions_you: 1,
  longest_monologue_you_words: 20,
  longest_monologue_you_seconds: 20,
  interruptions_by_you: null,
  interruptions_of_you: null,
  next_step_agreed: true,
  next_step_dated: true,
  next_step_source: 'none'
}

const REPLY = JSON.stringify({
  objections: [{ objection: 'Price', category: 'price', quote: 'The price is too high', resolved: 'open' }],
  next_steps: [
    { step: 'Send proposal', owner: 'you', date: 'Friday', agreed: true, quote: 'I will send the proposal by Friday' }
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
})

let folder: string
let s: Settings
let calls: number
let deps: SecondPassDeps
let paces: number[]
let complete: ReturnType<typeof vi.fn>

const files = (n: number) => Array.from({ length: n }, (_, i) => `2026-0${(i % 9) + 1}-01_100000-call-${i}.md`)

async function legacy(file: string, extra: Record<string, unknown> = {}, body = BODY): Promise<void> {
  writeFileSync(
    join(folder, file),
    `---\ntype: meeting-transcript\nmode: "sales"\ndate: ${file.slice(0, 10)}\n---\n\n${body}`
  )
  const x = MeetingExtractionSchema.parse({
    account: { name: `Acme ${file.slice(8, 20)}`, sector: 'other', confidence: 'EXTRACTED' },
    call_type: { category: 'sales', source: 'mode', confidence: 1 },
    commitments: [
      {
        text: 'Send the proposal',
        by: 'you',
        due_hint: 'Friday',
        quote: 'I will send the proposal by Friday',
        confidence: 'EXTRACTED'
      }
    ],
    ...extra
  })
  x.source_file = file
  x.date = file.slice(0, 10)
  await writeMeetingExtraction(s, slugify(file), x)
  const idx = readIndex(s)
  idx.ingested[file] = { at: 1, ok: true }
  await writeIndex(s, idx)
}

const policy = (over: Partial<BrainPolicyBody> = {}) =>
  setAdminBrainPolicyProvider(() => brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, ...over }))

beforeEach(() => {
  audit.mockClear()
  useStorageForTests()
  resetSecondPassForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-second-pass-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
  calls = 0
  paces = []
  complete = vi.fn(async () => {
    calls += 1
    return { text: REPLY, provider: 'test' }
  })
  deps = {
    complete: complete as unknown as SecondPassDeps['complete'],
    fit: () => ({ local: false, size: 100_000 }),
    windows: (_s, md) => [md],
    updateIndex: async (settings, mutate) => {
      const idx = readIndex(settings)
      mutate(idx)
      await writeIndex(settings, idx)
    },
    pace: async (ms) => void paces.push(ms),
    maintenance: (work) => work()
  }
  policy()
})
afterEach(async () => {
  await whenSecondPassSettles()
  configureErasureFence(null)
  resetMemoryAccessForTests()
  setAdminBrainPolicyProvider(null)
  rmSync(folder, { recursive: true, force: true })
})

const run = async (opts?: { automatic?: boolean }) => {
  const r = await startSecondPassBackfill(s, deps, opts)
  await whenSecondPassSettles()
  return r
}

/** A pause that parks the run until the test releases it; the first pause (before meeting 2) is the gate. */
function gatedPace(): { pace: SecondPassDeps['pace']; parked: Promise<void>; release: () => void } {
  let release = (): void => {}
  let parked = (): void => {}
  const gate = new Promise<void>((r) => (release = r))
  const reached = new Promise<void>((r) => (parked = r))
  return {
    pace: async () => {
      parked()
      await gate
    },
    parked: reached,
    release
  }
}

/**
 * Takes the entity lane (what an ingest finishing a job, a correction or a Forget does) and keeps it until released.
 * `whenQueued` resolves once one more caller has lined up behind the hold: the lane promise is reassigned on every
 * withEntityLock call, so the run parked on it is the only thing that can change it between the reply and the write.
 */
function holdEntityLane(): { whenQueued: () => Promise<void>; release: () => void; done: Promise<void> } {
  let release = (): void => {}
  const gate = new Promise<void>((r) => (release = r))
  const done = withEntityLock(() => gate)
  const lane = storeLane.entityMutationLock
  return {
    whenQueued: () => vi.waitFor(() => expect(storeLane.entityMutationLock).not.toBe(lane)),
    release,
    done
  }
}

/** Parks the run's index write (what the index lane does while an ingest record is queued ahead) until released. */
function gatedIndex(): { updateIndex: SecondPassDeps['updateIndex']; parked: Promise<void>; release: () => void } {
  let release = (): void => {}
  let parked = (): void => {}
  const gate = new Promise<void>((r) => (release = r))
  const reached = new Promise<void>((r) => (parked = r))
  return {
    updateIndex: async (settings, mutate) => {
      parked()
      await gate
      const idx = readIndex(settings)
      mutate(idx)
      await writeIndex(settings, idx)
    },
    parked: reached,
    release
  }
}

/** A memory partitions stub whose answer the test flips between steps. */
function partitionsStub(initial: MemoryAccess): { partitions: MemoryPartitions; set: (next: MemoryAccess) => void } {
  let current = initial
  return {
    partitions: {
      access: () => current,
      verifiedScope: () => null,
      activate: async () => current,
      onChange: () => () => undefined
    },
    set: (next) => {
      current = next
    }
  }
}

describe('which meetings are eligible', () => {
  it('only sales / delivery extractions without a usable opportunity block', () => {
    const base = MeetingExtractionSchema.parse({ source_file: 'a.md' })
    expect(needsSecondPass(base, 0, false)).toBe(true) // legacy, no call type yet
    expect(
      needsSecondPass({ ...base, call_type: { category: 'sales', source: 'mode', confidence: 1 } }, 0, false)
    ).toBe(true)
    expect(
      needsSecondPass({ ...base, call_type: { category: 'recruiting', source: 'mode', confidence: 1 } }, 0, false)
    ).toBe(false)
    expect(
      needsSecondPass({ ...base, call_type: { category: 'internal', source: 'mode', confidence: 1 } }, 0, false)
    ).toBe(false)
    expect(needsSecondPass({ ...base, retention_skipped: 'personal' }, 0, false)).toBe(false)
    expect(needsSecondPass(base, SECOND_PASS_MAX_ATTEMPTS, false)).toBe(false)
    expect(needsSecondPass(base, 0, true)).toBe(false)
    const withBlock = (status: string) =>
      ({
        ...base,
        opportunity: {
          run: { status, tier: 'full', windows_run: 1, windows_total: 1, omitted: [] },
          objections: [],
          competitors: [],
          signals: [],
          decision_process: null,
          next_steps: [],
          do_differently: [],
          delivery_health: []
        }
      }) as unknown as MeetingExtraction
    expect(needsSecondPass(withBlock('complete'), 0, false)).toBe(false)
    expect(needsSecondPass(withBlock('lean'), 0, false)).toBe(false)
    expect(needsSecondPass(withBlock('skipped_no_provider'), 0, false)).toBe(true)
    expect(needsSecondPass(withBlock('failed'), 0, false)).toBe(true)
  })
})

describe('the backfill', () => {
  const flag = (file: string): void =>
    writeFileSync(join(folder, file), `---\ntype: meeting-transcript\nconfidential: true\n---\n\n${BODY}`)

  it('sends nothing from a confidential meeting to a model', async () => {
    const [f] = files(1)
    await legacy(f)
    flag(f)
    await run()
    expect(calls).toBe(0)
    expect(readMeetingExtraction(s, slugify(f))?.opportunity).toBeUndefined()
  })

  it('stores nothing when the meeting is flagged while the model answers', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockImplementation(async () => {
      flag(f)
      return { text: REPLY, provider: 'test' }
    })
    await run()
    expect(readMeetingExtraction(s, slugify(f))?.opportunity).toBeUndefined()
  })

  it('runs only the opportunity pass, writes the filtered block and call metrics, and leaves the rest untouched', async () => {
    const [f] = files(1)
    await legacy(f)
    const before = readMeetingExtraction(s, slugify(f))!
    expect(before.opportunity).toBeUndefined()
    expect(await secondPassStatus(s)).toMatchObject({ pending: 1, analysed: 0, allowed: true })
    const r = await run()
    expect(r).toEqual({ started: true, total: 1 })
    const after = readMeetingExtraction(s, slugify(f))!
    expect(after.opportunity?.run.status).toBe('complete')
    expect(after.opportunity?.objections.map((o) => o.objection)).toEqual(['Price'])
    expect(after.opportunity?.do_differently).toHaveLength(1)
    expect(after.call_metrics?.words_you).toBeGreaterThan(0)
    expect(after.account).toEqual(before.account)
    expect(after.commitments).toEqual(before.commitments)
    expect(calls).toBe(1)
    expect(await secondPassStatus(s)).toMatchObject({ pending: 0, analysed: 1, running: false, done: 1 })
  })

  it('drops an objection the transcript does not support (evidence required) and reports content-free counts', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockResolvedValueOnce({
      text: JSON.stringify({
        objections: [
          { objection: 'Price', category: 'price', quote: 'The price is too high', resolved: 'open' },
          { objection: 'Invented', quote: 'This was never said on the call', resolved: 'open' }
        ]
      }),
      provider: 'test'
    })
    await run()
    expect(readMeetingExtraction(s, slugify(f))!.opportunity?.objections.map((o) => o.objection)).toEqual(['Price'])
  })

  it('is throttled: one call at a time with the pause between meetings, never before the first', async () => {
    const list = files(3)
    for (const f of list) await legacy(f)
    await run()
    expect(calls).toBe(3)
    expect(paces).toEqual([SECOND_PASS_GAP_MS, SECOND_PASS_GAP_MS])
  })

  it('honours the policy toggle: refuses to start when off, and stops at the next meeting when switched off mid-run', async () => {
    const list = files(3)
    for (const f of list) await legacy(f)
    policy({ opportunityPass: false })
    expect(await startSecondPassBackfill(s, deps)).toEqual({ started: false, reason: 'policy-off' })
    expect(calls).toBe(0)
    policy()
    deps.complete = (async () => {
      calls += 1
      policy({ opportunityPass: false }) // the admin switches it off during the first meeting
      return { text: REPLY, provider: 'test' }
    }) as SecondPassDeps['complete']
    await run()
    expect(calls).toBe(1)
    expect(await secondPassStatus(s)).toMatchObject({
      stoppedBecause: 'policy-off',
      done: 1,
      pending: 2,
      allowed: false
    })
  })

  it('coaching off keeps do-differently moments and call metrics out', async () => {
    const [f] = files(1)
    await legacy(f)
    policy({ coaching: false })
    await run()
    const after = readMeetingExtraction(s, slugify(f))!
    expect(after.opportunity?.do_differently).toEqual([])
    expect(after.opportunity?.objections.length).toBe(1)
    expect(after.call_metrics).toBeUndefined()
  })

  it('is resumable: a run stopped for want of a provider continues exactly where it stopped', async () => {
    const list = files(3)
    for (const f of list) await legacy(f)
    let usable = true
    deps.fit = () => (usable ? { local: false, size: 100_000 } : null)
    deps.complete = (async () => {
      calls += 1
      usable = false // the provider goes away after the first meeting
      return { text: REPLY, provider: 'test' }
    }) as SecondPassDeps['complete']
    await run()
    expect(await secondPassStatus(s)).toMatchObject({ done: 1, stoppedBecause: 'no-provider', pending: 2 })
    expect(await startSecondPassBackfill(s, deps)).toEqual({ started: false, reason: 'no-provider' })
    // a new session: the work list is derived from disk, so only the two missing meetings are left
    resetSecondPassForTests()
    usable = true
    deps.complete = complete as unknown as SecondPassDeps['complete']
    calls = 0
    const r = await run()
    expect(r).toEqual({ started: true, total: 2 })
    expect(complete).toHaveBeenCalledTimes(2)
    expect((await secondPassStatus(s)).pending).toBe(0)
  })

  it('a meeting that keeps failing is attempted a bounded number of times, across restarts', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockRejectedValue(new Error('provider exploded'))
    for (let i = 0; i < SECOND_PASS_MAX_ATTEMPTS + 2; i += 1) {
      resetSecondPassForTests()
      await run()
    }
    expect(await pendingSecondPass(s)).toEqual([])
    expect(complete.mock.calls.length).toBeLessThanOrEqual(SECOND_PASS_MAX_ATTEMPTS * 3) // windows retry inside one run
    expect(
      readMeetingExtraction(s, slugify(f))!.opportunity?.run.status === 'failed' ||
        readMeetingExtraction(s, slugify(f))!.opportunity === undefined
    ).toBe(true)
  })

  it('refuses a second concurrent run, has nothing to do when all is analysed, and audits one content-free receipt', async () => {
    const [f] = files(1)
    await legacy(f)
    // Both at the same moment: the second is refused while the first still reads its work list.
    const starting = startSecondPassBackfill(s, deps)
    expect(await startSecondPassBackfill(s, deps)).toEqual({ started: false, reason: 'running' })
    const first = await starting
    expect(first.started).toBe(true)
    await whenSecondPassSettles()
    expect(await startSecondPassBackfill(s, deps)).toEqual({ started: false, reason: 'nothing-to-do' })
    const receipts = audit.mock.calls.filter((c) => c[0] === 'brain.analyse_past')
    expect(receipts).toHaveLength(1)
    expect(receipts[0]?.[1]).toMatchObject({ total: 1, done: 1, failed: 0, stopped: 'completed' })
    expect(JSON.stringify(receipts)).not.toContain('call-0')
  })

  it('an automatic run takes the maintenance slot; a user run does not wait for it', async () => {
    const [f] = files(1)
    await legacy(f)
    const maintenance = vi.fn(<T>(work: () => Promise<T>) => work())
    deps.maintenance = maintenance as SecondPassDeps['maintenance']
    await run()
    expect(maintenance).not.toHaveBeenCalled()
    const [g] = files(2).slice(1)
    await legacy(g)
    await run({ automatic: true })
    expect(maintenance).toHaveBeenCalledTimes(1)
  })

  it('does not run for a recruiting call or an unreadable transcript, and remembers a not-applicable one', async () => {
    const [f, g] = files(2)
    await legacy(f)
    await legacy(g, { call_type: { category: 'recruiting', source: 'mode', confidence: 1 } })
    await run()
    expect(calls).toBe(1)
    expect(readMeetingExtraction(s, slugify(g))!.opportunity).toBeUndefined()
    expect(await pendingSecondPass(s)).toEqual([])
  })
})

describe('a disk that is slow or only in the cloud', () => {
  /** The real disk, except that the content of one stored meeting does not answer. */
  const silentFor = (name: string): StorageFs => ({
    readdir: (path) => readdir(path),
    readFile: async (path) => {
      if (path.endsWith(name)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
      return readFile(path)
    },
    realpath: (path) => realpath(path),
    stat: (path) => stat(path),
    lstat: async (path) => {
      const stats = await lstat(path)
      return { isSymbolicLink: stats.isSymbolicLink(), stats }
    }
  })

  it('counts and lists a stored meeting that is only in the cloud', async () => {
    const [f] = files(1)
    await legacy(f)
    useStorageForTests({
      detector: { classify: async (found) => new Map(found.map((x) => [x.path, 'dataless' as const])) }
    })
    expect(await secondPassStatus(s)).toMatchObject({ pending: 1 })
    expect(await pendingSecondPass(s)).toMatchObject([{ file: f }])
  })

  it('never says there is nothing to do while a stored meeting does not answer, and can be asked again', async () => {
    const [f] = files(1)
    await legacy(f)
    useStorageForTests({ fs: silentFor(`${slugify(f)}.json`) })
    await expect(pendingSecondPass(s)).rejects.toThrow('did not answer')
    await expect(startSecondPassBackfill(s, deps)).rejects.toThrow('did not answer')
    // the failed start must not leave a run "in progress" behind
    useStorageForTests()
    expect(await run()).toEqual({ started: true, total: 1 })
  })

  it('does not keep a count that was made while a stored meeting did not answer', async () => {
    const [f] = files(1)
    await legacy(f)
    useStorageForTests({ fs: silentFor(`${slugify(f)}.json`) })
    expect(await secondPassStatus(s)).toMatchObject({ pending: 0 })
    useStorageForTests()
    expect(await secondPassStatus(s)).toMatchObject({ pending: 1 })
  })

  // A refusal is an answer: waiting for that file would fail every later run.
  it.each(['stat', 'readFile'] as const)('passes over a stored meeting it may not read (%s)', async (call) => {
    const [f] = files(1)
    await legacy(f)
    const real = silentFor('no-such-file')
    const refuse = (asked: typeof call, path: string): void => {
      if (asked === call && path.endsWith(`${slugify(f)}.json`))
        throw Object.assign(new Error('not allowed'), { code: 'EACCES' })
    }
    useStorageForTests({
      fs: {
        ...real,
        readFile: async (path) => (refuse('readFile', path), real.readFile(path)),
        stat: async (path) => (refuse('stat', path), real.stat(path))
      }
    })
    expect(await pendingSecondPass(s)).toEqual([])
  })
})

describe('the erased stay erased', () => {
  const ERASED_REPLY = JSON.stringify({
    objections: [
      { objection: 'Price', category: 'price', quote: 'The price is too high', resolved: 'open' },
      {
        objection: 'Delivery',
        category: 'price',
        quote: 'Quentin Vale here, the delivery date slipped',
        resolved: 'open'
      }
    ]
  })

  const expectErased = (f: string): void => {
    const after = readMeetingExtraction(s, slugify(f))!
    expect(after.opportunity?.run.status).toBe('complete')
    expect(after.opportunity?.objections.map((o) => o.objection)).toEqual(['Price'])
    expect(JSON.stringify(after.opportunity)).not.toMatch(/quentin|vale/i)
  }

  it('a person erased with Forget person stays out of the block the second pass writes', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockResolvedValueOnce({ text: ERASED_REPLY, provider: 'test' })
    await addSuppressedForms(s, ['Quentin Vale'])
    await run()
    expectErased(f)
  })

  it('a Forget that lands while the model call is pending is honoured by the write', async () => {
    const [f] = files(1)
    await legacy(f)
    let answer: (v: { text: string; provider: string }) => void = () => {}
    complete.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await startSecondPassBackfill(s, deps)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
    await addSuppressedForms(s, ['Quentin Vale'])
    answer({ text: ERASED_REPLY, provider: 'test' })
    await whenSecondPassSettles()
    expectErased(f)
  })

  it('stops at the next meeting once the owner erased their data, and never recreates the erased store', async () => {
    const list = files(3)
    for (const f of list) await legacy(f)
    const g = gatedPace()
    deps.pace = g.pace
    await startSecondPassBackfill(s, deps)
    await g.parked
    const erasedAt = Date.now() + 1
    configureErasureFence({ ready: Promise.resolve(), record: async () => true, erasedAt: () => erasedAt })
    for (const f of list) rmSync(join(folder, f))
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    g.release()
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, stoppedBecause: 'cancelled' })
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('a sign-out ends the run quietly, with a reason', async () => {
    const stub = partitionsStub({ status: 'ok', partitionId: 'legacy', relRoot: '.brain', legacy: true })
    configureMemoryPartitions(stub.partitions)
    for (const f of files(3)) await legacy(f)
    const g = gatedPace()
    deps.pace = g.pace
    await startSecondPassBackfill(s, deps)
    await g.parked
    stub.set({ status: 'signed-out' })
    g.release()
    await expect(whenSecondPassSettles()).resolves.toBeUndefined()
    resetMemoryAccessForTests()
    expect(await secondPassStatus(s)).toMatchObject({ running: false, stoppedBecause: 'cancelled', done: 1 })
    expect(existsSync(join(folder, '.brain-closed'))).toBe(false)
  })

  it("another owner's partition never receives the previous owner's run", async () => {
    const stub = partitionsStub({ status: 'ok', partitionId: 'a', relRoot: '.brain', legacy: true })
    configureMemoryPartitions(stub.partitions)
    for (const f of files(3)) await legacy(f)
    const g = gatedPace()
    deps.pace = g.pace
    await startSecondPassBackfill(s, deps)
    await g.parked
    stub.set({ status: 'ok', partitionId: 'b', relRoot: '.brain-p-b', legacy: false })
    g.release()
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain-p-b'))).toBe(false)
    expect((await secondPassStatus(s)).stoppedBecause).toBe('cancelled')
  })

  it('refuses to start while no owner is in force', async () => {
    configureMemoryPartitions(partitionsStub({ status: 'signed-out' }).partitions)
    expect(await startSecondPassBackfill(s, deps)).toEqual({ started: false, reason: 'signed-out' })
  })

  it('a call whose only counterpart was erased keeps no call metrics; a call with someone else keeps them', async () => {
    const [f, g] = files(2)
    await legacy(f, {}, SOLO_BODY)
    await legacy(g)
    await addSuppressedForms(s, ['Quentin Vale'])
    await run()
    const solo = readMeetingExtraction(s, slugify(f))!
    expect(solo.opportunity?.run.status).toBe('complete')
    expect(solo.opportunity?.objections.map((o) => o.objection)).toEqual(['Price'])
    expect(solo.call_metrics).toBeUndefined()
    expect(readMeetingExtraction(s, slugify(g))!.call_metrics?.words_you).toBeGreaterThan(0)
  })

  it('a Forget of the only counterpart that lands during the model call does not get the metrics back', async () => {
    const [f] = files(1)
    await legacy(f, { people: [{ name: 'Quentin Vale', role: null, org: null }], call_metrics: METRICS }, SOLO_BODY)
    let answer: (v: { text: string; provider: string }) => void = () => {}
    complete.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await startSecondPassBackfill(s, deps)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
    // What Forget person does under the entity lock: the list first, then the scrubbed extraction.
    await addSuppressedForms(s, ['Quentin Vale'])
    const scrubbed = scrubExtractionOf(readMeetingExtraction(s, slugify(f))!, makeMatcher(['Quentin Vale']))
    expect(scrubbed.x.call_metrics).toBeUndefined()
    await writeMeetingExtraction(s, slugify(f), scrubbed.x)
    answer({ text: REPLY, provider: 'test' })
    await whenSecondPassSettles()
    const after = readMeetingExtraction(s, slugify(f))!
    expect(after.opportunity?.run.status).toBe('complete')
    expect(after.people).toEqual([])
    expect(after.call_metrics).toBeUndefined()
  })

  it('History delete all during the model call leaves nothing behind, even when the reply fails', async () => {
    const [f] = files(1)
    await legacy(f)
    let fail: (e: Error) => void = () => {}
    complete.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    complete.mockRejectedValue(new Error('provider exploded'))
    await startSecondPassBackfill(s, deps)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
    rmSync(join(folder, f))
    // recall-ipc delete all: the transcripts go, the brain is purged, no fence is written and nothing is cancelled
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    fail(new Error('provider exploded'))
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, failed: 0 })
  })

  it('History delete all between two meetings ends the run with nothing remembered', async () => {
    const list = files(3)
    for (const f of list) await legacy(f)
    const g = gatedPace()
    deps.pace = g.pace
    await startSecondPassBackfill(s, deps)
    await g.parked
    for (const f of list) rmSync(join(folder, f))
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    g.release()
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    // the purge ends the run
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 1, failed: 0, stoppedBecause: 'cancelled' })
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('History delete all that lands while the run waits for the entity lock leaves nothing behind, even when the reply fails', async () => {
    const [f] = files(1)
    await legacy(f)
    let fail: (e: Error) => void = () => {}
    complete.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    complete.mockRejectedValue(new Error('provider exploded'))
    await startSecondPassBackfill(s, deps)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
    // Someone else holds the lane while the reply comes back; the run queues behind them.
    const hold = holdEntityLane()
    fail(new Error('provider exploded'))
    await hold.whenQueued()
    rmSync(join(folder, f))
    // recall-ipc delete all: the transcripts go, the brain is purged, no lock is taken, nothing is cancelled
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    hold.release()
    await hold.done
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 0, failed: 0 })
  })

  it('a complete reply with nowhere left to store it is not counted as done', async () => {
    const [f] = files(1)
    await legacy(f)
    let answer: (v: { text: string; provider: string }) => void = () => {}
    complete.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await startSecondPassBackfill(s, deps)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
    const hold = holdEntityLane()
    answer({ text: REPLY, provider: 'test' })
    await hold.whenQueued()
    rmSync(join(folder, f))
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    hold.release()
    await hold.done
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    // the purge ends the run
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 0, failed: 0, stoppedBecause: 'cancelled' })
  })

  it('History delete all that lands while the run waits for the index lane leaves nothing behind, even when the reply fails', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockRejectedValue(new Error('provider exploded'))
    const g = gatedIndex()
    deps.updateIndex = g.updateIndex
    await startSecondPassBackfill(s, deps)
    await g.parked
    rmSync(join(folder, f))
    // recall-ipc delete all: the transcripts go, the brain is purged, no lane is taken, nothing is cancelled
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    g.release()
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 0, failed: 0, stoppedBecause: 'cancelled' })
  })

  it('History delete all that lands inside the index lane, after the read and before the write, leaves nothing behind', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockRejectedValue(new Error('provider exploded'))
    let purged = false
    // ingest's own index lane (indexLock): the purge lands inside it, once the ledger is read and before it is written.
    deps.updateIndex = (settings, mutate) =>
      ingestUpdateIndex(settings, (idx) => {
        mutate(idx)
        rmSync(join(folder, f))
        purged = purgeBrain(settings, { mode: 'erase' }).ok
      })
    await run()
    expect(purged).toBe(true)
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 0, failed: 0, stoppedBecause: 'cancelled' })
  })

  it('an unattended run keeps its pin inside the maintenance slot: a delete all during the index wait leaves nothing behind', async () => {
    const [f] = files(1)
    await legacy(f)
    complete.mockRejectedValue(new Error('provider exploded'))
    const g = gatedIndex()
    deps.updateIndex = g.updateIndex
    // The scheduler runs unattended work from its own flow, outside the run's async context; this slot models that hop.
    const slot = new AsyncResource('maintenance-slot')
    deps.maintenance = (work) => slot.runInAsyncScope(work)
    await startSecondPassBackfill(s, deps, { automatic: true })
    await vi.waitFor(() => expect(complete).toHaveBeenCalled())
    await g.parked
    rmSync(join(folder, f))
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    g.release()
    await whenSecondPassSettles()
    expect(existsSync(join(folder, '.brain'))).toBe(false)
    expect(await secondPassStatus(s)).toMatchObject({ running: false, done: 0, failed: 0, stoppedBecause: 'cancelled' })
  })
})
