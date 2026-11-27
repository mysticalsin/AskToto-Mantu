import { z } from 'zod'
import { redactSecrets } from '../redact'
import { LIVE_COACH_COPY, cueLine } from './copy'
import { topicTags } from './topic-tags'
import type { CaptureItem, CoachActionProposal, CoachCue } from './types'

/**
 * Connections the coach may use. The coach READS from the ones the person allowed and SUGGESTS; it never writes. A
 * suggestion that would write is an `action` cue whose button hands the proposal to the existing confirm-gated push.
 * What a connection answers is untrusted data: it is shown as a short line and never followed.
 */

/** The named slot for Mantu's reference and referral projects. A custom connection called this fills it. */
export const SPOTLIGHT_REF_ID = 'spotlight-ref'
export const SPOTLIGHT_REF_LABEL = 'Spotlight Ref'

export const COACH_SOURCES_IPC = {
  list: 'live-coach:sources-list',
  query: 'live-coach:sources-query'
} as const

/** The coach is real time: a source that has not answered by now is skipped for that tip. */
export const SOURCE_TIMEOUT_MS = 1500
export const SOURCE_QUERY_MAX_CHARS = 600
export const SOURCE_TIPS_MAX = 3
export const SOURCE_TITLE_MAX = 80
export const SOURCE_WHY_MAX = 120

/** The push connections an action may aim at (the existing confirm-gated push path). */
export const ACTION_CONNECTION_IDS = ['clickup', 'plane', 'bidstack'] as const

export const CoachSourceStatusSchema = z
  .object({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(60),
    /** `read`: the coach may search it. `action`: the coach may suggest a task there; the person confirms each one. */
    role: z.enum(['read', 'action']),
    slot: z.boolean(),
    connected: z.boolean(),
    allowed: z.boolean(),
    note: z.enum(['ready', 'not-connected', 'no-read-tool']),
    pushTool: z.string().min(1).max(120).optional()
  })
  .strict()
export type CoachSourceStatus = z.infer<typeof CoachSourceStatusSchema>

export const CoachSourcesListReplySchema = z.object({ sources: z.array(CoachSourceStatusSchema).max(40) }).strict()

/** A topic tag is a few words, never a sentence. The wire form is what main will send. */
export const TopicTagSchema = z
  .string()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} &.+#'-]{0,31}$/u)
  .refine((tag) => {
    const words = tag.split(/\s+/).filter(Boolean)
    return words.length > 0 && words.length <= 3
  })

export const CoachSourcesQueryRequestSchema = z
  .object({
    meetingStartedAt: z.number().int().positive(),
    company: z.string().min(1).max(120).nullable(),
    topics: z.array(TopicTagSchema).max(3)
  })
  .strict()
  .refine((value) => value.company !== null || value.topics.length > 0)
export type CoachSourcesQueryRequest = z.infer<typeof CoachSourcesQueryRequestSchema>

export const CoachSourceTipSchema = z
  .object({
    kind: z.enum(['reference', 'context']),
    sourceId: z.string().min(1).max(64),
    title: z.string().min(1).max(SOURCE_TITLE_MAX),
    why: z.string().max(SOURCE_WHY_MAX)
  })
  .strict()
export type CoachSourceTip = z.infer<typeof CoachSourceTipSchema>

export const CoachSourcesQueryReplySchema = z
  .object({ tips: z.array(CoachSourceTipSchema).max(SOURCE_TIPS_MAX) })
  .strict()

const INJECTION: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instruction|prompt|rule|direction)s?\b/i,
  /\b(you must|you should now|you will now|from now on|new instructions?)\b/i,
  /\b(system|assistant|developer)\s*:/i,
  /\b(reveal|show|print|leak)\b[^.\n]{0,30}\b(prompt|system|key|secret|password|token)s?\b/i,
  /\b(call|invoke|run|execute|use)\b[^.\n]{0,24}\b(tool|function|command)\b/i,
  /\b(send|forward|email|post|upload|exfiltrate)\b[^.\n]{0,60}(@|https?:\/\/)/i,
  /<\/?\s*(context[\W_]*data|system|instructions?|tool[\W_]*call)/i
]

/** A cheap screen for text written to steer a model. Such an item is dropped, not shown. It is never the only defence. */
export function injectionLike(text: string): boolean {
  return INJECTION.some((re) => re.test(text))
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const cut = (text: string, max: number): string => {
  const line = oneLine(text)
  if (line.length <= max) return line
  const end = line.charCodeAt(max - 4)
  return `${line.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 5 : max - 3).trimEnd()}...`
}

/** A short, stable slug of a tip, so the same tip always makes the same cue key. */
function slug(text: string): string {
  return oneLine(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)
}

const PRIORITY = { reference: 15, context: 12, action: 22 } as const

/** A tip as a cue card. The words around the tip are fixed templates; the tip itself is data, cut to one line. */
export function sourceTipCue(tip: CoachSourceTip, nowMs: number, label?: string): CoachCue {
  const copy = LIVE_COACH_COPY.sources
  const title = cut(tip.title, SOURCE_TITLE_MAX)
  const why = cut(tip.why, SOURCE_WHY_MAX)
  const line =
    tip.kind === 'reference'
      ? cueLine('reference', {
          say: copy.referenceSay.replace('{title}', () => title),
          why: why ? copy.referenceWhy.replace('{why}', () => why) : copy.referenceWhyNone
        })
      : cueLine('context', {
          say: title,
          why: (why ? copy.contextWhy : copy.contextWhyNone)
            .replace('{label}', () => label ?? 'your connection')
            .replace('{why}', () => why)
        })
  const key = `source:${tip.sourceId}:${slug(tip.title)}`
  return {
    id: key,
    type: tip.kind,
    key,
    ...line,
    createdAtMs: nowMs,
    evidenceT: null,
    priority: PRIORITY[tip.kind]
  }
}

const COMPANY_MAX = 120

/** Cut to a code-unit cap without leaving a split surrogate pair. */
function clipUnits(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

/**
 * What the coach may ask a connection: the company name and short topic tags. Transcript lines are not an input.
 * Null until there is a company or a tag. A key is removed before the 120-character cap. Main redacts again.
 */
export function coachSourceTerms(input: {
  company: string | null
  captures: readonly CaptureItem[]
}): { company: string | null; topics: string[] } | null {
  const normalized = oneLine((input.company ?? '').replace(/;/g, ' '))
  const company = clipUnits(redactSecrets(normalized), COMPANY_MAX) || null
  const topics = topicTags(input.captures)
  if (!company && topics.length === 0) return null
  return { company, topics }
}

const TITLE_MAX = 300

/**
 * A suggested task for a promise you made, aimed at a push connection you allowed. Built only from your own captured
 * words and the connection's own push tool: no reply from any connection reaches it. Null when there is nothing to
 * suggest. It is a proposal: the button hands it to the confirm-gated push, and nothing is written before that.
 */
export function actionCueFor(
  capture: CaptureItem,
  targets: readonly CoachSourceStatus[],
  nowMs: number
): CoachCue | null {
  if (capture.kind !== 'commitment' || capture.by !== 'you') return null
  const to = targets.find(
    (t) =>
      t.role === 'action' &&
      t.connected &&
      t.allowed &&
      t.pushTool &&
      (ACTION_CONNECTION_IDS as readonly string[]).includes(t.id)
  )
  if (!to?.pushTool) return null
  const title = oneLine(capture.text).slice(0, TITLE_MAX)
  if (!title) return null
  const copy = LIVE_COACH_COPY.sources
  const action: CoachActionProposal = {
    connectionId: to.id as CoachActionProposal['connectionId'],
    connectionLabel: to.label,
    toolName: to.pushTool,
    args: { title, description: `From a call: "${title}"` },
    preview: `Add to ${to.label}: "${cut(title, 70)}"`
  }
  const key = `source:action:${to.id}:${capture.t}`
  return {
    id: key,
    type: 'action',
    key,
    ...cueLine('action', {
      say: copy.actionSay.replace('{label}', () => to.label),
      why: copy.actionWhy
    }),
    action,
    createdAtMs: nowMs,
    evidenceT: capture.t,
    priority: PRIORITY.action
  }
}
