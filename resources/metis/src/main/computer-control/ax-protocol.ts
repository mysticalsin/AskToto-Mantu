/**
 * ax-protocol.ts: the JSON-lines contract with `metis-mac-helper ax-control` (G38).
 *
 * One request line in, one reply line out, matched by id. Replies come from another process and are parsed strictly:
 * anything that is not exactly the documented shape is `null`, and the caller treats a null reply as a helper that
 * cannot be trusted (it ends it). Beyond shape, three safety rules are re-checked here even though the helper already
 * keeps them, so a helper bug can never turn into a leak: a secure element carries no value and offers no action, and
 * no value is present at all while secure keyboard input is on.
 *
 * Application text in a reply is data. Nothing in this module logs it.
 */
import { z } from 'zod'
import {
  COMPUTER_ACTIONS,
  COMPUTER_CONTROL_PROTOCOL_VERSION,
  COMPUTER_LIMITS,
  type ComputerAction
} from '@shared/computer-control'

/** The refusals the helper itself can give (the port adds the ones decided before a request is sent). */
export const AX_HELPER_REFUSALS = [
  'invalid_request',
  'permission',
  'denied_app',
  'not_granted',
  'not_frontmost',
  'no_window',
  'secure_field',
  'stale_token',
  'target_changed',
  'window_changed',
  'not_enabled',
  'unsupported_action',
  'value_too_large'
] as const
export type AxHelperRefusal = (typeof AX_HELPER_REFUSALS)[number]

export type AxRequest =
  | { id: string; op: 'hello' }
  | { id: string; op: 'snapshot'; bundleId: string; pid: number }
  | {
      id: string
      op: 'act'
      pid: number
      processStartMs: number
      windowId: string
      revision: number
      token: string
      action: ComputerAction
      value?: string
    }
  | { id: string; op: 'release' }

export function axRequestLine(request: AxRequest): string {
  return JSON.stringify({ v: COMPUTER_CONTROL_PROTOCOL_VERSION, ...request })
}

/** Swift's JSONEncoder omits a nil optional instead of writing null, so an absent key is null here. */
const nul = <T extends z.ZodType>(type: T) => type.nullish().transform((value) => value ?? null)

const TOKEN = /^[0-9a-f]{32}$/
const WINDOW_ID = /^w[0-9a-f]{16}$/
const HEX_HASH = /^[0-9a-f]{64}$/
const BUNDLE_ID = /^[A-Za-z0-9._-]{1,160}$/

const Envelope = z.object({ v: z.literal(COMPUTER_CONTROL_PROTOCOL_VERSION), id: z.string().min(1).max(64) })
const Refusal = z.enum(AX_HELPER_REFUSALS)

const Node = z.object({
  token: z.string().regex(TOKEN),
  parent: nul(z.number().int().nonnegative()),
  role: z.string().min(1).max(80),
  subrole: nul(z.string().max(80)),
  label: nul(z.string().max(COMPUTER_LIMITS.maxLabelChars)),
  value: nul(z.string().max(COMPUTER_LIMITS.maxValueChars)),
  enabled: z.boolean(),
  focused: z.boolean(),
  secure: z.boolean(),
  frame: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
  actions: z.array(z.enum(COMPUTER_ACTIONS)).max(COMPUTER_ACTIONS.length)
})

const SnapshotOk = Envelope.extend({
  op: z.literal('snapshot'),
  status: z.literal('ok'),
  pid: z.number().int().positive(),
  bundleId: z.string().regex(BUNDLE_ID),
  processStartMs: z.number().int().positive(),
  windowId: z.string().regex(WINDOW_ID),
  revision: z.number().int().positive(),
  truncated: z.boolean(),
  secureInput: z.boolean(),
  nodes: z.array(Node).min(1).max(COMPUTER_LIMITS.maxNodes)
}).superRefine((reply, context) => {
  const seen = new Set<string>()
  reply.nodes.forEach((node, index) => {
    const bad = (message: string): void => context.addIssue({ code: 'custom', message, path: ['nodes', index] })
    if (seen.has(node.token)) bad('duplicate token')
    seen.add(node.token)
    if (node.parent !== null && node.parent >= index) bad('parent must be an earlier node')
    if (index === 0 && node.parent !== null) bad('the first node is the window root')
    if (node.secure && (node.value !== null || node.actions.length > 0))
      bad('a secure element has no value and no action')
    if (reply.secureInput && node.value !== null) bad('no value while secure input is on')
  })
})

const SnapshotRefused = Envelope.extend({ op: z.literal('snapshot'), status: z.literal('refused'), reason: Refusal })

const Readback = z.object({
  exists: z.boolean(),
  enabled: z.boolean(),
  focused: z.boolean(),
  selected: nul(z.boolean()),
  valueHash: nul(z.string().regex(HEX_HASH)),
  valueLength: nul(z.number().int().nonnegative().max(1_000_000)),
  stateChanged: z.boolean()
})

const ActDone = Envelope.extend({
  op: z.literal('act'),
  status: z.enum(['ok', 'failed']),
  attempted: z.literal(true),
  readback: Readback
})
const ActRefused = Envelope.extend({ op: z.literal('act'), status: z.literal('refused'), reason: Refusal })

const HelloOk = Envelope.extend({
  op: z.literal('hello'),
  status: z.literal('ok'),
  trusted: z.boolean(),
  secureInput: z.boolean()
})
const ReleaseOk = Envelope.extend({ op: z.literal('release'), status: z.literal('ok') })

export type AxNode = z.infer<typeof Node>
export type AxReadback = z.infer<typeof Readback>

export type AxReply =
  | { op: 'hello'; trusted: boolean; secureInput: boolean }
  | { op: 'release' }
  | { op: 'snapshot'; status: 'refused'; reason: AxHelperRefusal }
  | {
      op: 'snapshot'
      status: 'ok'
      pid: number
      bundleId: string
      processStartMs: number
      windowId: string
      revision: number
      truncated: boolean
      secureInput: boolean
      nodes: readonly AxNode[]
    }
  | { op: 'act'; status: 'refused'; reason: AxHelperRefusal }
  | { op: 'act'; status: 'ok' | 'failed'; attempted: true; readback: AxReadback }

/** Parse one reply line for the request just sent. Null for anything but the documented shape, op and id. */
export function parseAxReply(line: string, op: AxRequest['op'], id: string): AxReply | null {
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    return null
  }
  const head = Envelope.safeParse(json)
  if (!head.success || head.data.id !== id) return null
  const opOf = (json as { op?: unknown }).op
  if (opOf !== op) return null
  switch (op) {
    case 'hello': {
      const parsed = HelloOk.safeParse(json)
      return parsed.success ? { op, trusted: parsed.data.trusted, secureInput: parsed.data.secureInput } : null
    }
    case 'release':
      return ReleaseOk.safeParse(json).success ? { op } : null
    case 'snapshot': {
      const refused = SnapshotRefused.safeParse(json)
      if (refused.success) return { op, status: 'refused', reason: refused.data.reason }
      const ok = SnapshotOk.safeParse(json)
      if (!ok.success) return null
      const { pid, bundleId, processStartMs, windowId, revision, truncated, secureInput, nodes } = ok.data
      return { op, status: 'ok', pid, bundleId, processStartMs, windowId, revision, truncated, secureInput, nodes }
    }
    case 'act': {
      const refused = ActRefused.safeParse(json)
      if (refused.success) return { op, status: 'refused', reason: refused.data.reason }
      const done = ActDone.safeParse(json)
      return done.success ? { op, status: done.data.status, attempted: true, readback: done.data.readback } : null
    }
  }
}
