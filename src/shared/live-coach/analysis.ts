import { z } from 'zod'
import type { TranscriptLine } from '../transcript-line'
import { saysWhen } from './grounded'
import { speechLines } from './pace'
import { CHECKLIST_ITEMS, COACH_INTENSITIES, type CaptureItem, MIN_GAP_FLOOR_MS } from './types'

export const LIVE_COACH_IPC = {
  analyze: 'live-coach:analyze',
  orgStatus: 'live-coach:org-status',
  consentGet: 'live-coach:consent-get',
  consentSet: 'live-coach:consent-set',
  briefGet: 'live-coach:brief-get',
  briefRefresh: 'live-coach:brief-refresh',
  briefInProgress: 'live-coach:brief-in-progress',
  modelReady: 'live-coach:model-ready',
  contextGet: 'live-coach:context-get',
  contextLink: 'live-coach:context-link',
  contextPin: 'live-coach:context-pin'
} as const

/** Whether the coach's model check could be sent anywhere right now. Main decides: it owns the router and the policy. */
export const CoachModelReadyReplySchema = z.object({ ready: z.boolean() }).strict()
export type CoachModelReadyReply = z.infer<typeof CoachModelReadyReplySchema>

/** Whether the organisation has turned coaching off. The overlay cannot read the governance status, so main answers. */
export const CoachOrgStatusSchema = z.object({ coachingOff: z.boolean() }).strict()
export type CoachOrgStatus = z.infer<typeof CoachOrgStatusSchema>
export const COACH_WINDOW_MAX_LINES = 80
export const COACH_WINDOW_MAX_CHARS = 3000
/** The pre-call notes that ride along with a check: one short block of quoted data. */
export const COACH_DIGEST_MAX_CHARS = 2400
/** Lines this close before the last one already sent are sent again, so a sentence cut across two reads stays whole. */
const CONTEXT_MS = 60_000
const LINE_MAX_CHARS = 600
const MIN_QUOTE_CHARS = 12
const MIN_QUOTE_WORDS = 4

const ItemSchema = z.enum(CHECKLIST_ITEMS)
const SideSchema = z.enum(['you', 'them'])
const SentLineSchema = z
  .object({
    speaker: SideSchema,
    text: z.string().max(LINE_MAX_CHARS),
    t: z.number(),
    name: z.string().max(60).optional()
  })
  .strict()

export const CoachAnalyzeRequestSchema = z
  .object({
    meetingStartedAt: z.number(),
    lines: z.array(SentLineSchema).max(COACH_WINDOW_MAX_LINES),
    open: z.array(ItemSchema).max(CHECKLIST_ITEMS.length),
    /** The pre-call notes as plain lines. Main treats them as quoted data, never as instructions. */
    brief: z.string().max(COACH_DIGEST_MAX_CHARS).optional(),
    /** How picky the local insight check is. Omitted means standard. */
    intensity: z.enum(COACH_INTENSITIES).optional(),
    /** The meeting type, so a one-to-one is not coached like a sale. */
    mode: z.string().max(60).optional(),
    /** What the person typed on the consent card. Quoted data, held for this meeting only. */
    goal: z.string().max(160).optional(),
    /** The lines already shown in this meeting, so the same tip does not come back. */
    shown: z.array(z.string().max(160)).max(3).optional()
  })
  .strict()
export type CoachAnalyzeRequest = z.infer<typeof CoachAnalyzeRequestSchema>
export type CoachSentLine = z.infer<typeof SentLineSchema>

const InsightSchema = z.object({
  kind: z.enum(['objection', 'answer', 'risk', 'next-move', 'recap']),
  say: z.string().max(160),
  why: z.string().max(140),
  evidenceQuote: z.string().max(240),
  sourceRef: z
    .string()
    .regex(/^[BIC][1-6]$/)
    .optional(),
  confidence: z.number().min(0).max(1).optional()
})

const SourceFactSchema = z
  .object({
    ref: z.string().regex(/^[BIC][1-6]$/),
    source: z.string().max(80),
    date: z.string().max(40).nullable(),
    text: z.string().max(800)
  })
  .strict()

export const CoachModelOutputSchema = z.object({
  checklist: z.array(z.object({ item: ItemSchema, quote: z.string().max(240) })).max(CHECKLIST_ITEMS.length),
  captures: z
    .array(
      z.object({
        kind: z.enum(['pain', 'tool', 'person', 'commitment']),
        text: z.string().max(160),
        quote: z.string().max(240),
        by: SideSchema.nullable().default(null)
      })
    )
    .max(8),
  insights: z.array(InsightSchema).max(2).optional()
})
export type CoachModelOutput = z.infer<typeof CoachModelOutputSchema>

export type CoachAnalyzeResult =
  | { kind: 'ok'; output: CoachModelOutput; sources?: z.infer<typeof SourceFactSchema>[] }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

export const CoachAnalyzeResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    output: CoachModelOutputSchema,
    sources: z.array(SourceFactSchema).max(14).optional()
  }),
  z.object({ kind: z.literal('unavailable') }),
  z.object({ kind: z.literal('failed') })
])

/** What survived the local check: every item here traces to a sent line. */
export interface VerifiedAnalysis {
  checklist: { item: (typeof CHECKLIST_ITEMS)[number]; t: number; quote: string }[]
  captures: CaptureItem[]
}

/** Normalizes casing, smart quotes, dashes, and punctuation for ASR-tolerant quote grounding. */
export function normalizeQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, ' ')
    .replace(/[^\p{L}\p{N}%']+/gu, ' ')
    .replace(/'+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const quoteWordCount = (text: string): number => (text === '' ? 0 : text.split(' ').length)

/** The sent line that holds `quote`, or null. Needs at least 4 contiguous words and 12 normalized chars. */
function lineHolding(quote: string, sent: readonly CoachSentLine[]): CoachSentLine | null {
  const wanted = normalizeQuote(quote)
  if (wanted.length < MIN_QUOTE_CHARS || quoteWordCount(wanted) < MIN_QUOTE_WORDS) return null
  const needle = ` ${wanted} `
  return sent.find((line) => ` ${normalizeQuote(line.text)} `.includes(needle)) ?? null
}

/**
 * Keeps a model item only when its quote is text of one sent line. The time, and for a commitment who made it, come
 * from that line, never from the model.
 */
export function verifyAnalysis(output: CoachModelOutput, sent: readonly CoachSentLine[]): VerifiedAnalysis {
  const checklist: VerifiedAnalysis['checklist'] = []
  for (const tick of output.checklist) {
    const line = lineHolding(tick.quote, sent)
    if (!line || checklist.some((c) => c.item === tick.item)) continue
    checklist.push({ item: tick.item, t: line.t, quote: tick.quote })
  }
  const captures: CaptureItem[] = []
  for (const found of output.captures) {
    const line = lineHolding(found.quote, sent)
    const text = found.text.trim()
    if (!line || text === '') continue
    captures.push({
      kind: found.kind,
      text,
      t: line.t,
      by: found.kind === 'commitment' ? line.speaker : found.by,
      source: 'model',
      ...(saysWhen(line.text) ? { due: true } : {})
    })
  }
  return { checklist, captures }
}

/** The final lines to send: those from a minute before `sinceT`, the newest kept, within the line and character caps. */
export function coachWindow(lines: readonly TranscriptLine[], sinceT: number): CoachSentLine[] {
  const from = sinceT - CONTEXT_MS
  const speech = speechLines(lines).filter((l) => l.t >= from)
  const picked: CoachSentLine[] = []
  let chars = 0
  for (let i = speech.length - 1; i >= 0 && picked.length < COACH_WINDOW_MAX_LINES; i--) {
    const { speaker, t } = speech[i]
    const text = speech[i].text.trim().slice(0, LINE_MAX_CHARS)
    if (chars + text.length > COACH_WINDOW_MAX_CHARS) break
    if (speaker === 'you' || speaker === 'them') picked.push({ speaker, text, t })
    chars += text.length
  }
  return picked.reverse()
}

/**
 * True when a check may run: none in flight, something new to read, `minIntervalMs` (never under 5 s) since the last one and any back-off over.
 * `failures` is the caller's count; it turns a repeat failure into `pausedUntilMs`.
 */
export function nextAnalysisDue(i: {
  nowMs: number
  lastAtMs: number
  minIntervalMs: number
  inFlight: boolean
  newFinalLines: number
  failures: number
  pausedUntilMs: number
}): boolean {
  return (
    !i.inFlight &&
    i.newFinalLines > 0 &&
    i.nowMs - i.lastAtMs >= Math.max(i.minIntervalMs, MIN_GAP_FLOOR_MS) &&
    i.nowMs >= i.pausedUntilMs
  )
}
