import { CUSTOM_MCP_MAX_ASK_TOOLS } from '@shared/custom-mcp'
import { redactSecrets } from '@shared/redact'
import type { ContextManifestEntry } from '@shared/context-manifest'
import type { CustomMcpService } from './custom-mcp-service'
import { customToolEffectClass, researchQueryArg } from './effect-class'
import type { Registration } from './registry'
import { cutAtCodePoint, researchCall } from './research-gate'

/** The shape of the built-in Microsoft 365 reader this module needs (declared here to keep the layer boundary). */
export interface ResearchGraphRead {
  call(
    tool: string,
    input: unknown,
    opts?: { signal?: AbortSignal }
  ): Promise<{ ok: true; block: string } | { ok: false }>
}

/**
 * The Ask research fan-out (CAP-30). Main, never the model, picks the tools: only tools the owner opted in to
 * ("Use for Ask"), enabled, allowed, read-class and single-query. At most 3 run in parallel with the redacted question,
 * 8 s each, 4000 characters in total. Tool output is quoted data; it has no path to start another call because this
 * module issues a fixed list of calls once and never parses output for instructions. Failures are dropped silently:
 * no error text from a server reaches the prompt.
 */
export const RESEARCH_TIMEOUT_MS = 8000
export const RESEARCH_TOTAL_CHARS = 4000
export const RESEARCH_QUERY_CHARS = 1000
/** Room kept for the quoting wrapper around each block. */
const WRAPPER_CHARS = 400

/** The built-in Microsoft 365 tools that take exactly one query. Calendar has no query, so it is not a research tool. */
const M365_RESEARCH_TOOLS = ['m365.mail.search', 'm365.files.search']

export interface ResearchGathered {
  blocks: string[]
  sources: ContextManifestEntry[]
}

export interface ResearchSourceDeps {
  /** Kill switch / policy: false means no tool is called at all. */
  enabled(): boolean
  registry: { list(): Promise<Registration[]> }
  service: Pick<CustomMcpService, 'callTool'>
  m365?: { tools(): Promise<readonly string[]>; read: ResearchGraphRead }
  now?(): number
  timeoutMs?: number
}

type Candidate =
  | { kind: 'custom'; id: string; tool: string; sourceId: string; label: string }
  | { kind: 'm365'; tool: string; sourceId: string; label: string }

const EMPTY = (): ResearchGathered => ({ blocks: [], sources: [] })

export function createResearchSource(deps: ResearchSourceDeps) {
  const timeoutMs = deps.timeoutMs ?? RESEARCH_TIMEOUT_MS

  async function candidates(): Promise<Candidate[]> {
    const out: Candidate[] = []
    for (const reg of await deps.registry.list()) {
      if (reg.state !== 'enabled') continue
      for (const name of reg.researchTools ?? []) {
        const tool = reg.tools.find((t) => t.name === name)
        if (!tool || !reg.allowedTools.includes(name)) continue
        if (customToolEffectClass(tool) !== 'read' || !researchQueryArg(tool)) continue
        out.push({
          kind: 'custom',
          id: reg.id,
          tool: name,
          sourceId: `mcp-${reg.id}-${name}`,
          label: reg.label || name
        })
      }
    }
    if (deps.m365) {
      const opted = await deps.m365.tools()
      for (const name of M365_RESEARCH_TOOLS) {
        if (opted.includes(name))
          out.push({ kind: 'm365', tool: name, sourceId: `m365-${name.slice('m365.'.length)}`, label: 'Microsoft 365' })
      }
    }
    return out.slice(0, CUSTOM_MCP_MAX_ASK_TOOLS)
  }

  async function runOne(c: Candidate, query: string, outer: AbortSignal | undefined, textMax: number) {
    const ac = new AbortController()
    const abort = (): void => ac.abort()
    outer?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, timeoutMs)
    const stopped = new Promise<null>((resolve) =>
      ac.signal.addEventListener('abort', () => resolve(null), { once: true })
    )
    const work = (async (): Promise<string | null> => {
      try {
        if (c.kind === 'custom') {
          const r = await researchCall(
            {
              registry: { get: async (id) => (await deps.registry.list()).find((x) => x.id === id) ?? null },
              service: deps.service,
              ...(deps.now ? { now: deps.now } : {})
            },
            { id: c.id, tool: c.tool, query, signal: ac.signal, textMax }
          )
          return r.ok ? r.block : null
        }
        const r = await deps.m365!.read.call(c.tool, { query }, { signal: ac.signal })
        return r.ok ? r.block : null
      } catch {
        return null
      }
    })()
    try {
      return await Promise.race([work, stopped])
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener('abort', abort)
      // Release anything still running (a stdio child dies when the service sees this signal).
      ac.abort()
    }
  }

  /** `onFound` hears each tool as it answers: an answer that stops waiting for a slow one takes along the others. */
  async function gather(
    prompt: string,
    signal?: AbortSignal,
    onFound?: (found: ResearchGathered) => void
  ): Promise<ResearchGathered> {
    try {
      if (!deps.enabled() || signal?.aborted) return EMPTY()
      const trimmed = redactSecrets(typeof prompt === 'string' ? prompt : '').trim()
      const query = cutAtCodePoint(trimmed, RESEARCH_QUERY_CHARS).trim()
      if (!query) return EMPTY()
      const picked = await candidates()
      if (!picked.length || signal?.aborted || !deps.enabled()) return EMPTY()
      const textMax = Math.max(200, Math.floor(RESEARCH_TOTAL_CHARS / picked.length) - WRAPPER_CHARS)
      const source = (c: Candidate, block: string): ContextManifestEntry => ({
        origin: 'connector',
        authority: 'data',
        sourceId: c.sourceId,
        bytes: Buffer.byteLength(block, 'utf8'),
        via: 'ask',
        label: cutAtCodePoint(c.label, 60)
      })
      const results = await Promise.all(
        picked.map(async (c) => {
          const block = await runOne(c, query, signal, textMax)
          if (block) onFound?.({ blocks: [block], sources: [source(c, block)] })
          return block
        })
      )
      if (signal?.aborted) return EMPTY()
      const out = EMPTY()
      let used = 0
      results.forEach((block, i) => {
        if (!block || used + block.length > RESEARCH_TOTAL_CHARS) return
        used += block.length
        out.blocks.push(block)
        out.sources.push(source(picked[i], block))
      })
      return out
    } catch {
      return EMPTY()
    }
  }

  return { gather }
}

export type ResearchSource = ReturnType<typeof createResearchSource>
