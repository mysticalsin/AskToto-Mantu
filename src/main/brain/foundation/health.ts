import { join, posix } from 'node:path'
import { hasMeetingFlag } from '../../features/meetings/meeting-document'
import { allowRoots, isVaultEscape, vaultHasLink } from './contain'
import { FOUNDATION_FOLDERS, FOLDER_TYPE, isLiveStoreFile } from './legacy-map'
import { rebuildIndexes } from './indexes'
import {
  cloudSyncActive,
  exists,
  listFiles,
  losslessText,
  moveFile,
  readText,
  replaceText,
  writeNewVerified
} from './io'
import { DECISION_FILE, MEETING_FILE, SLUG_FILE, slugifyConcept } from './slug'
import {
  assignBody,
  assignFields,
  frontFields,
  headingTitle,
  looksConfidential,
  markdownTargets,
  pageBody,
  parsePage,
  rewriteMarkdownLinks,
  setSection,
  transcriptBody
} from './text'

export interface HealthItem {
  rule: string
  path: string
}

const KNOWN = new Set(['person', 'organization', 'project', 'decision', 'meeting', 'topic', 'data-source'])
const BACKLINK = new Set(['person', 'organization', 'project'])
const TRANSCRIPT_LIMIT = 600
const MARK = '## Transcript'

interface Page {
  rel: string
  folder: string
  stem: string
  text: string
  rawType: string
  inferred: string
  title: string
  aliases: string[]
  body: string
}

async function loadPages(root: string): Promise<{ pages: Page[]; items: HealthItem[] }> {
  const items: HealthItem[] = []
  const pages: Page[] = []
  for (const file of await listFiles(root)) {
    const rel = file.rel
    if (rel.startsWith('.metis/')) continue
    const base = rel.split('/').pop() ?? rel
    if (base === 'index.md' || base === 'transcript.md' || rel === 'log.md') continue
    if (rel.startsWith('meetings/') && /^transcript-\d+\.md$/.test(base)) continue
    if (isLiveStoreFile(rel)) continue
    const folder = rel.includes('/') ? (rel.split('/')[0] ?? '') : ''
    const knownFolder = (FOUNDATION_FOLDERS as readonly string[]).includes(folder)
    if (!knownFolder) {
      items.push({ rule: 'outside', path: rel })
      continue
    }
    if (!rel.endsWith('.md') || rel.split('/').length !== 2) {
      items.push({ rule: 'folder', path: rel })
      continue
    }
    const text = (await readText(join(root, rel))) ?? ''
    const fields = parsePage(text)?.fields ?? {}
    const body = parsePage(text)?.body ?? text
    const rawType = fields.type ?? ''
    const inferred = rawType || FOLDER_TYPE[folder] || ''
    const title = fields.title || headingTitle(body) || base.replace(/\.md$/, '')
    const aliases = (fields.aliases ?? '')
      .split(',')
      .map((alias) => alias.trim())
      .filter((alias) => alias.length > 0)
    pages.push({ rel, folder, stem: base.replace(/\.md$/, ''), text, rawType, inferred, title, aliases, body })
  }
  return { pages, items }
}

function slugBad(page: Page): boolean {
  const name = `${page.stem}.md`
  if (page.folder === 'meetings') return !MEETING_FILE.test(name)
  if (page.folder === 'decisions') return !DECISION_FILE.test(name)
  return !SLUG_FILE.test(name)
}

function transcriptChunk(text: string): string {
  return transcriptBody(text)
}

async function linkBroken(root: string, rel: string, text: string): Promise<boolean> {
  for (const target of markdownTargets(text)) {
    if (target.includes('://') || target.startsWith('mailto:')) continue
    const cleaned = target.split('#')[0]?.split('?')[0] ?? ''
    if (!cleaned) continue
    const abs = posix.normalize(posix.join(posix.dirname(rel), cleaned))
    if (abs.startsWith('..') || !(await exists(join(root, abs)))) return true
  }
  return false
}

function pickKeeper(pages: Page[]): Page {
  const canonical = slugifyConcept(pages[0]?.title ?? '')
  return pages.find((page) => page.stem === canonical) ?? [...pages].sort((a, b) => a.stem.localeCompare(b.stem))[0]
}

async function collectIssues(root: string): Promise<HealthItem[]> {
  const { pages, items } = await loadPages(root)
  for (const page of pages) {
    if (!KNOWN.has(page.rawType)) items.push({ rule: 'front-matter', path: page.rel })
    const expected = page.rawType ? Object.entries(FOLDER_TYPE).find(([, type]) => type === page.rawType)?.[0] : ''
    if (expected && expected !== page.folder) items.push({ rule: 'folder', path: page.rel })
    if (slugBad(page)) items.push({ rule: 'slug', path: page.rel })
    if ((page.rawType === 'meeting' || page.folder === 'meetings') && !page.text.includes('people/')) {
      items.push({ rule: 'orphan', path: page.rel })
    }
    if (BACKLINK.has(page.inferred) && (!page.text.includes('## Meetings') || !page.text.includes('## Decisions'))) {
      items.push({ rule: 'backlink', path: page.rel })
    }
    if (await linkBroken(root, page.rel, page.text)) items.push({ rule: 'link', path: page.rel })
    if (transcriptChunk(page.text).length > TRANSCRIPT_LIMIT) items.push({ rule: 'transcript', path: page.rel })
  }
  const groups = new Map<string, Page[]>()
  for (const page of pages) {
    if (!BACKLINK.has(page.inferred) || !page.title) continue
    const key = `${page.inferred}:${slugifyConcept(page.title)}`
    groups.set(key, [...(groups.get(key) ?? []), page])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const keeper = pickKeeper(group)
    for (const page of group) {
      if (page !== keeper) items.push({ rule: 'duplicate', path: page.rel })
    }
  }
  for (const page of pages) {
    for (const alias of page.aliases) {
      if (slugifyConcept(alias) === slugifyConcept(page.title)) continue
      const key = `${page.inferred}:${slugifyConcept(alias)}`
      if ((groups.get(key) ?? []).some((other) => other.rel !== page.rel)) {
        items.push({ rule: 'duplicate', path: page.rel })
      }
    }
  }
  if (pages.length > 0 && !(await exists(join(root, 'index.md')))) items.push({ rule: 'index', path: 'index.md' })
  for (const folder of FOUNDATION_FOLDERS) {
    const inFolder = pages.filter((page) => page.folder === folder)
    if (inFolder.length === 0) continue
    const index = await readText(join(root, folder, 'index.md'))
    if (!index) {
      items.push({ rule: 'index', path: `${folder}/index.md` })
      continue
    }
    for (const page of inFolder) {
      const name = page.rel.split('/').pop() ?? page.rel
      if (!index.includes(name) && !index.includes(page.title)) {
        items.push({ rule: 'index', path: `${folder}/index.md` })
      }
    }
  }
  return items
}

async function addMissingFrontMatter(root: string, pages: Page[]): Promise<boolean> {
  let changed = false
  for (const page of pages) {
    if (page.rawType) continue
    const type = FOLDER_TYPE[page.folder]
    if (!type) continue
    if ((await losslessText(join(root, page.rel))) == null) continue
    const existing = frontFields(page.text)
    const patch: Record<string, string> = { type }
    if (!existing.title && page.title) patch.title = page.title
    await replaceText(join(root, page.rel), assignFields(page.text, patch))
    changed = true
  }
  return changed
}

async function parkMerged(root: string, rel: string): Promise<string> {
  const slash = rel.lastIndexOf('/')
  const folder = slash >= 0 ? rel.slice(0, slash) : ''
  const name = slash >= 0 ? rel.slice(slash + 1) : rel
  const stem = name.replace(/\.md$/i, '')
  const ext = name.slice(stem.length)
  let destRel = folder ? `${folder}/${name}` : name
  let n = 1
  while (await exists(join(root, '.metis/merged', destRel))) {
    n += 1
    const next = `${stem}-${n}${ext}`
    destRel = folder ? `${folder}/${next}` : next
  }
  await moveFile(join(root, rel), join(root, '.metis/merged', destRel))
  return `.metis/merged/${destRel}`
}

/** What a page states that tells namesakes apart. */
function identity(text: string): Record<string, string> {
  const fields = frontFields(text)
  const stated = {
    company: fields.company || fields.organization || fields.org || fields.account,
    email: fields.email,
    domain: fields.domain
  }
  return Object.fromEntries(
    Object.entries(stated).flatMap(([key, value]) => (value?.trim() ? [[key, value.trim().toLowerCase()]] : []))
  )
}

/**
 * Two namesakes are not one when a page names another company, address or domain than the keeper. A keeper that names
 * none cannot say which of two it is, so neither joins it.
 */
function differentOnes(loser: Page, keeper: Page, group: Page[]): boolean {
  const own = identity(keeper.text)
  return Object.entries(identity(loser.text)).some(([key, value]) =>
    own[key] ? own[key] !== value : group.some((page) => (identity(page.text)[key] ?? value) !== value)
  )
}

/** slugifyConcept drops Đ, Ł, Ø and the like, which would join "Đan" with "An": the letters themselves must agree. */
function sameTitleKey(title: string): string {
  const letters = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
  return `${slugifyConcept(title)}:${letters.replace(/^-+|-+$/g, '')}`
}

/** Pages written from records (migrate.ts). Two records of one name are two, so their pages are never joined. */
async function recordPages(root: string): Promise<Set<string>> {
  try {
    const raw = (await readText(join(root, '.metis/migration-map.json'))) ?? ''
    const map = JSON.parse(raw) as { projections?: { to: string }[] }
    return new Set((map.projections ?? []).map((item) => item.to))
  } catch {
    return new Set()
  }
}

async function mergeExactDuplicates(root: string, pages: Page[]): Promise<boolean> {
  const groups = new Map<string, Page[]>()
  const records = await recordPages(root)
  for (const page of pages) {
    if (records.has(page.rel) || !BACKLINK.has(page.inferred) || !page.title) continue
    const key = `${page.inferred}:${sameTitleKey(page.title)}`
    groups.set(key, [...(groups.get(key) ?? []), page])
  }
  const moves = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const keeper = pickKeeper(group)
    if ((await losslessText(join(root, keeper.rel))) == null) continue
    let body = pageBody(keeper.text)
    let secret = hasMeetingFlag(keeper.text, 'confidential')
    for (const loser of group) {
      if (loser === keeper) continue
      if ((await losslessText(join(root, loser.rel))) == null) continue
      // Both pages stay, and the health report keeps listing them as a possible duplicate.
      if (differentOnes(loser, keeper, group)) continue
      if (hasMeetingFlag(loser.text, 'confidential') || looksConfidential(loser.text)) secret = true
      const extra = pageBody(loser.text).trim()
      moves.set(loser.rel, keeper.rel)
      const parked = await parkMerged(root, loser.rel)
      if (!extra || body.includes(extra)) continue
      // The page itself says so: nobody else would notice two people had become one.
      const note =
        loser.inferred === 'person'
          ? `> Joined with another page of the same name. The original is kept in ${parked}. If these are two people, move it back and give each page its company.\n\n`
          : ''
      body = `${body.trimEnd()}\n\n${note}${extra}\n`
    }
    const fields = frontFields(keeper.text)
    const patch: Record<string, string> = {}
    if (!fields.type && keeper.inferred) patch.type = keeper.inferred
    if (!fields.title && keeper.title) patch.title = keeper.title
    if (secret && !hasMeetingFlag(keeper.text, 'confidential')) patch.confidential = 'true'
    if (group.some((page) => moves.has(page.rel)))
      await replaceText(join(root, keeper.rel), assignBody(keeper.text, body, patch))
  }
  if (moves.size === 0) return false
  for (const file of await listFiles(root)) {
    if (!file.rel.endsWith('.md') || file.rel.startsWith('.metis/')) continue
    const abs = join(root, file.rel)
    const text = await losslessText(abs)
    if (text == null) continue
    const next = rewriteMarkdownLinks(text, file.rel, moves, file.rel)
    if (next !== text) await replaceText(abs, next)
  }
  return true
}

async function addBacklinkHeadings(root: string, pages: Page[]): Promise<boolean> {
  let changed = false
  for (const page of pages) {
    if (!BACKLINK.has(page.inferred)) continue
    if (page.text.includes('## Meetings') && page.text.includes('## Decisions')) continue
    if ((await losslessText(join(root, page.rel))) == null) continue
    let body = pageBody(page.text)
    if (!page.text.includes('## Meetings')) body = setSection(body, 'Meetings', [])
    if (!body.includes('## Decisions')) body = setSection(body, 'Decisions', [])
    const fields = frontFields(page.text)
    const patch: Record<string, string> = {}
    if (!fields.type && page.inferred) patch.type = page.inferred
    if (!fields.title && page.title) patch.title = page.title
    await replaceText(join(root, page.rel), assignBody(page.text, body, patch))
    changed = true
  }
  return changed
}

async function freshTranscript(root: string, folder: string, stem: string, text: string): Promise<string> {
  const dir = join(root, folder, stem)
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? 'transcript.md' : `transcript-${n}.md`
    try {
      await writeNewVerified(join(dir, name), text)
      return `${stem}/${name}`
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw err
    }
  }
  throw new Error('transcript')
}

async function splitTranscripts(root: string, pages: Page[], afterStep?: (step: string) => void): Promise<void> {
  for (const page of pages) {
    const chunk = transcriptChunk(page.text)
    if (chunk.length <= TRANSCRIPT_LIMIT) continue
    if ((await losslessText(join(root, page.rel))) == null) continue
    afterStep?.('split-start')
    const link = await freshTranscript(root, page.folder, page.stem, `${chunk}\n`)
    afterStep?.('transcript-written')
    const at = page.text.indexOf(MARK)
    const after = page.text.slice(at + MARK.length).replace(/^\r?\n/, '')
    const next = after.indexOf('\n## ')
    const rest = next < 0 ? '' : after.slice(next)
    const pageText = `${page.text.slice(0, at)}${MARK}\n\n[Transcript](${link})\n${rest}`
    const nextPage = pageText.endsWith('\n') ? pageText : `${pageText}\n`
    await replaceText(join(root, page.rel), nextPage)
    afterStep?.('page-rewritten')
  }
}

/**
 * The repairs, then the indexes. The pages are read once and again only after a step changed one, because every write
 * runs this and each read of all pages costs on a slow disk. False when nothing may be moved or rewritten here.
 */
export async function repairBrain(root: string, afterStep?: (step: string) => void): Promise<boolean> {
  return allowRoots([root], async () => {
    if ((await vaultHasLink(root)) || (await cloudSyncActive(root))) return false
    let { pages } = await loadPages(root)
    for (const step of [addMissingFrontMatter, mergeExactDuplicates, addBacklinkHeadings]) {
      if (await step(root, pages)) pages = (await loadPages(root)).pages
    }
    await splitTranscripts(root, pages, afterStep)
    await rebuildIndexes(root)
    return true
  })
}

export async function checkBrainHealth(
  root: string,
  opts: { fix: boolean; afterStep?: (step: string) => void }
): Promise<{ items: HealthItem[] }> {
  return allowRoots([root], () => checkBrainHealthInside(root, opts))
}

async function checkBrainHealthInside(
  root: string,
  opts: { fix: boolean; afterStep?: (step: string) => void }
): Promise<{ items: HealthItem[] }> {
  if (opts.fix) await repairBrain(root, opts.afterStep)
  try {
    return { items: await collectIssues(root) }
  } catch (err) {
    if (isVaultEscape(err)) return { items: [] }
    throw err
  }
}
