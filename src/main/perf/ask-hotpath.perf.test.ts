/**
 * Ask hot-path latency harness (benchmark only, never imported by production code).
 * Prints a JSON table to stdout; asserts nothing about speed. Run: npx vitest run src/main/perf/ask-hotpath.perf.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { PersonEntitySchema, AccountEntitySchema, DealEntitySchema } from '@shared/brain'
import { redactSecrets } from '@shared/redact'
import { detectLanguage } from '@shared/lang-id'
import { vadWindowsFromPcm } from '@shared/vad'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { routeTier } from '@shared/routing'
import { buildSystemParts } from '../personas'
import { userText } from '../llm/shared'
import { planAsk } from '../ask-route'

vi.mock('electron')

import {
  buildBrainContextWithSources,
  areBrainContextRecordsCurrent,
  areBrainContextSourcesCurrent,
  resetMatchKeyCacheForTests
} from '../brain/context'
import { createBrainContextEnvelope } from '../brain/context-envelope'
import type { BrainContextOwner } from '../brain/context-envelope'
import { createBrainContextDispatch } from '../brain/context-dispatch'
import { writePerson, writeAccount, writeDeal, readIndex, writeIndex, listEntities, readPerson, readAccount, readDeal } from '../brain/store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'

const out: Record<string, number | string> = {}
const N_PEOPLE = 700
const N_ACCOUNTS = 700
const N_DEALS = 600
const N_MEETINGS = Number(process.env.PERF_MEETINGS || 300)
const LEGACY = process.env.PERF_LEGACY === '1' // the pre-fix handler sequence: a source proof right after the read
const MEETING_BYTES = 20 * 1024

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}
async function time<T>(label: string, n: number, fn: () => Promise<T> | T): Promise<T> {
  const xs: number[] = []
  let last!: T
  for (let i = 0; i < n; i++) {
    const t = performance.now()
    last = await fn()
    xs.push(performance.now() - t)
  }
  out[label] = Math.round(median(xs) * 100) / 100
  return last
}

describe('ask hot path latency', () => {
  it('brain retrieval + proofs + dispatch on a ~2000 entity / 300 meeting brain', async () => {
    useStorageForTests()
    configureMeetingSpeechReadLimitBytes(8 * 1024 * 1024)
    const folder = mkdtempSync(join(tmpdir(), 'perf-brain-'))
    const s = { meetingsFolder: folder } as Settings
    const rootId = createHash('sha256').update(realpathSync(folder), 'utf8').digest('hex')
    const digests: string[] = []
    const ingested: Record<string, { at: number; ok: boolean; sourceRootId: string; sourceDigest: string }> = {}
    for (let i = 0; i < N_MEETINGS; i++) {
      const name = `m${String(i).padStart(4, '0')}.md`
      const body = `# Meeting ${i}\n` + randomBytes(MEETING_BYTES / 2).toString('hex')
      writeFileSync(join(folder, name), body)
      const d = createHash('sha256').update(body).digest('hex')
      digests.push(d)
      ingested[name] = { at: 1, ok: true, sourceRootId: rootId, sourceDigest: d }
    }
    const meetingsFor = (i: number) =>
      [0, 1, 2].map((k) => ({
        file: `m${String((i * 3 + k) % N_MEETINGS).padStart(4, '0')}.md`,
        date: '2026-06-01',
        title: 'Call',
        sourceRootId: rootId
      }))
    const first = ['maria', 'nadia', 'tom', 'priya', 'lars', 'chen', 'ana', 'omar', 'zoe', 'ivan']
    const last = ['silva', 'haddad', 'becker', 'raman', 'jensen', 'wei', 'costa', 'khan', 'park', 'novak']
    const personSlug = (i: number) => `${first[i % 10]}-${last[Math.floor(i / 10) % 10]}-${i}`
    const t0 = performance.now()
    for (let i = 0; i < N_PEOPLE; i++) {
      const slug = personSlug(i)
      await writePerson(s, slug, PersonEntitySchema.parse({ id: slug, name: slug, aliases: [], meetings: meetingsFor(i) }))
    }
    for (let i = 0; i < N_ACCOUNTS; i++) {
      const slug = `acct-corp-${i}`
      await writeAccount(s, slug, AccountEntitySchema.parse({ id: slug, name: slug, meetings: meetingsFor(i) }))
    }
    for (let i = 0; i < N_DEALS; i++) {
      const slug = `deal-prog-${i}`
      await writeDeal(s, slug, DealEntitySchema.parse({ id: slug, name: slug, meetings: meetingsFor(i) }))
    }
    await settleBrainWritesForTests()
    await writeIndex(s, { ...readIndex(s), ingested })
    await settleBrainWritesForTests()
    out['setup_ms'] = Math.round(performance.now() - t0)
    out['meetings'] = N_MEETINGS

    const question = `what did ${personSlug(5)} and ${personSlug(77)} say about acct-corp-12 and deal-prog-30, also ${personSlug(250)} on acct-corp-400`
    // Longest stretch the main thread was held while an ask ran (a synchronous match-key build shows as one long gap).
    const withLoopGap = async <T,>(label: string, fn: () => Promise<T>): Promise<T> => {
      let last = performance.now()
      let gap = 0
      let on = true
      const tick = (): void => {
        const now = performance.now()
        gap = Math.max(gap, now - last)
        last = now
        if (on) setImmediate(tick)
      }
      tick()
      const t = performance.now()
      const r = await fn()
      out[`${label}_ms`] = Math.round(performance.now() - t)
      on = false
      await new Promise((res) => setImmediate(res))
      out[`${label}_max_loop_gap_ms`] = Math.round(gap)
      return r
    }
    // The match-key build alone: the old synchronous way (every entity read on the main thread, as the base tree did on
    // the first ask after a change) against the async build the new tree runs ahead of the ask.
    const tSync = performance.now()
    for (const slug of listEntities(s, 'person')) readPerson(s, slug)
    for (const slug of listEntities(s, 'account')) readAccount(s, slug)
    for (const slug of listEntities(s, 'deal')) readDeal(s, slug)
    out['match_key_build_sync_ms'] = Math.round(performance.now() - tSync)
    const prewarmCold = (await import('../brain/context') as { prewarmBrainMatchKeys?: (s: Settings) => Promise<void> }).prewarmBrainMatchKeys
    if (prewarmCold) {
      resetMatchKeyCacheForTests()
      await withLoopGap('match_key_build_async', () => prewarmCold(s))
    }
    resetMatchKeyCacheForTests()
    const tc = performance.now()
    const cold = await withLoopGap('brain_cold_ask', () => buildBrainContextWithSources(s, question))
    out['brain_build_cold_ms'] = Math.round(performance.now() - tc)
    out['brain_matched_records'] = cold.recordFingerprints?.length ?? 0
    out['brain_source_refs'] = cold.sourceReferences.length
    out['dbg_ingested'] = Object.keys(readIndex(s).ingested).length
    out['dbg_complete'] = String(cold.sourceReferencesComplete) + '/' + String(cold.recordFingerprintsComplete) + '/' + String(cold.matched)
    await time('brain_build_warm_ms', 15, () => buildBrainContextWithSources(s, question))
    // First ask after a brain change (a writer lands), without and with the background prewarm having run.
    const changed = PersonEntitySchema.parse({ id: personSlug(5), name: personSlug(5), aliases: ['alias-x'], meetings: meetingsFor(5) })
    await writePerson(s, personSlug(5), changed)
    await withLoopGap('brain_first_ask_after_change', () => buildBrainContextWithSources(s, question))
    await writePerson(s, personSlug(5), { ...changed, aliases: ['alias-y'] })
    const prewarm = (await import('../brain/context') as { prewarmBrainMatchKeys?: (s: Settings) => Promise<void> }).prewarmBrainMatchKeys
    if (prewarm) {
      await prewarm(s)
      await withLoopGap('brain_first_ask_after_change_prewarmed', () => buildBrainContextWithSources(s, question))
    }
    const hit = await buildBrainContextWithSources(s, question)
    await time('proof_sources_ms', 10, () => areBrainContextSourcesCurrent(s, hit.sourceReferences))
    await time('proof_records_ms', 10, () => areBrainContextRecordsCurrent(s, hit.recordFingerprints))

    const owner: BrainContextOwner = { authSessionGeneration: 1, contextRevision: 1, brainRevision: 1, profileKey: 'a'.repeat(64) }
    // The exact serial sequence the ask handler runs before a provider call, with a fake provider that answers at once.
    const pipeline = async (): Promise<{ dispatchAt: number; firstTokenAt: number }> => {
      const t = performance.now()
      const streams = new Map<string, { abort: () => void }>()
      const req: { id: string; brainContext?: string } = { id: 'x' }
      const d = createBrainContextDispatch({ getSettings: () => s, currentOwner: () => owner, req, streams, onError: () => {} })
      const hold = d.hold()
      const h = await buildBrainContextWithSources(s, question)
      const ok = !LEGACY || !h.matched || (await areBrainContextSourcesCurrent(s, h.sourceReferences))
      d.set(ok ? createBrainContextEnvelope(owner, h) : createBrainContextEnvelope(owner, { ...h, matched: false }))
      hold.release()
      return await new Promise((resolve) => {
        d.dispatch(undefined, () => {
          const dispatchAt = performance.now() - t
          // fake provider: first token immediately
          queueMicrotask(() => resolve({ dispatchAt, firstTokenAt: performance.now() - t }))
        })
      })
    }
    const runs: { dispatchAt: number; firstTokenAt: number }[] = []
    for (let i = 0; i < 10; i++) runs.push(await pipeline())
    out['pipeline_submit_to_dispatch_ms'] = Math.round(median(runs.map((r) => r.dispatchAt)) * 100) / 100
    out['pipeline_submit_to_first_token_ms'] = Math.round(median(runs.map((r) => r.firstTokenAt)) * 100) / 100

    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }, 600_000)

  it('redaction, language id, VAD CPU', async () => {
    const chunk = 'Contact john.doe@example.com or +33 6 12 34 56 78. Token sk-abcdefghijklmnopqrstuvwxyz123456 and IBAN FR7630006000011234567890189. Regular text about the quarterly pipeline review follows here. '
    let text = ''
    while (text.length < 20 * 1024) text += chunk
    await time('redact_20KB_ms', 20, () => redactSecrets(text))
    const sentence = 'We should schedule the review for next week and send the contract to the client before Friday. '
    const para = sentence.repeat(30)
    await time('langid_3KB_ms', 20, () => detectLanguage(para))
    const sr = 16000
    const secs = 60
    const pcm = new Float32Array(sr * secs)
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr
      const speaking = Math.floor(t / 2.5) % 2 === 0
      pcm[i] = speaking ? 0.2 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) + (Math.random() - 0.5) * 0.02 : (Math.random() - 0.5) * 0.002
    }
    const tv = await time('vad_windows_60s_audio_ms', 5, () => vadWindowsFromPcm(pcm, sr))
    out['vad_ms_per_audio_second'] = Math.round(((out['vad_windows_60s_audio_ms'] as number) / secs) * 1000) / 1000
    out['vad_windows'] = tv.length
  })

  it('prompt assembly, tier choice, route plan', async () => {
    const req = { id: 'x', mode: 'answer', prompt: 'What did Maria say about the renewal pricing last week and what should I answer?', history: [] } as never
    const s = { ...DEFAULT_SETTINGS } as Settings
    const tc = performance.now()
    let ok = true
    try {
      buildSystemParts(req, s.mode, s.profile, s.modePrompts, [], s.outputLanguage, s.summaryLanguage, s.systemPrompt, s.askCaveman)
    } catch (e) {
      ok = false
      out['system_parts_error'] = String(e).slice(0, 120)
    }
    out['system_parts_cold_ms'] = Math.round((performance.now() - tc) * 100) / 100
    if (ok) await time('system_parts_warm_ms', 50, () => buildSystemParts(req, s.mode, s.profile, s.modePrompts, [], s.outputLanguage, s.summaryLanguage, s.systemPrompt, s.askCaveman))
    await time('user_text_ms', 50, () => userText(req))
    await time('route_tier_ms', 200, () => routeTier(req, 'auto'))
    await time('plan_ask_ms', 200, () => planAsk({ req, settings: s, allowed: null, orgAllowed: null, policy: null, metrics: { increment: () => {} } }))
  })

  it('print', () => {
    const payload = JSON.stringify(out, null, 1)
    if (process.env.PERF_OUT) {
      mkdirSync(dirname(process.env.PERF_OUT), { recursive: true })
      writeFileSync(process.env.PERF_OUT, payload)
      return
    }
    const dir = mkdtempSync(join(tmpdir(), 'ask-hotpath-perf-'))
    try {
      const dest = join(dir, 'results.json')
      writeFileSync(dest, payload)
      expect(JSON.parse(readFileSync(dest, 'utf8'))).toMatchObject({
        redact_20KB_ms: expect.any(Number),
        plan_ask_ms: expect.any(Number)
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
