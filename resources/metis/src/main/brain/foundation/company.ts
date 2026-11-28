import type { CompanySharePage } from '@shared/brain-structure'

const PAGE_TYPES = new Set([
  'person',
  'organization',
  'project',
  'decision',
  'meeting',
  'topic',
  'data-source'
])

/** `text.slice(0, max)` that never leaves a lone surrogate at the end. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** The title and body that a preview shows and a share sends. Both stay inside the same caps. */
export function cappedCompanyPage(page: CompanySharePage): CompanySharePage {
  return { ...page, title: cut(page.title, 240), body: cut(page.body, 400) }
}

/** Maps one company-brain record onto the foundation types. Unknown shapes are dropped. */
export function mapCompanyRecord(raw: unknown): CompanyHit | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const type = typeof rec.type === 'string' ? rec.type : ''
  if (!PAGE_TYPES.has(type)) return null
  const title = cut(String(rec.title ?? rec.name ?? '').trim(), 240)
  if (!title) return null
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : title
  const body = cut(String(rec.body ?? rec.description ?? ''), 400)
  return { id: cut(id, 240), type, title, body }
}

export interface CompanyHit {
  id: string
  type: string
  title: string
  body: string
}

export interface CompanyTransport {
  search(query: string): Promise<CompanyHit[]>
  share(page: CompanySharePage): Promise<{ ok: boolean }>
}

export interface CompanyBrain {
  connected(): boolean
  sourceLabel: string
  search(query: string): Promise<CompanyHit[]>
  share(page: CompanySharePage, opts?: { ownerWebContentsId?: number }): Promise<{ ok: boolean }>
}

export type SharePreview = { ok: true; preview: string } | { ok: false; error: string }

/** Connection slot. A transport is injected by tests or, later, by an endpoint Tony provides. */
export function createCompanyBrain(input: {
  url: string | null
  transport: CompanyTransport | null
}): CompanyBrain {
  const url = input.url?.trim() ?? ''
  const transport = input.transport
  const connected = (): boolean => url.length > 0 && transport !== null
  return {
    connected,
    sourceLabel: url,
    search: async (query) => (connected() && transport ? transport.search(query) : []),
    share: async (page) => (connected() && transport ? transport.share(page) : { ok: false })
  }
}

function previewField(page: CompanySharePage, key: string): string {
  if (key === 'title') return page.title
  if (key === 'body') return page.body
  if (key === 'type') return page.type
  return ''
}

/** With `fields`, the preview is only those properties. The default is the title and body that a share sends. */
export function previewCompanyShare(page: CompanySharePage, fields?: readonly string[]): SharePreview {
  if (page.transcript || page.confidential) return { ok: false, error: 'refused' }
  const shown = cappedCompanyPage(page)
  if (!fields) return { ok: true, preview: `${shown.title}\n${shown.body}` }
  const parts: string[] = []
  for (const key of fields) {
    const value = previewField(shown, key)
    if (value) parts.push(value)
  }
  return { ok: true, preview: parts.join('\n') }
}

export async function shareToCompanyBrain(
  brain: CompanyBrain,
  page: CompanySharePage,
  opts?: { ownerWebContentsId?: number }
): Promise<{ ok: boolean }> {
  const preview = previewCompanyShare(page)
  if (!preview.ok) return { ok: false }
  return brain.share(cappedCompanyPage(page), opts)
}

let slot: CompanyBrain | null = null

export function installCompanyBrain(brain: CompanyBrain | null): void {
  slot = brain
}

export function installedCompanyBrain(): CompanyBrain | null {
  return slot
}
