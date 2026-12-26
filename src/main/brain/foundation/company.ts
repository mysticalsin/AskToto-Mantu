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

/** Maps one company-brain record onto the foundation types. Unknown shapes are dropped. */
export function mapCompanyRecord(raw: unknown): CompanyHit | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const type = typeof rec.type === 'string' ? rec.type : ''
  if (!PAGE_TYPES.has(type)) return null
  const title = String(rec.title ?? rec.name ?? '').trim().slice(0, 240)
  if (!title) return null
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : title
  const body = String(rec.body ?? rec.description ?? '').slice(0, 400)
  return { id: id.slice(0, 240), type, title, body }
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
  share(page: CompanySharePage): Promise<{ ok: boolean }>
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

export function previewCompanyShare(page: CompanySharePage): SharePreview {
  if (page.transcript || page.confidential) return { ok: false, error: 'refused' }
  return { ok: true, preview: `${page.title}\n${page.body}`.slice(0, 400) }
}

export async function shareToCompanyBrain(
  brain: CompanyBrain,
  page: CompanySharePage
): Promise<{ ok: boolean }> {
  const preview = previewCompanyShare(page)
  if (!preview.ok || !brain.connected()) return { ok: false }
  return brain.share(page)
}

let slot: CompanyBrain | null = null

export function installCompanyBrain(brain: CompanyBrain | null): void {
  slot = brain
}

export function installedCompanyBrain(): CompanyBrain | null {
  return slot
}
