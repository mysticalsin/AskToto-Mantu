import { dirname, join } from 'node:path'
import { allowRoots, appendBounded, copyBounded, mkdirBounded, vaultHasLink } from './contain'
import { exists, listFiles, readText, replaceText } from './io'
import { FOUNDATION_FOLDERS, FOLDER_TYPE } from './legacy-map'
import { headingTitle, oneLine, parsePage } from './text'

const GENERATED_INDEX = '<!-- metis-generated-index -->'

const FOLDER_TITLE: Record<string, string> = {
  people: 'People',
  organizations: 'Organizations',
  projects: 'Projects',
  decisions: 'Decisions',
  meetings: 'Meetings',
  topics: 'Topics',
  sources: 'Sources'
}

interface Entry {
  title: string
  date: string
  line: string
}

function dateOf(folder: string, name: string, timestamp: string): string {
  if (timestamp) return timestamp
  if (folder === 'meetings' && /^\d{4}-\d{2}-\d{2}/.test(name)) return name.slice(0, 10)
  if (folder === 'decisions' && /^\d{4}-\d{2}/.test(name)) return name.slice(0, 7)
  return ''
}

async function folderEntries(root: string, folder: string): Promise<Entry[]> {
  const files = await listFiles(join(root, folder))
  const entries: Entry[] = []
  for (const file of files) {
    if (file.rel.includes('/')) continue
    if (!file.rel.endsWith('.md') || file.rel === 'index.md') continue
    const text = (await readText(join(root, folder, file.rel))) ?? ''
    const parsed = parsePage(text)
    const title = parsed?.fields.title || headingTitle(parsed?.body ?? text) || file.rel.replace(/\.md$/, '')
    const desc = oneLine(parsed?.fields.description || paragraph(parsed?.body ?? ''))
    const date = dateOf(folder, file.rel, parsed?.fields.timestamp ?? '')
    const line = desc ? `- [${title}](${file.rel}): ${desc}` : `- [${title}](${file.rel})`
    entries.push({ title, date, line })
  }
  const newest = folder === 'meetings' || folder === 'decisions'
  entries.sort((a, b) => {
    if (newest && a.date !== b.date) return b.date.localeCompare(a.date)
    return a.title.localeCompare(b.title)
  })
  return entries
}

function paragraph(body: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    return trimmed
  }
  return ''
}

async function parkIndex(root: string, rel: string): Promise<void> {
  const abs = join(root, rel)
  const current = await readText(abs)
  if (current == null || current.includes(GENERATED_INDEX)) return
  let destRel = `.metis/index-backup/${rel}`
  let n = 2
  while (await exists(join(root, destRel))) {
    destRel = `.metis/index-backup/${rel.replace(/\.md$/, '')}-${n}.md`
    n += 1
  }
  const dest = join(root, destRel)
  await mkdirBounded(dirname(dest))
  await copyBounded(abs, dest)
}

async function writeIndex(root: string, rel: string, body: string): Promise<void> {
  await parkIndex(root, rel)
  const text = body.startsWith(GENERATED_INDEX) ? body : `${GENERATED_INDEX}\n${body}`
  await replaceText(join(root, rel), text)
}

export async function rebuildIndexes(root: string): Promise<void> {
  await allowRoots([root], () => rebuildIndexesInside(root))
}

async function rebuildIndexesInside(root: string): Promise<void> {
  if (await vaultHasLink(root)) return
  const counts: Record<string, number> = {}
  for (const folder of FOUNDATION_FOLDERS) {
    const entries = await folderEntries(root, folder)
    counts[folder] = entries.length
    const title = FOLDER_TITLE[folder] ?? folder
    const lines = [`# ${title}`, '', ...entries.map((entry) => entry.line), '']
    await writeIndex(root, `${folder}/index.md`, `${lines.join('\n')}`)
  }
  const log = await readText(join(root, 'log.md'))
  const recent = (log ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .slice(-10)
  const sections = FOUNDATION_FOLDERS.map((folder) => {
    const label = FOLDER_TITLE[folder] ?? folder
    return `- [${label}](${folder}/index.md): ${counts[folder] ?? 0}`
  })
  const body = [
    '# Brain',
    '',
    'Personal notes: one markdown file per concept.',
    '',
    '## Sections',
    ...sections,
    '',
    '## How to query',
    'Open a section index and follow the links. Ask reads these pages.',
    '',
    '## Recent log',
    ...recent,
    ''
  ].join('\n')
  await writeIndex(root, 'index.md', body)
}

export async function appendLog(root: string, line: string): Promise<void> {
  await allowRoots([root], async () => {
    await mkdirBounded(root)
    await appendBounded(join(root, 'log.md'), `${line}\n`)
  })
}

export function folderForType(type: string): string | null {
  for (const [folder, kind] of Object.entries(FOLDER_TYPE)) {
    if (kind === type) return folder
  }
  return null
}
