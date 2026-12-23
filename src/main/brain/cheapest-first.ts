/**
 * A saved meeting is read on the cheapest model of its provider first, unless its transcript states money or a large
 * number: that goes straight to the step-up model (the one that read every meeting before), as before. Checks that
 * need no model judge the cheap reading; when it is unreadable or cut, loses too many facts to the checks, gives
 * nearly nothing for a long meeting, or lists an amount after all, the step-up model is asked too. What is kept then
 * is its reading plus the cheap reading's people and promises that pass the checks and are not already there.
 *
 * Limits from invented meetings read on 2026-12-23 (figures: scans/extraction/CHEAPEST-FIRST.md).
 */
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { MeetingExtraction } from '@shared/brain'
import { alignQuote, extractNumerals, verifyNumericFact } from '@shared/grounding'
import { MODEL_LADDER } from '@shared/model-ladder'
import type { Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { stripMeetingFrontmatter } from '../features/meetings/meeting-document'
import { mainLog } from '../logger'
import {
  buildExtractionSystem,
  combineWindowExtractions,
  parseExtractionPayload,
  verifyDealAmount,
  verifyDealCloseDate,
  verifySteps
} from './extraction-normalization'
import { allAtOnce, inSteps, type Steps } from './in-steps'
import { EXTRACTION_REMINDER, isContextOverflow } from './local-extraction-fit'
import { CUT_REPLY, readMeeting } from './long-read'
import { commitmentKey } from './store'

/** Providers whose cheap model was measured against the step-up model. Every other one keeps its step-up model. */
const MEASURED: readonly ProviderId[] = ['claude-cli', 'anthropic']

/** More than this share of the checkable facts rejected: the reading is not trusted. Right readings reach 0.24,
 *  mostly amounts whose quoted line names no currency. */
export const REJECTED_SHARE_LIMIT = 1 / 3
/** A transcript this long (characters, about 20 minutes of talk) ... */
export const LONG_MEETING_CHARS = 20_000
/** ... must give at least this many people, promises, signals and numbers together. */
export const LONG_MEETING_MIN_FACTS = 4

export type StepUpReason = 'unreadable' | 'rejected-facts' | 'nearly-nothing' | 'amounts'

type Picks = Pick<Settings, 'providerModels' | 'providerModelsThinking' | 'providerModelsDeep'>
type Candidate = { provider: ProviderId; model: string; operatorTransport?: unknown }

/** The candidate that reads first on the cheap model, or null when today's route must stand: a model picked by the
 *  person or the company, an unmeasured provider, the operator relay (it allows one model) or on-device. */
export function cheapReadCandidate<T extends Candidate>(s: Picks, first: T | undefined, managed: string): T | null {
  if (!first || managed || first.operatorTransport || !MEASURED.includes(first.provider)) return null
  const picked = [s.providerModels, s.providerModelsThinking, s.providerModelsDeep]
  if (picked.some((models) => models[first.provider]?.trim())) return null
  const model = MODEL_LADDER[first.provider]?.base.ids[0]
  return model && model !== first.model ? { ...first, model } : null
}

const aligned = (quote: string, text: string): boolean => !!alignQuote(quote, text)

/** Each fact of a reading that a check can judge: true when it passes. */
function* checks(x: MeetingExtraction, preparedText: string): Steps<boolean[]> {
  const verified = yield* verifySteps(x, preparedText)
  const out: boolean[] = []
  // A changed owner means the model guessed which of two same-named people promised.
  for (const [i, c] of x.commitments.entries()) {
    yield
    if (c.quote) out.push(aligned(c.quote, preparedText) && verified.commitments[i].by === c.by)
  }
  for (const f of x.numeric_facts) {
    yield
    const stated = { value: f.value, quote: f.quote, unit: f.unit ?? undefined }
    out.push(verifyNumericFact(stated, preparedText) === 'verified')
  }
  for (const s of x.signals) {
    yield
    if (s.quote) out.push(aligned(s.quote, preparedText))
  }
  if (x.deal?.amount) out.push(verifyDealAmount(x.deal.amount, preparedText))
  const close = x.deal?.close_date
  // A date said without a digit ("end of September") has no number to check, only its quote.
  if (close) {
    out.push(
      extractNumerals(close.value).length
        ? verifyDealCloseDate(close, preparedText)
        : aligned(close.quote, preparedText)
    )
  }
  return out
}

function* rejectedShare(x: MeetingExtraction, preparedText: string): Steps<number> {
  const passed = yield* checks(x, preparedText)
  return passed.length ? passed.filter((ok) => !ok).length / passed.length : 0
}

/** Money and large numbers as Spanish and Portuguese say them, which extractNumerals does not read, and written
 *  forms it misses: a sign against a digit, thousands groups with decimals. */
const MORE_AMOUNTS =
  /(?<!\p{L})(?:mil|miles de|mill[oó]n|millones|milh[aã]o|milh[oõ]es|d[oó]lar(?:es)?|euros|reais|reales|pesos|soles|contos)(?!\p{L})|[€$£] ?\d|\d ?[€$£]|\d{1,3}(?:[.,]\d{3})+/iu

/** A number with a currency, or 1,000 or more that is not written as a year. */
function statesAmount(text: string): boolean {
  // Without the saved file's own header: its line offsets are large numbers nobody said.
  const said = stripMeetingFrontmatter(text).normalize('NFC')
  return (
    MORE_AMOUNTS.test(said) ||
    extractNumerals(said).some(({ value, unit, raw }) =>
      unit ? unit !== '%' : Math.abs(value) >= 1000 && !/^(19|20)\d\d$/.test(raw.trim())
    )
  )
}

export function stepUpReason(x: MeetingExtraction, preparedText: string): StepUpReason | null {
  return allAtOnce(stepUpSteps(x, preparedText))
}

function* stepUpSteps(x: MeetingExtraction, preparedText: string): Steps<StepUpReason | null> {
  if ((yield* rejectedShare(x, preparedText)) > REJECTED_SHARE_LIMIT) return 'rejected-facts'
  const found = x.people.length + x.commitments.length + x.signals.length + x.numeric_facts.length
  if (preparedText.length >= LONG_MEETING_CHARS && found < LONG_MEETING_MIN_FACTS) return 'nearly-nothing'
  // The transcript stated none that could be read, yet the cheap model lists one.
  return x.deal?.amount || x.numeric_facts.some((f) => f.kind === 'amount') ? 'amounts' : null
}

/** The words of a text, without case, accents or punctuation. Not slugify: that one cuts long text short. */
const words = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Two quotes of the same spoken words: one holds the other. */
function sameQuote(a: string, b: string): boolean {
  const [x, y] = [words(a).join(' '), words(b).join(' ')]
  return !!x && !!y && (x.includes(y) || y.includes(x))
}

/** One name is the other or part of it ("Marc" and "Marc Tissier"): never two entries for one person. */
function samePerson(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)]
  return x.every((w) => y.includes(w)) || y.every((w) => x.includes(w))
}

function addNew<T>(kept: T[], extra: T[], same: (a: T, b: T) => boolean): T[] {
  const out = [...kept]
  for (const item of extra) if (!out.some((k) => same(k, item))) out.push(item)
  return out
}

/**
 * The step-up reading, plus the people and promises only the cheap reading has and the transcript proves. The step-up
 * reading alone decides the rest, because no check can prove it: a number it left out may be one that was corrected
 * later (measured: a corrected price came back this way), and a signal's quote proves the words, not the statement.
 */
export function verifiedUnion(
  strong: MeetingExtraction,
  cheap: MeetingExtraction,
  preparedText: string
): MeetingExtraction {
  return allAtOnce(unionSteps(strong, cheap, preparedText))
}

function* unionSteps(
  strong: MeetingExtraction,
  cheap: MeetingExtraction,
  preparedText: string
): Steps<MeetingExtraction> {
  const said = new Set(words(preparedText))
  const checked = yield* verifySteps(cheap, preparedText)
  return {
    ...strong,
    people: addNew(
      strong.people,
      checked.people.filter((p) => words(p.name).every((w) => said.has(w))),
      (a, b) => samePerson(a.name, b.name)
    ),
    commitments: addNew(
      strong.commitments,
      checked.commitments.filter(
        (c) => c.confidence !== 'AMBIGUOUS' && c.quote && aligned(c.quote, preparedText) && !statesAmount(c.text)
      ),
      (a, b) => commitmentKey(a.text) === commitmentKey(b.text) || sameQuote(a.quote, b.quote)
    )
  }
}

export interface MeetingReadPorts {
  fit: { size: number; local: boolean }
  transcriptMd: string
  sourceFile: string
  /** Extra instructions for a recruiting call, else ''. */
  rules: string
  prepare: (size: number) => string[]
  /** One completion on the cheap model; null when no cheap read applies. */
  cheap: ((system: string, user: string) => Promise<string>) | null
  /** One completion on the usual route; `pin` keeps a retry on the provider that answered. */
  complete: (system: string, user: string, pin?: ProviderId) => Promise<{ text: string; provider: ProviderId }>
}

export interface MeetingReading {
  windows: string[]
  preparedText: string
  extraction: MeetingExtraction
}

/** Told to both measured models: a dare became doubt about the product, a joke fallback became a plan. */
const NOT_A_FINDING =
  '\n\nA line said for laughs (a joke, a dare, a bet, an absurd fallback) supports no signal, missed signal, feedback ' +
  'or commitment. This rule is about those lines only: report everything else as fully as you would without it.\n'

/** Cheap readings still waiting for the step-up model, so a meeting retried in this run is not billed on the cheap
 *  model again for the same text. */
const awaitingStepUp = new Map<string, { cheap: MeetingExtraction | null; reason: StepUpReason }>()

class UnreadableReply extends Error {}

function parseCheap(text: string): MeetingExtraction {
  try {
    return parseExtractionPayload(text)
  } catch (e) {
    throw new UnreadableReply((e as Error).message)
  }
}

const isCancel = (e: unknown): boolean => /\babort(ed)?\b/i.test(e instanceof Error ? e.message : String(e))

export async function readExtraction(p: MeetingReadPorts): Promise<MeetingReading> {
  const user = (window: string): string =>
    `Meeting transcript (file: ${basename(p.sourceFile)}):\n\n"""\n${window}\n"""`

  let cheap: MeetingExtraction | null = null
  // Why the step-up model is asked after the cheap one replied. Unset: today's route, untouched.
  let reason: StepUpReason | null = null
  let key = ''
  const windows = p.cheap ? p.prepare(p.fit.size) : []
  const preparedText = windows.join('\n')
  // No check can tell a price from the one that replaced it later, and the cheap model repeated a corrected one
  // (measured). So a transcript that states money is never read on it: one call, on the step-up model.
  if (p.cheap && !statesAmount(preparedText)) {
    key = createHash('sha256').update(`${p.sourceFile}\n${p.rules}\n${preparedText}`).digest('hex')
    const waiting = awaitingStepUp.get(key)
    if (waiting) ({ cheap, reason } = waiting)
    else {
      try {
        const results: MeetingExtraction[] = []
        const system = buildExtractionSystem(NOT_A_FINDING + p.rules)
        for (const w of windows) results.push(parseCheap(await p.cheap(system, user(w))))
        cheap = combineWindowExtractions(results)
        reason = await inSteps(stepUpSteps(cheap, preparedText))
        if (!reason) return { windows, preparedText, extraction: await inSteps(verifySteps(cheap, preparedText)) }
      } catch (e) {
        if (isCancel(e)) throw e
        // A reply that does not parse or was cut is the model's; any other failure means it never replied.
        if (e instanceof UnreadableReply || (e as Error).message === CUT_REPLY) reason = 'unreadable'
        else mainLog.warn('[brain] the cheap model did not answer:', (e as Error).message)
      }
      if (reason) awaitingStepUp.set(key, { cheap, reason })
    }
    if (reason) mainLog.info('[brain] reading again on the step-up model:', reason)
  }

  const readWindow = async (window: string): Promise<MeetingExtraction> => {
    // Set the moment text comes back, so a parse failure's retry stays on the provider that produced it. Unset
    // when every candidate failed on transport: the retry then walks them again, like a first attempt.
    let servedBy: ProviderId | undefined
    const attempt = async (extra: string, pin?: ProviderId): Promise<MeetingExtraction> => {
      // The measured providers only (p.cheap): a picked or unmeasured model's request stays as it was.
      const told = p.cheap ? NOT_A_FINDING : ''
      const { text, provider } = await p.complete(buildExtractionSystem(told + extra + p.rules), user(window), pin)
      servedBy = provider
      return parseExtractionPayload(text)
    }
    // After a bad cheap reply the step-up model is asked once, with the reminder. A readable one keeps today's
    // route below: the step-up model has not been asked yet, and keeps its retry.
    if (reason === 'unreadable') return attempt(EXTRACTION_REMINDER)
    try {
      return await attempt('')
    } catch (e) {
      // A request the model's context cannot hold fails identically with a reminder appended.
      if (isContextOverflow(e)) throw e
      // One reinforcement retry: malformed JSON is the dominant failure mode, not content.
      mainLog.warn('[brain] first extraction attempt failed, retrying once:', e instanceof Error ? e.message : e)
      return attempt(EXTRACTION_REMINDER, servedBy)
    }
  }

  const read = await readMeeting(p.fit, p.transcriptMd.length, p.prepare, readWindow)
  awaitingStepUp.delete(key)
  // One window is returned unchanged by both joins: the exact text the model saw.
  const text = read.windows.join('\n')
  const strong = await inSteps(verifySteps(combineWindowExtractions(read.results), text))
  return {
    windows: read.windows,
    preparedText: text,
    extraction: cheap ? await inSteps(unionSteps(strong, cheap, text)) : strong
  }
}
