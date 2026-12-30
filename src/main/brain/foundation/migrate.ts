import { statfs } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  allowRoots,
  copyBounded,
  copyTreeUnfollowed,
  isVaultEscape,
  mkdirBounded,
  pathKind,
  readBounded,
  removeBounded,
  vaultHasLink
} from './contain'
import { checkBrainHealth } from './health'
import { appendLog } from './indexes'
import {
  claimRootLock,
  cloudSyncActive,
  exists,
  listFiles,
  losslessText,
  moveFile,
  readText,
  releaseRootLock,
  replaceText,
  sameBytes,
  withRootLock,
  writeText
} from './io'
import { FOUNDATION_FOLDERS, isLiveStoreFile, legacyConceptKind, type LegacyKind } from './legacy-map'
import { decisionFileName, slugifyConcept } from './slug'
import { linkBetween, looksConfidential, refusalError, renderPage, rewriteMarkdownLinks } from './text'

export interface PlannedMove {
  from: string
  to: string
}

export interface MigrationPlan {
  moves: PlannedMove[]
  projections: PlannedMove[]
  kept: { path: string; reason: string }[]
}

interface StoredMove extends PlannedMove {
  convert: boolean
  done: boolean
  /** Its page was taken for a moment (a rewrite or a merge) and is still to be written (follow.ts). */
  owed?: boolean
}

interface MapFile {
  completed: boolean
  restored?: boolean
  backup: string
  backupFiles: number
  backupBytes: number
  moves: StoredMove[]
  projections: StoredMove[]
  /** Set once every readable page has followed its record (follow.ts). */
  follows?: number
}

export interface MigrateOptions {
  /** False while publishing is off: no readable record page is written. */
  pages?: boolean
  now?: () => Date
  batchSize?: number
  synced?: boolean
  afterBatch?: (done: number) => Promise<void>
  freeBytes?: () => Promise<number>
  onProgress?: (line: string) => void
  /** How long to wait for a cloud sync partial to disappear before giving up. */
  syncWaitMs?: number
}

interface FactLine {
  text: string
  date: string
  who: string
}

export const MAP_REL = '.metis/migration-map.json'
const PROJECTION_BYTES = 65536

function stampOf(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
}

function backupDir(root: string, name: string): string {
  return join(dirname(root), name)
}

/** A backup is only the sibling this migration created. Anything else can point outside the vault. */
function safeBackupName(root: string, name: string): boolean {
  const prefix = `${basename(root)}.backup-`
  if (!name.startsWith(prefix) || name.length === prefix.length) return false
  return !name.includes('/') && !name.includes('\\') && !name.includes('\0')
}

async function measure(dir: string): Promise<{ count: number; bytes: number }> {
  const files = await listFiles(dir)
  return { count: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) }
}

async function freeOn(root: string, opts: MigrateOptions): Promise<number> {
  if (opts.freeBytes) return opts.freeBytes()
  try {
    const info = await statfs(root)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return -1
  }
}

function skipMeta(rel: string): boolean {
  if (rel.startsWith('.metis/') || rel === 'index.md' || rel === 'log.md') return true
  const base = rel.split('/').pop() ?? rel
  return base === 'index.md' || base === 'transcript.md'
}

function projectionDest(rel: string, used: Set<string>, onDisk: Set<string>): string | null {
  const kind = legacyConceptKind(rel)
  if (!kind.folder || kind.type === 'meeting' || kind.type === 'engine' || kind.type === 'unknown') return null
  const stem = slugifyConcept((rel.split('/').pop() ?? '').replace(/\.json$/i, ''))
  if (!stem) return null
  let dest = `${kind.folder}/${stem}.md`
  if (used.has(dest) && !onDisk.has(dest)) {
    let n = 2
    while (used.has(`${kind.folder}/${stem}-${n}.md`)) n += 1
    dest = `${kind.folder}/${stem}-${n}.md`
  }
  used.add(dest)
  return dest
}

export async function planMigration(root: string, opts: { pages?: boolean } = {}): Promise<MigrationPlan> {
  return allowRoots([root], () => planMigrationInside(root, opts.pages !== false))
}

/** The small file a merge leaves under the old id. It is not a record, so it gets no page. */
export function mergedAway(raw: string): boolean {
  try {
    return !!(JSON.parse(raw) as { merged_into?: unknown }).merged_into
  } catch {
    return false
  }
}

async function planMigrationInside(root: string, pages: boolean): Promise<MigrationPlan> {
  const moves: PlannedMove[] = []
  const projections: PlannedMove[] = []
  const kept: { path: string; reason: string }[] = []
  const files = await listFiles(root)
  const onDisk = new Set(files.map((file) => file.rel))
  const used = new Set(onDisk)
  for (const file of files) {
    if (skipMeta(file.rel)) continue
    if (isLiveStoreFile(file.rel)) {
      const kind = legacyConceptKind(file.rel)
      kept.push({ path: file.rel, reason: kind.type === 'engine' ? 'engine' : 'live-store' })
      const dest = kind.type === 'engine' || kind.type === 'meeting' ? null : projectionDest(file.rel, used, onDisk)
      if (dest && pages && !mergedAway((await readText(join(root, file.rel))) ?? ''))
        projections.push({ from: file.rel, to: dest })
      used.add(file.rel)
      continue
    }
    const kind = legacyConceptKind(file.rel)
    if (kind.type === 'engine') {
      kept.push({ path: file.rel, reason: 'engine' })
      used.add(file.rel)
      continue
    }
    const dest = destination(file.rel, kind.type, kind.folder, used)
    if (!dest) {
      kept.push({ path: file.rel, reason: 'unclassified' })
      used.add(file.rel)
      continue
    }
    if (dest === file.rel) {
      used.add(file.rel)
      continue
    }
    used.add(dest)
    moves.push({ from: file.rel, to: dest })
  }
  moves.sort((a, b) => a.from.localeCompare(b.from))
  projections.sort((a, b) => a.from.localeCompare(b.from))
  return { moves, projections, kept }
}

function destination(rel: string, type: LegacyKind, folder: string | undefined, used: Set<string>): string | null {
  const base = rel.split('/').pop() ?? rel
  if (base.includes('..') || base === '.' || base === '..') return null
  if (folder && type !== 'unknown') {
    const name = base.endsWith('.json') ? base.replace(/\.json$/, '.md') : base
    const home = `${folder}/${name}`
    if (home === rel) return rel
    return uniqueDest(folder, name, used)
  }
  if (!rel.endsWith('.md')) return null
  const top = rel.includes('/') ? rel.split('/')[0] : ''
  if ((FOUNDATION_FOLDERS as readonly string[]).includes(top ?? '')) return rel
  return uniqueDest('topics', base, used)
}

function uniqueDest(folder: string, name: string, used: Set<string>): string {
  let dest = `${folder}/${name}`
  let n = 2
  while (used.has(dest)) {
    const stem = name.replace(/\.md$/, '')
    dest = `${folder}/${stem}-${n}.md`
    n += 1
  }
  return dest
}

export async function readMap(root: string): Promise<MapFile | null> {
  const raw = await readText(join(root, MAP_REL))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as MapFile
    if (!parsed || !Array.isArray(parsed.moves) || typeof parsed.backup !== 'string') return null
    if (parsed.projections !== undefined && !Array.isArray(parsed.projections)) return null
    return { ...parsed, projections: parsed.projections ?? [] }
  } catch {
    return null
  }
}

export async function saveMap(root: string, map: MapFile): Promise<void> {
  await replaceText(join(root, MAP_REL), `${JSON.stringify(map)}\n`)
}

function jsonPage(rel: string, raw: string, type: string): string {
  let title = (rel.split('/').pop() ?? 'note').replace(/\.json$/, '')
  try {
    const data = JSON.parse(raw) as { name?: unknown; title?: unknown }
    const named = String(data.name || data.title || '').trim()
    if (named) title = named.slice(0, 240)
  } catch {
    title = title.slice(0, 240)
  }
  return renderPage({ type, title }, `# ${title}\n`)
}

async function applyMove(root: string, move: StoredMove): Promise<void> {
  const from = join(root, move.from)
  if (move.convert) {
    const bytes = await readBounded(from)
    const kind = legacyConceptKind(move.from)
    await writeText(join(root, move.to), jsonPage(move.from, bytes.toString('utf8'), kind.type))
    await moveFile(from, join(root, '.metis/originals', move.from))
    return
  }
  await moveFile(from, join(root, move.to))
}

function projectFacts(raw: string, fallback: string): { title: string; date: string; lines: FactLine[] } {
  let title = fallback.slice(0, 240)
  let date = ''
  const lines: FactLine[] = []
  let confidential = false
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    const named = String(data.name || data.title || '').trim()
    if (named) title = named.slice(0, 240)
    const stamp = String(data.date || '').trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) date = stamp
    confidential = looksConfidential(title)
    const items = Array.isArray(data.commitments) ? data.commitments : []
    for (const item of items.slice(0, 8)) {
      if (!item || typeof item !== 'object' || confidential) continue
      const rec = item as Record<string, unknown>
      const text = String(rec.text || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 160)
      if (!text || refusalError(text) || looksConfidential(text)) continue
      const when = String(rec.date || date || '').trim()
      const who = String(rec.by || '')
        .trim()
        .slice(0, 80)
      const safeWho = who && !who.includes('@') && !refusalError(who) && !looksConfidential(who) ? who : ''
      lines.push({ text, date: /^\d{4}-\d{2}-\d{2}$/.test(when) ? when : '', who: safeWho })
    }
  } catch {
    title = fallback.slice(0, 240)
  }
  return { title, date, lines: confidential ? [] : lines }
}

export async function applyProjection(root: string, move: PlannedMove): Promise<boolean> {
  if (await exists(join(root, move.to))) return false
  const raw = await readText(join(root, move.from))
  if (raw == null || mergedAway(raw)) return false
  const kind = legacyConceptKind(move.from)
  if (!kind.folder || kind.type === 'unknown' || kind.type === 'engine' || kind.type === 'meeting') return false
  const fallback = (move.from.split('/').pop() ?? 'note').replace(/\.json$/i, '')
  const facts = projectFacts(raw, fallback)
  const section: string[] = []
  for (const line of facts.lines) {
    if (!line.date) {
      section.push(`- ${line.text}`)
      continue
    }
    const dRel = `decisions/${decisionFileName(line.date, line.text)}`
    if (!(await exists(join(root, dRel)))) {
      const who = line.who ? `Who: ${line.who}` : ''
      const decision = [`# ${line.text}`, '', who].filter((part) => part !== '').join('\n')
      const fields = { type: 'decision', title: line.text, timestamp: line.date }
      await writeText(join(root, dRel), renderPage(fields, `${decision}\n`))
    }
    section.push(`- [${line.text}](${linkBetween(move.to, dRel)})`)
  }
  const parts = [`# ${facts.title}`, '', '## Decisions', ...section, '', '## Meetings', '']
  const fields: Record<string, string> = { type: kind.type, title: facts.title }
  if (facts.date) fields.timestamp = facts.date
  if (looksConfidential(facts.title)) fields.confidential = 'true'
  await writeText(join(root, move.to), renderPage(fields, `${parts.join('\n')}\n`))
  return true
}

async function rewriteLinks(root: string, moves: StoredMove[]): Promise<void> {
  const map = new Map(moves.map((move) => [move.from, move.to]))
  const inverse = new Map(moves.map((move) => [move.to, move.from]))
  for (const file of await listFiles(root)) {
    if (!file.rel.endsWith('.md') || file.rel.startsWith('.metis/')) continue
    await rewriteOne(join(root, file.rel), inverse.get(file.rel) ?? file.rel, map, file.rel)
  }
}

async function rewriteOne(abs: string, fromRel: string, moves: Map<string, string>, toRel: string): Promise<void> {
  const text = await losslessText(abs)
  if (text == null) return
  const next = rewriteMarkdownLinks(text, fromRel, moves, toRel)
  if (next !== text) await replaceText(abs, next)
}

async function retarget(root: string, wanted: string): Promise<string | null> {
  const used = new Set((await listFiles(root)).map((file) => file.rel))
  if (await exists(join(root, wanted))) used.add(wanted)
  const slash = wanted.lastIndexOf('/')
  if (slash < 0) return null
  const next = uniqueDest(wanted.slice(0, slash), wanted.slice(slash + 1), used)
  if (next === wanted || (await exists(join(root, next)))) return null
  return next
}

function conflictName(rel: string): boolean {
  return (rel.split('/').pop() ?? '').toLowerCase().includes('conflict')
}

async function batchStillThere(root: string, backup: string, batch: StoredMove[]): Promise<boolean> {
  for (const move of batch) {
    if (!(await exists(join(root, move.to)))) return false
    if (await exists(join(root, move.from))) return false
    if (backup && !(await exists(join(backupDir(root, backup), move.from)))) return false
  }
  return true
}

async function projectionsPending(root: string, plan: MigrationPlan): Promise<boolean> {
  for (const item of plan.projections) {
    if (!(await exists(join(root, item.to)))) return true
  }
  return false
}

async function beginMap(
  root: string,
  plan: MigrationPlan,
  opts: MigrateOptions,
  earlier: StoredMove[]
): Promise<{ ok: true; map: MapFile } | { ok: false; error: string }> {
  if (await vaultHasLink(root)) return { ok: false, error: 'link' }
  const source = await measure(root)
  const free = await freeOn(root, opts)
  const need = plan.moves.length > 0 ? source.bytes : PROJECTION_BYTES
  if (free < need) return { ok: false, error: 'disk-space' }
  let backup = ''
  let backupFiles = 0
  let backupBytes = 0
  if (plan.moves.length > 0) {
    const when = opts.now ? opts.now() : new Date()
    backup = `${basename(root)}.backup-${stampOf(when)}`
    const dest = backupDir(root, backup)
    await copyTreeUnfollowed(root, dest)
    const copied = await allowRoots([dest], () => measure(dest))
    if (copied.count !== source.count || copied.bytes !== source.bytes) return { ok: false, error: 'backup' }
    backupFiles = copied.count
    backupBytes = copied.bytes
  }
  const map: MapFile = {
    completed: false,
    backup,
    backupFiles,
    backupBytes,
    moves: plan.moves.map((move) => ({ ...move, convert: false, done: false })),
    projections: [
      ...plan.projections.map((move) => ({ ...move, convert: false, done: false })),
      // A page written before stays on the list, so it can still follow its record.
      ...earlier.filter((old) => !plan.projections.some((move) => move.from === old.from))
    ]
  }
  await saveMap(root, map)
  return { ok: true, map }
}

async function applyMap(
  root: string,
  map: MapFile,
  opts: MigrateOptions
): Promise<{ ok: boolean; error?: string; backup?: string; changed?: number }> {
  const size = Math.max(1, opts.batchSize ?? (opts.synced ? 8 : 100))
  const pending = map.moves.filter((move) => !move.done)
  let changed = 0
  opts.onProgress?.('Reorganizing the brain.')
  for (let i = 0; i < pending.length; i += size) {
    const batch = pending.slice(i, i + size)
    const before = new Set((await listFiles(root)).map((file) => file.rel))
    const applied: StoredMove[] = []
    for (const move of batch) {
      const fromAbs = join(root, move.from)
      const toAbs = join(root, move.to)
      const fromOk = await exists(fromAbs)
      const toOk = await exists(toAbs)
      if (!fromOk && toOk) {
        move.done = true
        continue
      }
      if (!fromOk && !toOk) {
        await saveMap(root, map)
        return { ok: false, error: 'conflict', backup: map.backup }
      }
      if (fromOk && toOk) {
        if (await sameBytes(fromAbs, toAbs)) {
          await removeBounded(fromAbs)
          move.done = true
          continue
        }
        const next = await retarget(root, move.to)
        if (!next) {
          await saveMap(root, map)
          return { ok: false, error: 'conflict', backup: map.backup }
        }
        move.to = next
        await saveMap(root, map)
      }
      try {
        await applyMove(root, move)
      } catch (err) {
        if (isVaultEscape(err)) throw err
        await saveMap(root, map)
        return { ok: false, error: 'conflict', backup: map.backup }
      }
      move.done = true
      changed += 1
      applied.push(move)
    }
    await saveMap(root, map)
    if (!(await batchStillThere(root, map.backup, applied))) {
      return { ok: false, error: 'conflict', backup: map.backup }
    }
    try {
      await opts.afterBatch?.(changed)
    } catch (err) {
      if (isVaultEscape(err)) throw err
      return { ok: false, error: 'interrupted', backup: map.backup }
    }
    const created = new Set(applied.map((move) => move.to))
    const unexpected = (await listFiles(root)).some(
      (file) => !before.has(file.rel) && !created.has(file.rel) && conflictName(file.rel)
    )
    if (unexpected) return { ok: false, error: 'conflict', backup: map.backup }
    opts.onProgress?.(`Moved ${changed} files.`)
  }
  let projected = 0
  for (const item of opts.pages === false ? [] : map.projections) {
    if (item.done && (await exists(join(root, item.to)))) continue
    if (await applyProjection(root, item)) {
      projected += 1
      changed += 1
    }
    item.done = true
  }
  await saveMap(root, map)
  if (await vaultHasLink(root)) return { ok: false, error: 'link', backup: map.backup }
  await rewriteLinks(root, [...map.moves, ...map.projections])
  const when = (opts.now ? opts.now() : new Date()).toISOString()
  await appendLog(root, `${when} migrate ${map.moves.length} project ${projected}`)
  map.completed = true
  if (map.restored === true) map.restored = false
  await saveMap(root, map)
  await checkBrainHealth(root, { fix: true }).catch(() => undefined)
  return { ok: true, backup: map.backup, changed }
}

async function waitOutCloudSync(root: string, opts: MigrateOptions): Promise<boolean> {
  const budget = opts.syncWaitMs ?? 2000
  const started = Date.now()
  while (await cloudSyncActive(root)) {
    opts.onProgress?.('Waiting for cloud sync.')
    if (Date.now() - started >= budget) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

export async function migrateBrain(
  root: string,
  opts: MigrateOptions = {}
): Promise<{ ok: boolean; error?: string; backup?: string; changed?: number }> {
  return withRootLock(root, async () => {
    let claimed = false
    try {
      if (await vaultHasLink(root)) return { ok: false, error: 'link' }
      claimed = await claimRootLock(root)
      if (!claimed) return { ok: false, error: 'busy' }
      if (!(await waitOutCloudSync(root, opts))) return { ok: false, error: 'sync' }
      return await migrateUnlocked(root, opts)
    } catch (err) {
      if (!isVaultEscape(err)) throw err
      let backup: string | undefined
      try {
        backup = (await readMap(root))?.backup
      } catch (readErr) {
        if (!isVaultEscape(readErr)) throw readErr
      }
      if (backup) return { ok: false, error: 'link', backup }
      return { ok: false, error: 'link' }
    } finally {
      if (claimed) await releaseRootLock(root)
    }
  })
}

async function migrateUnlocked(
  root: string,
  opts: MigrateOptions
): Promise<{ ok: boolean; error?: string; backup?: string; changed?: number }> {
  const existing = await readMap(root)
  const plan = await planMigration(root, opts)
  if (existing?.completed && plan.moves.length === 0 && !(await projectionsPending(root, plan))) {
    return { ok: true, changed: 0 }
  }
  if (existing && !existing.completed) return runMap(root, existing, opts)
  if (plan.moves.length === 0 && !(await projectionsPending(root, plan))) return { ok: true, changed: 0 }
  const begun = await beginMap(root, plan, opts, existing?.projections ?? [])
  if (!begun.ok) return begun
  return runMap(root, begun.map, opts)
}

async function runMap(
  root: string,
  map: MapFile,
  opts: MigrateOptions
): Promise<{ ok: boolean; error?: string; backup?: string; changed?: number }> {
  const extra: string[] = []
  if (map.backup) {
    if (!safeBackupName(root, map.backup)) return { ok: false, error: 'backup', backup: map.backup }
    const dir = backupDir(root, map.backup)
    const kind = await pathKind(dir)
    if (kind === 'link') return { ok: false, error: 'link', backup: map.backup }
    if (kind !== 'dir') return { ok: false, error: 'backup', backup: map.backup }
    if (await vaultHasLink(dir)) return { ok: false, error: 'link', backup: map.backup }
    extra.push(dir)
  }
  if (await vaultHasLink(root)) return { ok: false, error: 'link', backup: map.backup }
  return allowRoots(extra, () => applyMap(root, map, opts))
}

function siblingRel(rel: string, used: Set<string>): string {
  const slash = rel.lastIndexOf('/')
  const folder = slash >= 0 ? rel.slice(0, slash) : ''
  const name = slash >= 0 ? rel.slice(slash + 1) : rel
  const stem = name.replace(/\.md$/i, '')
  const ext = name.slice(stem.length)
  let n = 2
  let dest = rel
  while (used.has(dest)) {
    const next = `${stem}-${n}${ext}`
    dest = folder ? `${folder}/${next}` : next
    n += 1
  }
  used.add(dest)
  return dest
}

async function matchingCopy(root: string, rel: string, src: string): Promise<boolean> {
  const slash = rel.lastIndexOf('/')
  const folder = slash >= 0 ? rel.slice(0, slash) : ''
  const name = slash >= 0 ? rel.slice(slash + 1) : rel
  const stem = name.replace(/\.md$/i, '')
  const ext = name.slice(stem.length)
  for (let n = 2; n < 40; n++) {
    const next = `${stem}-${n}${ext}`
    const candidate = join(root, folder ? `${folder}/${next}` : next)
    if ((await exists(candidate)) && (await sameBytes(src, candidate))) return true
  }
  return false
}

async function parkAside(root: string, rel: string): Promise<void> {
  const abs = join(root, rel)
  if (!(await exists(abs))) return
  const slash = rel.lastIndexOf('/')
  const folder = slash >= 0 ? rel.slice(0, slash) : ''
  const name = slash >= 0 ? rel.slice(slash + 1) : rel
  const stem = name.replace(/\.md$/i, '')
  const ext = name.slice(stem.length)
  let destRel = `.metis/restored/${rel}`
  let n = 1
  while (await exists(join(root, destRel))) {
    n += 1
    const next = `${stem}-${n}${ext}`
    destRel = `.metis/restored/${folder ? `${folder}/${next}` : next}`
  }
  await moveFile(abs, join(root, destRel))
}

export async function restoreBrain(root: string): Promise<{ ok: boolean; kept: string[]; error?: string }> {
  return withRootLock(root, async () => {
    let claimed = false
    try {
      if (await vaultHasLink(root)) return { ok: false, kept: [], error: 'link' }
      claimed = await claimRootLock(root)
      if (!claimed) return { ok: false, kept: [] }
      return await restoreUnlocked(root)
    } catch (err) {
      if (isVaultEscape(err)) return { ok: false, kept: [], error: 'link' }
      throw err
    } finally {
      if (claimed) await releaseRootLock(root)
    }
  })
}

async function restoreUnlocked(root: string): Promise<{ ok: boolean; kept: string[]; error?: string }> {
  const map = await readMap(root)
  // No map at all: nothing was reorganized. A map that cannot be read is a failure.
  if (!map) return { ok: !(await exists(join(root, MAP_REL))), kept: [] }
  if (map.backup && !safeBackupName(root, map.backup)) return { ok: false, kept: [], error: 'backup' }
  const backup = map.backup ? backupDir(root, map.backup) : ''
  const kind = backup ? await pathKind(backup) : 'missing'
  if (kind === 'link' || (kind === 'dir' && (await vaultHasLink(backup)))) {
    return { ok: false, kept: [], error: 'link' }
  }
  const work = () => restoreFromMap(root, map, kind === 'dir')
  return kind === 'dir' ? allowRoots([backup], work) : work()
}

async function restoreFromMap(
  root: string,
  map: MapFile,
  fromBackup: boolean
): Promise<{ ok: boolean; kept: string[]; error?: string }> {
  const kept: string[] = []
  const backup = map.backup ? backupDir(root, map.backup) : ''
  const restored = new Set<string>()
  if (fromBackup) {
    for (const move of map.moves) {
      const src = join(backup, move.from)
      if (!(await exists(src))) continue
      const dest = join(root, move.from)
      if (await exists(dest)) {
        if (!(await sameBytes(src, dest))) {
          if (!(await matchingCopy(root, move.from, src))) {
            const taken = new Set((await listFiles(root)).map((file) => file.rel))
            taken.add(move.from)
            const alt = siblingRel(move.from, taken)
            await mkdirBounded(dirname(join(root, alt)))
            await copyBounded(src, join(root, alt))
          }
          kept.push(move.from)
        }
      } else {
        await mkdirBounded(dirname(dest))
        await copyBounded(src, dest)
      }
      restored.add(move.from)
      if (move.to !== move.from) await parkAside(root, move.to)
    }
  }
  for (const move of map.moves) {
    if (restored.has(move.from)) continue
    const parked = join(root, '.metis/originals', move.from)
    const source = join(root, move.from)
    if (await exists(parked)) {
      if (!(await exists(source))) await moveFile(parked, source)
      continue
    }
    if (!move.convert && (await exists(join(root, move.to))) && !(await exists(source))) {
      await moveFile(join(root, move.to), source)
    }
  }
  const movedFrom = new Set(map.moves.map((move) => move.from))
  const inverse = new Map<string, string>()
  for (const move of [...map.moves, ...map.projections]) {
    if (move.to !== move.from) inverse.set(move.to, move.from)
  }
  for (const file of await listFiles(root)) {
    if (!file.rel.endsWith('.md') || file.rel.startsWith('.metis/')) continue
    if (movedFrom.has(file.rel)) continue
    await rewriteOne(join(root, file.rel), file.rel, inverse, file.rel)
  }
  map.restored = true
  await saveMap(root, map)
  return { ok: true, kept }
}
