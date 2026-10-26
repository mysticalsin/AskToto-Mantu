/**
 * The speech route of one meeting (LS-2, S8): which engine produced the transcript, and when a meeting that started
 * on cloud speech continued on the on-device Parakeet backup. It is metadata about the meeting, never transcript
 * content: nothing here carries text, a path or a name, and no transcript line is inserted to mark the switch (a
 * synthetic line would enter the canonical ledger).
 *
 * `fromMs` is milliseconds since the meeting's `startedAt`. A meeting that never switched has no route at all, so
 * every older saved meeting stays valid without the field.
 */
import { z } from 'zod'
import { FALLBACK_ELIGIBLE_CODES } from './speech-route-fallback'

export const SPEECH_ROUTE_IPC = { switched: 'speech-route:switched' } as const

export const SPEECH_ROUTE_REASON = 'cloud-unavailable'
/** The reason string `useListen` hands its `onEngineFallback` observer for this switch (Settings footnote, not Whisper's). */
export const SPEECH_ROUTE_FALLBACK_OBSERVER_REASON = 'cloud speech unavailable'
const MAX_FROM_MS = 24 * 60 * 60 * 1000
const fromMs = z.number().int().min(0).max(MAX_FROM_MS)

export const SpeechRouteSegmentSchema = z.discriminatedUnion('engine', [
  z.object({ engine: z.literal('cloud'), fromMs }).strict(),
  z.object({ engine: z.literal('parakeet'), fromMs, reason: z.literal(SPEECH_ROUTE_REASON) }).strict()
])
export type SpeechRouteSegment = z.infer<typeof SpeechRouteSegmentSchema>

/** One switch at most per meeting, and never back: cloud (optional) then parakeet. */
export const SpeechRouteSchema = z
  .array(SpeechRouteSegmentSchema)
  .min(1)
  .max(2)
  .superRefine((route, ctx) => {
    const [first, second] = route
    if (!first) return // the length rule already reports an empty route
    if (first.fromMs !== 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [0, 'fromMs'], message: 'first at 0' })
    if (route.length === 2 && (first.engine !== 'cloud' || second.engine !== 'parakeet' || second.fromMs <= 0))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [1], message: 'one switch, cloud to parakeet' })
  })
export type SpeechRoute = z.infer<typeof SpeechRouteSchema>

/**
 * The route after a fallback. A switch before the meeting produced any cloud speech is recorded as an on-device
 * meeting from the start; a later one as cloud first, then on-device from `atMs`.
 */
export function speechRouteAfterSwitch(atMs: number): SpeechRoute {
  const at = Number.isFinite(atMs) ? Math.min(MAX_FROM_MS, Math.max(0, Math.round(atMs))) : 0
  return at <= 0
    ? [{ engine: 'parakeet', fromMs: 0, reason: SPEECH_ROUTE_REASON }]
    : [
        { engine: 'cloud', fromMs: 0 },
        { engine: 'parakeet', fromMs: at, reason: SPEECH_ROUTE_REASON }
      ]
}

/** A single-line frontmatter scalar: `cloud:0,parakeet:754000:cloud-unavailable`. */
export function serializeSpeechRoute(route: SpeechRoute): string {
  return route
    .map((segment) =>
      segment.engine === 'cloud' ? `cloud:${segment.fromMs}` : `parakeet:${segment.fromMs}:${segment.reason}`
    )
    .join(',')
}

const SEGMENT = /^(?:cloud:(\d{1,9})|parakeet:(\d{1,9}):(cloud-unavailable))$/

/** Invalid, empty or absent frontmatter reads as "no route", never as an error: an old or hand-edited file stays readable. */
export function parseSpeechRoute(raw: unknown): SpeechRoute | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 120) return undefined
  const segments: unknown[] = []
  for (const part of raw.split(',')) {
    const match = SEGMENT.exec(part.trim())
    if (!match) return undefined
    segments.push(
      match[1] !== undefined
        ? { engine: 'cloud', fromMs: Number(match[1]) }
        : { engine: 'parakeet', fromMs: Number(match[2]), reason: match[3] }
    )
  }
  const parsed = SpeechRouteSchema.safeParse(segments)
  return parsed.success ? parsed.data : undefined
}

/** `{ speechRoute }` for a valid frontmatter value, `{}` otherwise, so a reader can spread it into its result. */
export function speechRouteField(raw: unknown): { speechRoute?: SpeechRoute } {
  const speechRoute = parseSpeechRoute(raw)
  return speechRoute ? { speechRoute } : {}
}

/** The instant the meeting continued on-device after having used cloud speech, or null when it did not. */
export function speechRouteContinuedAt(route: SpeechRoute | null | undefined, startedAt: number): number | null {
  const second = route?.[1]
  return second?.engine === 'parakeet' && Number.isFinite(startedAt) ? startedAt + second.fromMs : null
}

/** Where the Review divider goes: the number of transcript lines before it, and the time it names. */
export function speechRouteDivider(
  route: SpeechRoute | null | undefined,
  startedAt: number | null | undefined,
  lineTimes: readonly number[]
): { index: number; at: number } | null {
  if (typeof startedAt !== 'number') return null
  const at = speechRouteContinuedAt(route, startedAt)
  if (at === null) return null
  const next = lineTimes.findIndex((t) => t >= at)
  return { index: next === -1 ? lineTimes.length : next, at }
}

/** What the renderer reports to main when a meeting switched. Closed vocabulary; no text, path or name. */
export const SpeechRouteSwitchedSchema = z
  .object({
    startedAt: z.number().int().positive().max(8.64e15).optional(),
    phase: z.enum(['start', 'mid']),
    code: z.enum(FALLBACK_ELIGIBLE_CODES),
    fromMs
  })
  .strict()
export type SpeechRouteSwitched = z.infer<typeof SpeechRouteSwitchedSchema>
