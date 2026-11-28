import { join } from 'node:path'
import type { CompanyBrain } from './company'
import { allowRoots } from './contain'
import { listFiles, readText } from './io'
import { FOUNDATION_FOLDERS, FOLDER_TYPE, legacyConceptKind } from './legacy-map'
import { slugifyConcept } from './slug'
import { headingTitle, parsePage } from './text'

export interface BrainHit {
  origin: 'personal' | 'company'
  layout?: 'legacy' | 'foundation'
  title: string
  type: string
  sourceLabel?: string
}

interface FoundPage {
  type: string
  title: string
  description: string
  aliases: string
  body: string
  confidential: boolean
}

const PAGE_TYPES = new Set([
  'person',
  'organization',
  'project',
  'decision',
  'meeting',
  'topic',
  'data-source'
])

function matches(query: string, parts: string[]): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  return parts.join('\n').toLowerCase().includes(q)
}

async function foundationPages(root: string): Promise<FoundPage[]> {
  return allowRoots([root], () => collectFoundationPages(root))
}

async function collectFoundationPages(root: string): Promise<FoundPage[]> {
  const pages: FoundPage[] = []
  for (const folder of FOUNDATION_FOLDERS) {
    const type = FOLDER_TYPE[folder] ?? 'topic'
    for (const file of await listFiles(join(root, folder))) {
      if (file.rel.includes('/') || file.rel === 'index.md' || !file.rel.endsWith('.md')) continue
      const text = (await readText(join(root, folder, file.rel))) ?? ''
      const parsed = parsePage(text)
      const title = parsed?.fields.title || headingTitle(parsed?.body ?? text)
      if (!title) continue
      pages.push({
        type: parsed?.fields.type || type,
        title,
        description: parsed?.fields.description ?? '',
        aliases: parsed?.fields.aliases ?? '',
        body: parsed?.confidential ? '' : (parsed?.body ?? ''),
        confidential: parsed?.confidential === true
      })
    }
  }
  return pages
}

async function legacyHits(root: string, query: string): Promise<BrainHit[]> {
  return allowRoots([root], () => collectLegacyHits(root, query))
}

async function collectLegacyHits(root: string, query: string): Promise<BrainHit[]> {
  const hits: BrainHit[] = []
  for (const file of await listFiles(root)) {
    if (file.rel.startsWith('.metis/') || !file.rel.endsWith('.json')) continue
    const kind = legacyConceptKind(file.rel)
    if (kind.type === 'engine' || kind.type === 'unknown') continue
    const raw = await readText(join(root, file.rel))
    if (!raw || !raw.trim().startsWith('{')) continue
    let data: { name?: unknown; title?: unknown }
    try {
      data = JSON.parse(raw) as { name?: unknown; title?: unknown }
    } catch {
      continue
    }
    const title = String(data.name || data.title || '').slice(0, 240)
    if (!title || !matches(query, [title])) continue
    hits.push({ origin: 'personal', layout: 'legacy', title, type: kind.type })
  }
  return hits
}

export async function queryBrain(root: string, query: string, company?: CompanyBrain | null): Promise<BrainHit[]> {
  if (!query.trim()) return []
  const personal = new Map<string, BrainHit>()
  for (const page of await foundationPages(root)) {
    const blob = page.confidential ? [page.title] : [page.title, page.description, page.aliases, page.body]
    if (!matches(query, blob)) continue
    const key = `${page.type}:${slugifyConcept(page.title)}`
    if (!personal.has(key)) {
      personal.set(key, { origin: 'personal', layout: 'foundation', title: page.title, type: page.type })
    }
  }
  for (const hit of await legacyHits(root, query)) {
    const key = `${hit.type}:${slugifyConcept(hit.title)}`
    if (!personal.has(key)) personal.set(key, hit)
  }
  const companyHits: BrainHit[] = []
  if (company?.connected()) {
    try {
      for (const hit of await company.search(query)) {
        if (!PAGE_TYPES.has(hit.type) || !matches(query, [hit.title, hit.body])) continue
        companyHits.push({
          origin: 'company',
          title: hit.title,
          type: hit.type,
          sourceLabel: company.sourceLabel
        })
      }
    } catch {
      return [...personal.values()]
    }
  }
  return [...personal.values(), ...companyHits]
}

/** Ask lines from markdown pages only. Empty when the question does not name a page. */
export async function foundationAskLines(root: string, question: string): Promise<string[]> {
  const q = question.trim().toLowerCase()
  if (!q) return []
  const lines: string[] = []
  for (const page of await foundationPages(root)) {
    if (!q.includes(page.title.toLowerCase())) continue
    const desc = !page.confidential && page.description ? `. ${page.description}` : ''
    lines.push(`${page.title}${desc}`.slice(0, 240))
    if (lines.length >= 8) break
  }
  return lines
}
