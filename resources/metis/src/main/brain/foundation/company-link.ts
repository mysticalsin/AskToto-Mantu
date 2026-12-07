import type { CompanySharePage } from '@shared/brain-structure'
import { CUSTOM_MCP_ID } from '@shared/custom-mcp'
import type { ContextManifestEntry } from '@shared/context-manifest'
import type { CustomMcpService } from '../../features/custom-mcp/custom-mcp-service'
import { customToolEffectClass, researchQueryArg } from '../../features/custom-mcp/effect-class'
import type { Registration } from '../../features/custom-mcp/registry'
import { cutAtCodePoint } from '../../features/custom-mcp/research-gate'
import { renderToolOutput, sanitizeToolOutput } from '../../features/custom-mcp/untrusted-output'
import {
  installCompanyBrain,
  mapCompanyRecord,
  previewCompanyShare,
  type CompanyBrain,
  type CompanyHit
} from './company'

export const COMPANY_BRAIN_CATALOG_ID = 'company-brain'
export const COMPANY_ASK_WAIT_MS = 800
export const HISTORY_COMPANY_WAIT_MS = 250
export const COMPANY_DOWN_MS = 30_000
export const COMPANY_QUERY_MAX = 1000
export const COMPANY_TEXT_MAX = 1200
export const COMPANY_MAX_HITS = 5
export const COMPANY_RECALL_LINE_MAX = 240

const SHARE_TOOL_NAME = /(?:^|[_.-])(share|publish|contribute|create_page|add_page)(?:$|[_.-])/i
const HAS_URL = /\b(?:https?:\/\/|mailto:|ftp:\/\/)/i

export interface CompanyBrainLinkDeps {
  enabled(): boolean
  registry: { list(): Promise<Registration[]> }
  service: Pick<CustomMcpService, 'callTool'>
  now?(): number
  askWaitMs?: number
  recallWaitMs?: number
  downMs?: number
}

export interface CompanyBrainLink {
  status(): Promise<{ connected: boolean; line: string; serverId: string | null }>
  bindServer(id: string): Promise<{ ok: boolean; line: string }>
  search(query: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<CompanyHit[]>
  askBlock(
    query: string,
    opts?: { signal?: AbortSignal }
  ): Promise<{ block: string; source: ContextManifestEntry } | null>
  recallLine(query: string): Promise<string | null>
  sharePreview(page: CompanySharePage): Promise<{ ok: true; line: string } | { ok: false; error: string; line: string }>
  share(
    page: CompanySharePage,
    ownerWebContentsId?: number
  ): Promise<{ ok: boolean; line: string }>
  reset(): void
}

function findReadTool(reg: Registration): { name: string; arg: string } | null {
  if (reg.state !== 'enabled') return null
  for (const tool of reg.tools) {
    if (!reg.allowedTools.includes(tool.name)) continue
    if (customToolEffectClass(tool) !== 'read') continue
    const arg = researchQueryArg(tool)
    if (arg) return { name: tool.name, arg }
  }
  return null
}

function findShareTool(reg: Registration): { name: string; fields: Set<string> } | null {
  if (reg.state !== 'enabled') return null
  for (const tool of reg.tools) {
    if (!reg.allowedTools.includes(tool.name)) continue
    if (!SHARE_TOOL_NAME.test(tool.name)) continue
    const props = Array.isArray(tool.properties) ? tool.properties : ['title', 'body', 'type']
    const fields = new Set<string>(props.length > 0 ? props : ['title', 'body', 'type'])
    return { name: tool.name, fields }
  }
  return null
}

function extractTexts(output: unknown): unknown[] {
  const content = (output as { content?: unknown } | null)?.content
  if (!Array.isArray(content)) return []
  return content.map((p) => (p && typeof p === 'object' ? (p as { text?: unknown }).text : undefined))
}

function parseHits(output: unknown): CompanyHit[] {
  const texts = extractTexts(output)
  const hits: CompanyHit[] = []
  for (const raw of texts) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : [parsed]
      for (const item of list) {
        const mapped = mapCompanyRecord(item)
        if (mapped) hits.push(mapped)
        if (hits.length >= COMPANY_MAX_HITS) return hits
      }
      if (hits.length > 0) continue
    } catch {
      /* treat as plain sanitized text hit below */
    }
    const clean = sanitizeToolOutput([trimmed]).text.trim()
    if (clean) {
      hits.push({
        id: `hit-${hits.length + 1}`,
        type: 'topic',
        title: cutAtCodePoint(clean.split('\n')[0] ?? 'Company knowledge', 120),
        body: cutAtCodePoint(clean, 400)
      })
      if (hits.length >= COMPANY_MAX_HITS) return hits
    }
  }
  return hits
}

function buildSharePayload(page: CompanySharePage, fields: Set<string>): Record<string, string> {
  const out: Record<string, string> = {}
  const title = cutAtCodePoint(page.title.trim(), 240)
  const body = cutAtCodePoint(page.body.trim(), 400)
  if (fields.has('title')) out.title = title
  if (fields.has('body')) out.body = body
  if (fields.has('type') && page.type) out.type = page.type.slice(0, 64)
  if (Object.keys(out).length === 0) out.title = title
  return out
}

function formatSharePreview(payload: Record<string, string>): string {
  const parts = [payload.title, payload.body].filter((x): x is string => Boolean(x && x.trim()))
  return cutAtCodePoint(parts.join('\n'), 400)
}

function formatRecallLine(hits: readonly CompanyHit[]): string | null {
  for (const hit of hits) {
    const combined = `${hit.title}${hit.body ? ` — ${hit.body}` : ''}`.replace(/\s+/g, ' ').trim()
    if (!combined || HAS_URL.test(combined)) continue
    return cutAtCodePoint(combined, COMPANY_RECALL_LINE_MAX)
  }
  return null
}

let activeLink: CompanyBrainLink | null = null

export function installedCompanyBrainLink(): CompanyBrainLink | null {
  return activeLink
}

export function createCompanyBrainLink(deps: CompanyBrainLinkDeps): CompanyBrainLink {
  const now = deps.now ?? Date.now
  const askWaitMs = deps.askWaitMs ?? COMPANY_ASK_WAIT_MS
  const recallWaitMs = deps.recallWaitMs ?? HISTORY_COMPANY_WAIT_MS
  const downMs = deps.downMs ?? COMPANY_DOWN_MS

  let boundServerId: string | null = null
  let downUntil = 0

  async function resolveRegistration(): Promise<Registration | null> {
    if (!deps.enabled()) return null
    let rows: Registration[]
    try {
      rows = await deps.registry.list()
    } catch {
      return null
    }
    const catalog = rows.find((r) => r.catalogId === COMPANY_BRAIN_CATALOG_ID && r.state === 'enabled')
    if (catalog) return catalog
    if (boundServerId) {
      const bound = rows.find((r) => r.id === boundServerId && r.state === 'enabled' && !r.catalogId)
      if (bound && findReadTool(bound)) return bound
    }
    return null
  }

  async function runReadCall(
    query: string,
    timeoutMs: number,
    outerSignal?: AbortSignal
  ): Promise<{ reg: Registration; toolName: string; hits: CompanyHit[]; rawText: string } | null> {
    if (!deps.enabled()) return null
    if (now() < downUntil) return null
    const trimmed = query.trim()
    if (!trimmed) return null
    const cappedQuery = cutAtCodePoint(trimmed, COMPANY_QUERY_MAX)

    const ac = new AbortController()
    let timedOut = false
    const onOuterAbort = (): void => ac.abort()
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort()
    }, timeoutMs)

    const stopped = new Promise<null>((resolve) =>
      ac.signal.addEventListener('abort', () => resolve(null), { once: true })
    )

    const work = (async () => {
      try {
        const reg = await resolveRegistration()
        if (!reg || ac.signal.aborted) return null
        const tool = findReadTool(reg)
        if (!tool || ac.signal.aborted) return null
        const res = await deps.service.callTool({
          id: reg.id,
          tool: tool.name,
          args: { [tool.arg]: cappedQuery },
          signal: ac.signal
        })
        if (!res.ok || res.effect !== 'read') {
          if (!outerSignal?.aborted) downUntil = now() + downMs
          return null
        }
        const hits = parseHits(res.output)
        const clean = sanitizeToolOutput(extractTexts(res.output))
        return { reg, toolName: tool.name, hits, rawText: clean.text.trim() }
      } catch {
        if (!outerSignal?.aborted) downUntil = now() + downMs
        return null
      }
    })()

    try {
      const result = await Promise.race([work, stopped])
      if (timedOut && !outerSignal?.aborted) {
        downUntil = now() + downMs
      }
      return result
    } finally {
      clearTimeout(timer)
      outerSignal?.removeEventListener('abort', onOuterAbort)
      ac.abort()
    }
  }

  const link: CompanyBrainLink = {
    async status() {
      const reg = await resolveRegistration()
      if (!reg || !findReadTool(reg)) {
        return { connected: false, line: 'Off', serverId: null }
      }
      const degraded = now() < downUntil
      return {
        connected: true,
        line: degraded ? 'Temporarily unavailable' : 'Connected',
        serverId: reg.id
      }
    },

    async bindServer(id: string) {
      if (!deps.enabled() || !CUSTOM_MCP_ID.test(id)) {
        return { ok: false, line: 'Company knowledge is unavailable.' }
      }
      const rows = await deps.registry.list().catch(() => [])
      const catalogExists = rows.some((r) => r.catalogId === COMPANY_BRAIN_CATALOG_ID && r.state === 'enabled')
      if (catalogExists) return { ok: false, line: 'Connected' }
      const target = rows.find((r) => r.id === id && r.state === 'enabled' && !r.catalogId)
      if (!target || !findReadTool(target)) {
        return { ok: false, line: 'Off' }
      }
      boundServerId = target.id
      downUntil = 0
      return { ok: true, line: 'Connected' }
    },

    async search(query, opts) {
      const result = await runReadCall(query, opts?.timeoutMs ?? askWaitMs, opts?.signal)
      return result ? result.hits : []
    },

    async askBlock(query, opts) {
      const result = await runReadCall(query, askWaitMs, opts?.signal)
      if (!result) return null
      const summaryText =
        result.hits.length > 0
          ? result.hits.map((h) => `- [${h.type}] ${h.title}${h.body ? `: ${h.body}` : ''}`).join('\n')
          : result.rawText
      if (!summaryText) return null
      const rendered = renderToolOutput({
        serverId: result.reg.id,
        label: 'Company knowledge',
        tool: result.toolName,
        text: cutAtCodePoint(summaryText, COMPANY_TEXT_MAX),
        fetchedAt: now()
      })
      return {
        block: rendered.block,
        source: {
          origin: 'connector',
          authority: 'data',
          sourceId: 'company-brain',
          bytes: Buffer.byteLength(rendered.block, 'utf8'),
          via: 'ask',
          label: 'Company knowledge'
        }
      }
    },

    async recallLine(query) {
      const result = await runReadCall(query, recallWaitMs)
      if (!result || result.hits.length === 0) return null
      return formatRecallLine(result.hits)
    },

    async sharePreview(page) {
      const base = previewCompanyShare(page)
      if (!base.ok) return { ok: false, error: 'refused', line: 'Refused.' }
      const reg = await resolveRegistration()
      if (!reg) return { ok: true, line: base.preview }
      const shareTool = findShareTool(reg)
      if (!shareTool) return { ok: true, line: base.preview }
      const payload = buildSharePayload(page, shareTool.fields)
      return { ok: true, line: formatSharePreview(payload) }
    },

    async share(page, ownerWebContentsId) {
      const base = previewCompanyShare(page)
      if (!base.ok) return { ok: false, line: 'Refused.' }
      const reg = await resolveRegistration()
      if (!reg) return { ok: false, line: 'Company knowledge is unavailable.' }
      const shareTool = findShareTool(reg)
      if (!shareTool) return { ok: false, line: 'Company knowledge is unavailable.' }
      const args = buildSharePayload(page, shareTool.fields)
      try {
        const res = await deps.service.callTool({
          id: reg.id,
          tool: shareTool.name,
          args,
          ...(ownerWebContentsId !== undefined ? { ownerWebContentsId } : {})
        })
        return res.ok ? { ok: true, line: 'Shared.' } : { ok: false, line: 'Could not share.' }
      } catch {
        return { ok: false, line: 'Could not share.' }
      }
    },

    reset() {
      boundServerId = null
      downUntil = 0
    }
  }

  return link
}

/** Installs a CompanyBrainLink as both the active link and the legacy CompanyBrain foundation slot. */
export function activateCompanyBrainLink(link: CompanyBrainLink | null): void {
  activeLink = link
  if (!link) {
    installCompanyBrain(null)
    return
  }
  const adapter: CompanyBrain = {
    connected: () => activeLink !== null,
    sourceLabel: 'Company knowledge',
    search: (q) => link.search(q),
    share: async (page) => {
      const r = await link.share(page)
      return { ok: r.ok }
    }
  }
  installCompanyBrain(adapter)
}
