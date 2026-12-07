/**
 * One brain note per sealed memory item. Only `memory-<32 hex>.md` names are written or removed.
 * An unreadable note is left in place. Other files in the folder, including ask copies, are not touched.
 */
export interface MemoryNoteItem {
  id: string
  kind: string
  text: string
}

export interface MemoryNoteIo {
  list(): Promise<readonly string[]>
  /** Null when the note is there but cannot be read. */
  read(name: string): Promise<string | null>
  write(name: string, body: string): Promise<void>
  remove(name: string): Promise<void>
}

const MEMORY_FILE = /^memory-[0-9a-f]{32}\.md$/
const MEMORY_ID = /^[0-9a-f]{32}$/

export function memoryNoteName(id: string): string | null {
  return MEMORY_ID.test(id) ? `memory-${id}.md` : null
}

export function memoryNoteDocument(item: MemoryNoteItem): string | null {
  if (!MEMORY_ID.test(item.id)) return null
  if (item.kind !== 'preference' && item.kind !== 'project-context') return null
  if (typeof item.text !== 'string' || !item.text.trim()) return null
  const title = item.kind === 'preference' ? 'Preference' : 'Project context'
  const body = item.text.replace(/\r\n/g, '\n')
  return [
    '---',
    'type: note',
    'source: Metis',
    `memory_kind: ${item.kind}`,
    `memory_id: ${item.id}`,
    '---',
    '',
    `# ${title}`,
    '',
    body,
    ''
  ].join('\n')
}

export function memoryNoteMatches(text: string, item: MemoryNoteItem): boolean {
  const doc = memoryNoteDocument(item)
  return doc !== null && text.replace(/\r\n/g, '\n') === doc
}

export async function syncMemoryNotes(io: MemoryNoteIo, items: readonly MemoryNoteItem[]): Promise<void> {
  const wanted = new Map<string, MemoryNoteItem>()
  for (const item of items) {
    if (memoryNoteDocument(item)) wanted.set(item.id, item)
  }
  const names = await io.list()
  for (const [id, item] of wanted) {
    const name = memoryNoteName(id)
    if (!name) continue
    const present = names.includes(name)
    const existing = present ? await io.read(name) : null
    if (present && existing === null) continue
    if (existing && memoryNoteMatches(existing, item)) continue
    const doc = memoryNoteDocument(item)
    if (doc) await io.write(name, doc)
  }
  for (const name of names) {
    if (!MEMORY_FILE.test(name)) continue
    const id = name.slice('memory-'.length, -'.md'.length)
    if (wanted.has(id)) continue
    await io.remove(name)
  }
}
