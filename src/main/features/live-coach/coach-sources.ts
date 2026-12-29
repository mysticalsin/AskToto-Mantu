/**
 * coach-sources.ts: the connections the live coach may read from.
 *
 * The coach READS from a connection only when the person switched that connection on ("Let the coach use this", off
 * by default) and the coach itself is on. It calls read-only tools with one query argument, nothing else: it holds no
 * write path at all, so a suggestion that would write goes through the existing confirm-gated push, never through here.
 * What a connection answers is untrusted data: cleaned, redacted, cut short, screened for text written to steer a
 * model, shown as one line and never followed. A source that takes longer than the real-time limit is skipped for that
 * tip. Answers are cached for the meeting, so a question is asked once per source.
 */
import {
  ACTION_CONNECTION_IDS,
  SOURCE_QUERY_MAX_CHARS,
  SOURCE_TIMEOUT_MS,
  SOURCE_TIPS_MAX,
  SOURCE_TITLE_MAX,
  SOURCE_WHY_MAX,
  SPOTLIGHT_REF_ID,
  SPOTLIGHT_REF_LABEL,
  TopicTagSchema,
  injectionLike,
  type CoachSourceStatus,
  type CoachSourceTip,
  type CoachSourcesQueryRequest
} from '@shared/live-coach/sources'
import { connectionFeedsCoach, pickActionTool, isReadOnlyMcpKind, pickReadTool } from '@shared/brain-connectors'
import type { McpConnection } from '@shared/mcp-connections'
import { redactSecrets } from '@shared/redact'
import {
  customToolEffectClass,
  researchQueryArg,
  sanitizeToolOutput,
  type CustomMcpService,
  type Registration
} from '../custom-mcp'

export interface CoachSourcesSettings {
  liveCoach: boolean
  liveCoachSources: Readonly<Record<string, boolean>>
  redactSensitive: boolean
  mcpConnections: readonly McpConnection[]
}

export interface CoachSourcesDeps {
  registry: { list(): Promise<Registration[]> }
  /** Only `callTool` is reachable, and only with a read-class tool's one query argument. */
  service: Pick<CustomMcpService, 'callTool'>
  settings(): CoachSourcesSettings
  redact(text: string): string
  /** Read one saved Brain connection. Absent in tests that only cover catalog registrations. */
  readBrain?(conn: McpConnection, query: string): Promise<readonly string[]>
  /** The company's rule against servers of a person's own, or null. */
  ownServersRule?(): Promise<string | null>
  /** Test seam; the production limit is the real-time one. */
  timeoutMs?: number
}

const CACHE_MAX = 100
const norm = (label: string): string => label.trim().toLowerCase().replace(/\s+/g, ' ')
const SLOT_NAME = norm(SPOTLIGHT_REF_LABEL)

interface Bound {
  /** The id the person's switch is stored under: the slot id for the slot, the registration id otherwise. */
  sourceId: string
  slot: boolean
  reg: Registration
}

/** The read-only tool the coach may call: allowed by the owner, read-class by main's own rule, one query argument. */
function readTool(reg: Registration): { name: string; arg: string } | null {
  for (const tool of reg.tools) {
    if (!reg.allowedTools.includes(tool.name) || customToolEffectClass(tool) !== 'read') continue
    const arg = researchQueryArg(tool)
    if (arg) return { name: tool.name, arg }
  }
  return null
}

/** Catalog id wins. The Spotlight Ref label applies only when no registration carries that id. */
function bind(regs: readonly Registration[]): Bound[] {
  const marked = regs.filter((reg) => reg.catalogId === SPOTLIGHT_REF_ID)
  const pool = marked.length > 0 ? marked : regs.filter((reg) => norm(reg.label) === SLOT_NAME)
  const slotReg = pool.find((reg) => reg.state === 'enabled') ?? pool[0]
  return regs.map((reg) => ({
    sourceId: reg === slotReg ? SPOTLIGHT_REF_ID : reg.id,
    slot: reg === slotReg,
    reg
  }))
}

const clean = (raw: string): string => sanitizeToolOutput([raw]).text.replace(/\s+/g, ' ').trim()

function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 4)
  return `${text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 5 : max - 3).trimEnd()}...`
}

const SPLIT = /\s[-\u2013\u2014]\s|:\s/

const pick = (entry: Record<string, unknown>, keys: readonly string[]): string => {
  for (const key of keys) {
    const value = entry[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

/** Every entry a reply may hold, as raw title and why strings. Nothing but strings is ever read from it. */
function entriesOf(texts: readonly string[]): { title: string; why: string }[] {
  const first = texts[0]
  const out: { title: string; why: string }[] = []
  const fromLine = (line: string): void => {
    const at = line.search(SPLIT)
    if (at < 0) return void out.push({ title: line, why: '' })
    const m = line.slice(at).match(SPLIT)
    out.push({ title: line.slice(0, at), why: line.slice(at + (m?.[0].length ?? 0)) })
  }
  const trimmed = typeof first === 'string' ? first.trim() : ''
  if ((trimmed.startsWith('[') || trimmed.startsWith('{')) && trimmed.length <= 200_000) {
    try {
      const json = JSON.parse(trimmed) as unknown
      const list = Array.isArray(json)
        ? json
        : json && typeof json === 'object'
          ? ((['results', 'projects', 'items', 'data'] as const)
              .map((k) => (json as Record<string, unknown>)[k])
              .find(Array.isArray) ?? [json])
          : []
      for (const item of list) {
        if (typeof item === 'string') fromLine(item)
        else if (item && typeof item === 'object') {
          const e = item as Record<string, unknown>
          out.push({
            title: pick(e, ['title', 'name', 'project', 'project_name', 'customer']),
            why: pick(e, ['why', 'reason', 'relevance', 'summary', 'description'])
          })
        }
      }
      return out
    } catch {
      // Not JSON after all: read it as lines below.
    }
  }
  for (const line of sanitizeToolOutput(texts).text.split('\n')) if (line.trim()) fromLine(line)
  return out
}

/** The tips a reply holds: cleaned, redacted, screened, cut short and capped. Never more than data. */
function tipsFrom(
  texts: readonly string[],
  kind: CoachSourceTip['kind'],
  sourceId: string,
  redact: (s: string) => string
): CoachSourceTip[] {
  const tips: CoachSourceTip[] = []
  const seen = new Set<string>()
  for (const raw of entriesOf(texts)) {
    const title = clean(raw.title)
    const why = clean(raw.why)
    if (!title || injectionLike(title) || injectionLike(why) || injectionLike(`${title} ${why}`)) continue
    const tip = { kind, sourceId, title: cut(redact(title), SOURCE_TITLE_MAX), why: cut(redact(why), SOURCE_WHY_MAX) }
    const id = tip.title.toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)
    tips.push(tip)
    if (tips.length >= SOURCE_TIPS_MAX) break
  }
  return tips
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Cut to a code-unit cap without leaving a split surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

/**
 * The only string a coach connection is asked. Company, then up to three topic tags. A free-form question is ignored.
 * A semicolon in the company cannot open a fake tag. Secrets are removed before either cap.
 */
function outgoingQuery(request: { company?: unknown; topics?: unknown }): string {
  const rawCompany = typeof request.company === 'string' ? request.company : ''
  const company = clip(redactSecrets(oneLine(rawCompany.replace(/;/g, ' '))), 120)
  const rawTopics = Array.isArray(request.topics) ? request.topics : []
  const topics = rawTopics
    .filter((tag): tag is string => typeof tag === 'string' && TopicTagSchema.safeParse(tag).success)
    .slice(0, 3)
  const built = [company, topics.join(', ')].filter(Boolean).join('; ')
  return clip(redactSecrets(built), SOURCE_QUERY_MAX_CHARS).trim()
}

export function createCoachSources(deps: CoachSourcesDeps) {
  const timeoutMs = deps.timeoutMs ?? SOURCE_TIMEOUT_MS
  let cacheMeeting = 0
  const cache = new Map<string, Promise<CoachSourceTip[]>>()

  async function registrations(): Promise<Registration[]> {
    try {
      return await deps.registry.list()
    } catch {
      return []
    }
  }

  /** The settings of this moment. A person's own servers are not in them while the company decides which ones run. */
  async function settingsNow(): Promise<CoachSourcesSettings> {
    const s = deps.settings()
    if (!s.mcpConnections.some((conn) => conn.kind === 'custom') || !(await deps.ownServersRule?.())) return s
    return { ...s, mcpConnections: s.mcpConnections.filter((conn) => conn.kind !== 'custom') }
  }

  /** One read-only call, bounded by the real-time limit. Any failure, refusal or silence is an empty answer. */
  async function ask(b: Bound, tool: { name: string; arg: string }, query: string): Promise<CoachSourceTip[]> {
    const ac = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        ac.abort()
        resolve(null)
      }, timeoutMs)
    })
    const work = (async (): Promise<CoachSourceTip[]> => {
      try {
        const result = await deps.service.callTool({
          id: b.reg.id,
          tool: tool.name,
          args: { [tool.arg]: query },
          signal: ac.signal
        })
        if (!result.ok || result.effect !== 'read') return []
        const content = (result.output as { content?: unknown } | null)?.content
        const texts = Array.isArray(content)
          ? content.flatMap((part) => {
              const text = (part as { text?: unknown } | null)?.text
              return typeof text === 'string' ? [text] : []
            })
          : []
        return tipsFrom(texts, b.slot ? 'reference' : 'context', b.sourceId, deps.redact)
      } catch {
        return []
      }
    })()
    try {
      return (await Promise.race([work, late])) ?? []
    } finally {
      if (timer) clearTimeout(timer)
      // Release anything still running (a stdio child dies when the service sees this signal).
      ac.abort()
    }
  }

  return {
    /** Every connection the person can switch on for the coach, with its state. Reads no tool and calls no server. */
    async list(): Promise<CoachSourceStatus[]> {
      const s = await settingsNow()
      const bound = bind(await registrations())
      const allowed = (id: string): boolean => s.liveCoachSources[id] === true
      const rows: CoachSourceStatus[] = []
      const slot = bound.find((b) => b.slot)
      const status = (b: Bound): CoachSourceStatus['note'] =>
        b.reg.state !== 'enabled' ? 'not-connected' : readTool(b.reg) ? 'ready' : 'no-read-tool'
      rows.push(
        slot
          ? {
              id: SPOTLIGHT_REF_ID,
              label: SPOTLIGHT_REF_LABEL,
              role: 'read',
              slot: true,
              connected: slot.reg.state === 'enabled',
              allowed: allowed(SPOTLIGHT_REF_ID),
              note: status(slot)
            }
          : {
              id: SPOTLIGHT_REF_ID,
              label: SPOTLIGHT_REF_LABEL,
              role: 'read',
              slot: true,
              connected: false,
              allowed: allowed(SPOTLIGHT_REF_ID),
              note: 'not-connected'
            }
      )
      for (const b of bound) {
        if (b.slot) continue
        rows.push({
          id: b.sourceId,
          label: b.reg.label.trim() || 'Custom connection',
          role: 'read',
          slot: false,
          connected: b.reg.state === 'enabled',
          allowed: allowed(b.sourceId),
          note: status(b)
        })
      }
      const spotlight = rows.find((row) => row.id === SPOTLIGHT_REF_ID)
      const savedSpotlight = s.mcpConnections.find((conn) => conn.id === SPOTLIGHT_REF_ID && conn.connected)
      if (spotlight && savedSpotlight && !spotlight.connected) {
        spotlight.connected = true
        spotlight.note = pickReadTool(savedSpotlight.tools) ? 'ready' : 'no-read-tool'
      }
      for (const conn of s.mcpConnections) {
        if (!conn.connected || (conn.kind !== 'odoo' && !isReadOnlyMcpKind(conn.kind)) || conn.id === SPOTLIGHT_REF_ID)
          continue
        if (rows.some((row) => row.id === conn.id)) continue
        rows.push({
          id: conn.id,
          label: conn.label,
          role: 'read',
          slot: false,
          connected: true,
          allowed: allowed(conn.id),
          note: connectionFeedsCoach(conn) ? 'ready' : 'no-read-tool'
        })
      }
      for (const conn of s.mcpConnections) {
        if (!conn.connected || !(ACTION_CONNECTION_IDS as readonly string[]).includes(conn.id)) continue
        const pushTool = pickActionTool(conn.tools)
        if (!pushTool) continue
        rows.push({
          id: conn.id,
          label: conn.label,
          role: 'action',
          slot: false,
          connected: true,
          allowed: allowed(conn.id),
          note: 'ready',
          pushTool
        })
      }
      return rows
    },

    /**
     * Tips for the live conversation from the connections that are connected, read-capable and switched on. Nothing is
     * called while the coach or the connection is off. The question is built here from the company and topic tags.
     * Cached per meeting and built question, a skip included.
     */
    async query(request: CoachSourcesQueryRequest): Promise<CoachSourceTip[]> {
      const s = await settingsNow()
      if (!s.liveCoach) return []
      const wanted = bind(await registrations()).filter((b) => s.liveCoachSources[b.sourceId] === true)
      const brain = !deps.readBrain
        ? []
        : s.mcpConnections.filter(
            (conn) =>
              conn.connected &&
              (conn.kind === 'odoo' || isReadOnlyMcpKind(conn.kind)) &&
              s.liveCoachSources[conn.id] === true &&
              connectionFeedsCoach(conn)
          )
      if (wanted.length === 0 && brain.length === 0) return []
      const query = outgoingQuery(request)
      if (!query) return []
      if (cacheMeeting !== request.meetingStartedAt) {
        cacheMeeting = request.meetingStartedAt
        cache.clear()
      }
      const jobs: Promise<CoachSourceTip[]>[] = []
      const covered = new Set<string>()
      for (const b of wanted) {
        if (b.reg.state !== 'enabled') continue
        const tool = readTool(b.reg)
        if (!tool) continue
        covered.add(b.sourceId)
        const key = `${b.sourceId}|${query}`
        let held = cache.get(key)
        if (!held) {
          if (cache.size >= CACHE_MAX) cache.clear()
          held = ask(b, tool, query)
          cache.set(key, held)
        }
        jobs.push(held)
      }
      if (deps.readBrain) {
        for (const conn of brain) {
          if (covered.has(conn.id)) continue
          const key = `brain|${conn.id}|${query}`
          let held = cache.get(key)
          if (!held) {
            if (cache.size >= CACHE_MAX) cache.clear()
            const read = deps.readBrain
            held = read(conn, query).then(
              (texts) => tipsFrom(texts, conn.id === SPOTLIGHT_REF_ID ? 'reference' : 'context', conn.id, deps.redact),
              () => []
            )
            cache.set(key, held)
          }
          jobs.push(held)
        }
      }
      // A reference (the Spotlight Ref slot) comes before a context line.
      const merged = (await Promise.all(jobs))
        .flat()
        .sort((a, b) => Number(b.kind === 'reference') - Number(a.kind === 'reference'))
      return merged.slice(0, SOURCE_TIPS_MAX)
    }
  }
}

export type CoachSources = ReturnType<typeof createCoachSources>
