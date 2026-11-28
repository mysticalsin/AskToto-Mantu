import { CUSTOM_MCP_ID } from '@shared/custom-mcp'
import { contextRecord, quoteAsData } from '@shared/context-authority'
import type { ContextManifestEntry } from '@shared/context-manifest'
import { redactSecrets } from '@shared/redact'
import type { CompanySharePage } from '@shared/brain-structure'
import {
  cappedCompanyPage,
  installCompanyBrain,
  mapCompanyRecord,
  previewCompanyShare,
  type CompanyBrain,
  type CompanyHit,
  type SharePreview
} from '../../brain/foundation/company'
import { customToolEffectClass, researchQueryArg } from './effect-class'
import { cutAtCodePoint } from './research-gate'

/** Catalog id from the admin policy. The endpoint itself is never stored here. */
export const COMPANY_CATALOG_ID = 'company-brain'
export const COMPANY_LABEL = 'Company knowledge'
export const COMPANY_OFF = 'Off'
export const COMPANY_UNAVAILABLE = 'Company knowledge is unavailable.'
export const COMPANY_CONNECTED = 'Connected. Company knowledge is read-only until you share a page.'
export const COMPANY_SHARED = 'Shared.'
export const COMPANY_SHARE_FAILED = 'Could not share.'
export const COMPANY_SHARE_REFUSED = 'Refused.'

const SHARE_TOOL = 'share_page'
const HIT_CAP = 5
const QUERY_MAX = 1000
const TEXT_CAP = 100_000
const RECALL_MAX = 240
const DEFAULT_TIMEOUT_MS = 3000
/** Under the CLI answer cap (1500ms) so a hung company call cannot drop the rest of Ask. */
export const COMPANY_ASK_WAIT_MS = 800
const EMPTY_ASK = { blocks: [] as string[], sources: [] as ContextManifestEntry[] }

export interface CompanyToolRow {
  name: string
  effect: 'read' | 'create'
  properties: string[]
}

export interface CompanyServerRow {
  id: string
  catalogId?: string
  state: string
  health: string
  label: string
  allowedTools: string[]
  tools: CompanyToolRow[]
}

export interface CompanyCallInput {
  purpose: 'search' | 'share'
  id: string
  tool: string
  args: Record<string, unknown>
  signal?: AbortSignal
  ownerWebContentsId?: number
}

export interface CompanyCallResult {
  ok: true
  texts: string[]
}

type CompanyCall = (input: CompanyCallInput) => Promise<CompanyCallResult | { ok: false }>

interface ServiceCallInput {
  id: string
  tool: string
  args: Record<string, unknown>
  signal?: AbortSignal
  ownerWebContentsId?: number
}

interface ServiceCallResult {
  ok: boolean
  effect?: string
  output?: unknown
}

export interface CompanyLinkDeps {
  list: () => Promise<CompanyServerRow[]>
  callTool: CompanyCall
  timeoutMs?: number
  /** How long a failed search stays down before Ask or Recall tries again. */
  downMs?: number
  now?: () => number
  requestEnable?: (input: {
    id: string
    allowedTools?: string[]
    ownerWebContentsId?: number
  }) => Promise<{ ok: boolean }>
  setCatalogId?: (id: string, catalogId: string) => Promise<unknown>
}

export interface CompanyAsk {
  blocks: string[]
  sources: ContextManifestEntry[]
}

export interface CompanyLink {
  brain: CompanyBrain
  prompt(question: string, signal?: AbortSignal): Promise<CompanyAsk>
  recall(query: string): Promise<string>
  status(): Promise<string>
  enable(ownerWebContentsId: number | undefined): Promise<{ ok: boolean; line: string }>
  bind(id: string): Promise<{ ok: boolean }>
  preview(page: CompanySharePage): Promise<SharePreview>
  /** A company call that missed the Ask cap stays down so the next gather does not call again. */
  abandonSearch(): void
}

type Bounded =
  | { ok: true; texts: string[] }
  | { ok: false; reason: 'abort' | 'timeout' | 'fail' }

/** Maps a custom MCP registration onto the row this link reads. No address is copied. */
export function companyRowFromRegistration(reg: {
  id: string
  catalogId?: string
  state: string
  health: string
  label: string
  allowedTools: readonly string[]
  tools: readonly { name: string; effect: 'read' | 'create'; properties: readonly string[] }[]
}): CompanyServerRow {
  return {
    id: reg.id,
    ...(reg.catalogId ? { catalogId: reg.catalogId } : {}),
    state: reg.state,
    health: reg.health,
    label: reg.label,
    allowedTools: [...reg.allowedTools],
    tools: reg.tools.map((tool) => ({
      name: tool.name,
      effect: tool.effect,
      properties: [...tool.properties]
    }))
  }
}

/**
 * Adapts the custom MCP service call. A search never carries the window id, and a search the service
 * did not class as read is dropped. Share keeps the window id so the confirm card can draw.
 */
export function adaptCompanyCall(
  call: (input: ServiceCallInput) => Promise<ServiceCallResult>
): CompanyCall {
  return async (input) => {
    const wire: ServiceCallInput = { id: input.id, tool: input.tool, args: input.args }
    if (input.signal) wire.signal = input.signal
    if (input.purpose === 'share' && input.ownerWebContentsId !== undefined) {
      wire.ownerWebContentsId = input.ownerWebContentsId
    }
    let result: ServiceCallResult
    try {
      result = await call(wire)
    } catch {
      return { ok: false }
    }
    if (!result.ok) return { ok: false }
    if (input.purpose === 'search' && result.effect !== 'read') return { ok: false }
    return { ok: true, texts: textsOf(result.output) }
  }
}

function textsOf(output: unknown): string[] {
  const content = (output as { content?: unknown } | null)?.content
  if (!Array.isArray(content)) return []
  const texts: string[] = []
  for (const part of content) {
    if (texts.length >= 8) break
    if (!part || typeof part !== 'object') continue
    const text = (part as { text?: unknown }).text
    if (typeof text === 'string' && text.length > 0) texts.push(text)
  }
  return texts
}

function enabledCompany(rows: readonly CompanyServerRow[]): CompanyServerRow | null {
  return rows.find((row) => row.catalogId === COMPANY_CATALOG_ID && row.state === 'enabled') ?? null
}

function readTool(row: CompanyServerRow): { name: string; arg: string } | null {
  for (const tool of row.tools) {
    if (!row.allowedTools.includes(tool.name)) continue
    if (customToolEffectClass(tool) !== 'read') continue
    const arg = researchQueryArg(tool)
    if (arg) return { name: tool.name, arg }
  }
  return null
}

function shareTool(row: CompanyServerRow): CompanyToolRow | null {
  return (
    row.tools.find((tool) => tool.name === SHARE_TOOL && row.allowedTools.includes(tool.name)) ?? null
  )
}

function enableTools(row: CompanyServerRow): string[] {
  const names: string[] = []
  for (const tool of row.tools) {
    if (tool.name === SHARE_TOOL || customToolEffectClass(tool) === 'read') names.push(tool.name)
  }
  return names
}

function hitsFromTexts(texts: readonly string[]): CompanyHit[] {
  const hits: CompanyHit[] = []
  for (const text of texts) {
    if (hits.length >= HIT_CAP) break
    if (!text.trim() || text.length > TEXT_CAP) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      continue
    }
    const items = Array.isArray(parsed) ? parsed : [parsed]
    for (const item of items) {
      if (hits.length >= HIT_CAP) break
      const hit = mapCompanyRecord(item)
      if (hit) hits.push(hit)
    }
  }
  return hits
}

function blockFor(hits: readonly CompanyHit[]): string {
  const body = hits.map((hit) => (hit.body ? `${hit.title}\n${hit.body}` : hit.title)).join('\n')
  return quoteAsData(contextRecord('connector', body), COMPANY_LABEL)
}

function sourceFor(block: string): ContextManifestEntry {
  return {
    origin: 'connector',
    authority: 'data',
    sourceId: COMPANY_CATALOG_ID,
    bytes: Buffer.byteLength(block, 'utf8'),
    via: 'ask',
    label: COMPANY_LABEL
  }
}

function shareArgs(tool: CompanyToolRow, page: CompanySharePage): Record<string, string> {
  const args: Record<string, string> = {}
  for (const key of tool.properties) {
    if (key === 'title') args.title = page.title
    else if (key === 'body') args.body = page.body
    else if (key === 'type') args.type = page.type
  }
  return args
}

export function createCompanyLink(deps: CompanyLinkDeps): CompanyLink {
  const timeoutMs = Math.min(Math.max(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), 8000)
  const downMs = Math.min(Math.max(deps.downMs ?? 15_000, 0), 60_000)
  const now = deps.now ?? Date.now
  let snapshot: CompanyServerRow[] = []
  let failed = false
  let downUntil = 0
  let ticket = 0
  /** The Ask cap aborts this flight only. A later recall keeps its own signal. */
  let askFlight: AbortController | null = null

  const loadRows = async (): Promise<CompanyServerRow[] | null> => {
    try {
      const rows = await deps.list()
      snapshot = Array.isArray(rows) ? rows : []
      return snapshot
    } catch {
      snapshot = []
      return null
    }
  }

  const abandonSearch = (): void => {
    ticket += 1
    failed = true
    downUntil = now() + downMs
    const flight = askFlight
    askFlight = null
    flight?.abort()
  }

  const callBounded = async (
    input: CompanyCallInput,
    signal?: AbortSignal,
    trackAsk = false
  ): Promise<Bounded> => {
    const ac = new AbortController()
    if (trackAsk) askFlight = ac
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort()
    }, timeoutMs)
    const onOuter = (): void => ac.abort()
    signal?.addEventListener('abort', onOuter)
    // Invoke before any await so an already-aborted Ask still starts the call and can observe the signal.
    let started: Promise<CompanyCallResult | { ok: false }>
    try {
      started = deps.callTool({ ...input, signal: ac.signal })
    } catch {
      started = Promise.resolve({ ok: false })
    }
    const pending = started.then(
      (value) => ({ kind: 'value' as const, value }),
      () => ({ kind: 'error' as const })
    )
    try {
      if (signal?.aborted) return { ok: false, reason: 'abort' }
      const raced = await Promise.race([
        pending,
        new Promise<{ kind: 'abort' }>((resolve) => {
          if (ac.signal.aborted) resolve({ kind: 'abort' })
          else ac.signal.addEventListener('abort', () => resolve({ kind: 'abort' }), { once: true })
        })
      ])
      if (signal?.aborted && !timedOut) return { ok: false, reason: 'abort' }
      if (raced.kind === 'abort') return { ok: false, reason: timedOut ? 'timeout' : 'abort' }
      if (raced.kind === 'error' || !raced.value.ok) return { ok: false, reason: 'fail' }
      return { ok: true, texts: raced.value.texts }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onOuter)
      if (askFlight === ac) askFlight = null
      ac.abort()
    }
  }

  const searchHits = async (query: string, signal?: AbortSignal, trackAsk = false): Promise<CompanyHit[]> => {
    const redacted = cutAtCodePoint(redactSecrets(query).trim(), QUERY_MAX)
    if (!redacted) return []
    if (now() < downUntil) throw new Error('unavailable')
    const mine = ++ticket
    const rows = await loadRows()
    // The ask cap can abandon this search while the catalog read is still in flight. Do not start the call.
    if (mine !== ticket || now() < downUntil) throw new Error('unavailable')
    if (!rows) {
      if (signal?.aborted) return []
      throw new Error('unavailable')
    }
    const row = enabledCompany(rows)
    const tool = row ? readTool(row) : null
    if (!row || !tool) return []
    const result = await callBounded(
      { purpose: 'search', id: row.id, tool: tool.name, args: { [tool.arg]: redacted } },
      signal,
      trackAsk
    )
    if (!result.ok) {
      if (result.reason === 'abort') return []
      if (mine === ticket) {
        failed = true
        downUntil = now() + downMs
      }
      throw new Error('unavailable')
    }
    if (mine === ticket) {
      failed = false
      downUntil = 0
    }
    return hitsFromTexts(result.texts)
  }

  const share: CompanyBrain['share'] = async (page, opts) => {
    if (!previewCompanyShare(page).ok) return { ok: false }
    const shown = cappedCompanyPage(page)
    const rows = await loadRows()
    const row = rows ? enabledCompany(rows) : null
    const tool = row ? shareTool(row) : null
    if (!row || !tool) return { ok: false }
    const owner = opts?.ownerWebContentsId
    const result = await callBounded({
      purpose: 'share',
      id: row.id,
      tool: tool.name,
      args: shareArgs(tool, shown),
      ...(owner !== undefined ? { ownerWebContentsId: owner } : {})
    })
    return { ok: result.ok }
  }

  const brain: CompanyBrain = {
    connected: () => enabledCompany(snapshot) !== null,
    sourceLabel: COMPANY_LABEL,
    search: (query) => searchHits(query),
    share
  }

  const link: CompanyLink = {
    brain,
    prompt: async (question, signal) => {
      try {
        const hits = await searchHits(typeof question === 'string' ? question : '', signal, true)
        if (!hits.length) return EMPTY_ASK
        const block = blockFor(hits)
        return { blocks: [block], sources: [sourceFor(block)] }
      } catch {
        return EMPTY_ASK
      }
    },
    recall: async (query) => {
      const rows = await loadRows()
      if (!rows) return COMPANY_UNAVAILABLE
      const row = enabledCompany(rows)
      if (!row) return ''
      if (!readTool(row) || now() < downUntil) return COMPANY_UNAVAILABLE
      try {
        const hits = await searchHits(typeof query === 'string' ? query : '')
        if (now() < downUntil) return COMPANY_UNAVAILABLE
        if (!hits.length) return ''
        const titles = hits.map((hit) => hit.title.replace(/\s+/g, ' ').trim()).filter(Boolean)
        if (!titles.length) return ''
        return cutAtCodePoint(`${COMPANY_LABEL}: ${titles.join('; ')}`, RECALL_MAX)
      } catch {
        return COMPANY_UNAVAILABLE
      }
    },
    status: async () => {
      const rows = await loadRows()
      if (!rows) return COMPANY_UNAVAILABLE
      const row = enabledCompany(rows)
      if (!row) return COMPANY_OFF
      if (!readTool(row) || failed) return COMPANY_UNAVAILABLE
      return COMPANY_CONNECTED
    },
    enable: async (owner) => {
      if (typeof owner !== 'number' || !Number.isInteger(owner)) return { ok: false, line: COMPANY_OFF }
      const rows = await loadRows()
      const company = (rows ?? []).filter((row) => row.catalogId === COMPANY_CATALOG_ID)
      const row = company.find((item) => item.state !== 'enabled') ?? company[0] ?? null
      if (!row || !deps.requestEnable) return { ok: false, line: COMPANY_OFF }
      const allowedTools = enableTools(row)
      if (!allowedTools.length) return { ok: false, line: COMPANY_OFF }
      try {
        const result = await deps.requestEnable({
          id: row.id,
          allowedTools,
          ownerWebContentsId: owner
        })
        return result.ok ? { ok: true, line: COMPANY_CONNECTED } : { ok: false, line: COMPANY_OFF }
      } catch {
        return { ok: false, line: COMPANY_OFF }
      }
    },
    bind: async (id) => {
      if (!CUSTOM_MCP_ID.test(id)) return { ok: false }
      const rows = await loadRows()
      if (!rows || rows.some((row) => row.catalogId === COMPANY_CATALOG_ID)) return { ok: false }
      const row = rows.find((item) => item.id === id && item.state === 'enabled' && !item.catalogId)
      if (!row || !readTool(row) || !deps.setCatalogId) return { ok: false }
      try {
        const saved = await deps.setCatalogId(id, COMPANY_CATALOG_ID)
        return { ok: saved != null }
      } catch {
        return { ok: false }
      }
    },
    preview: async (page) => {
      const open = previewCompanyShare(page)
      if (!open.ok) return open
      const rows = await loadRows()
      const row = rows ? enabledCompany(rows) : null
      const tool = row ? shareTool(row) : null
      if (!tool) return open
      return previewCompanyShare(page, tool.properties)
    },
    abandonSearch
  }

  void loadRows()
  return link
}

let installed: CompanyLink | null = null

export function installCompanyLink(link: CompanyLink | null): void {
  installed = link
  installCompanyBrain(link ? link.brain : null)
}

export function companyRecallLine(query: string): Promise<string> {
  if (!installed) return Promise.resolve('')
  return installed.recall(query).catch(() => '')
}

export function companyStatusLine(): Promise<string> {
  if (!installed) return Promise.resolve(COMPANY_OFF)
  return installed.status().catch(() => COMPANY_UNAVAILABLE)
}

export function enableCompanyBrain(
  ownerWebContentsId: number | undefined
): Promise<{ ok: boolean; line: string }> {
  if (!installed) return Promise.resolve({ ok: false, line: COMPANY_OFF })
  return installed.enable(ownerWebContentsId).catch(() => ({ ok: false, line: COMPANY_OFF }))
}

export function bindCompanyServer(id: string): Promise<{ ok: boolean }> {
  if (!installed) return Promise.resolve({ ok: false })
  return installed.bind(id).catch(() => ({ ok: false }))
}

/** The line the user must see before a share. It is only the fields the connected tool will send. */
export function companySharePreview(page: CompanySharePage): Promise<SharePreview> {
  if (!installed) return Promise.resolve(previewCompanyShare(page))
  return installed.preview(page).catch(() => previewCompanyShare(page))
}

type ResearchGather = (
  prompt: string,
  signal?: AbortSignal
) => Promise<{ blocks: readonly string[]; sources: readonly ContextManifestEntry[] }>

type CompanyAskSource = {
  prompt: CompanyLink['prompt']
  abandonSearch?: () => void
}

/** Ask runs company knowledge beside other research. A failure adds nothing and never rejects the ask. */
export function attachCompanyAsk<T extends { gather: ResearchGather }>(research: T, company: CompanyAskSource): T {
  return {
    ...research,
    gather: async (prompt, signal) => {
      const ownPromise = research.gather(prompt, signal).catch(() => EMPTY_ASK)
      const extraPromise = company.prompt(prompt, signal).catch(() => EMPTY_ASK)
      let timer: ReturnType<typeof setTimeout> | undefined
      const winner = await Promise.race([
        extraPromise.then((value) => ({ kind: 'extra' as const, value })),
        new Promise<{ kind: 'cap' }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'cap' }), COMPANY_ASK_WAIT_MS)
        })
      ])
      if (timer) clearTimeout(timer)
      if (winner.kind === 'cap' && !signal?.aborted) company.abandonSearch?.()
      const extra = winner.kind === 'extra' ? winner.value : EMPTY_ASK
      const own = await ownPromise
      return { blocks: [...own.blocks, ...extra.blocks], sources: [...own.sources, ...extra.sources] }
    }
  }
}
