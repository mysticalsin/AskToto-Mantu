/**
 * Disk side of the plain-text Second-Brain folder. Every call is asynchronous and batched so a large brain never
 * holds the main thread, a page is rewritten only when its content changed, and a cloud-only file is never read or
 * written (that would force a download). The manifest beside the folder records what Métis wrote, so an untouched
 * page is recognised from its size and date alone.
 */
import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'

export const OKF_DIR_NAME = 'Second-Brain'
export const OKF_STATE_FILE = 'okf-organizer-state.json'
export const OKF_FOLDERS = [
  'people',
  'organizations',
  'projects',
  'decisions',
  'meetings',
  'topics',
  'sources'
] as const
const MANIFEST_FILE = 'okf-manifest.json'
/** Files handled between two turns of the event loop. */
const BATCH = 20

interface FileStat {
  size: number
  mtimeMs: number
  isFile(): boolean
  isSymbolicLink(): boolean
}

export interface MirrorFs {
  lstat(path: string): Promise<FileStat>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: string, options: { encoding: 'utf8'; mode?: number }): Promise<void>
  appendFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  mkdir(path: string, options: { recursive: true }): Promise<unknown>
  readdir(path: string): Promise<string[]>
  unlink(path: string): Promise<void>
}

const NODE_FS: MirrorFs = { lstat, readFile, writeFile, appendFile, mkdir, readdir, unlink }

/** The run was overtaken: a meeting started, publishing was turned off, or a meeting was retracted. */
export class OkfInterrupted extends Error {}

let generation = 0
const running = new Set<Promise<unknown>>()

export const okfGeneration = (): number => generation

export function trackOkfRun<T>(work: Promise<T>): Promise<T> {
  const settled: Promise<unknown> = work.catch(() => undefined).then(() => running.delete(settled))
  running.add(settled)
  return work
}

interface Stamp {
  hash: string
  size: number
  mtimeMs: number
}

function isManagedFrontmatter(text: string): boolean {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('---')) return false
  const rest = trimmed.slice(3)
  const end = rest.indexOf('\n---')
  if (end === -1) return false
  return rest
    .slice(0, end)
    .split(/\r?\n/)
    .some((line) => line.trim() === 'managed_by: metis-okf')
}

export async function openMirror(
  brainDir: string,
  opts: { fs?: MirrorFs; shouldStop?: () => boolean; generatedAt?: string } = {}
) {
  const io = opts.fs ?? NODE_FS
  const root = join(brainDir, OKF_DIR_NAME)
  const manifestPath = join(brainDir, MANIFEST_FILE)
  let manifest: Record<string, Stamp> = {}
  try {
    manifest = JSON.parse(await io.readFile(manifestPath, 'utf8')) as Record<string, Stamp>
  } catch {
    /* first run, or a damaged manifest: every page is then checked like a stranger's */
  }
  let dirty = false
  const safeDirs = new Map<string, boolean>()

  const pause = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (opts.shouldStop?.()) throw new OkfInterrupted('organizer run interrupted')
  }
  async function eachInBatches<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    for (let i = 0; i < items.length; i++) {
      if (i % BATCH === 0) await pause()
      await work(items[i])
    }
  }
  const statOrNull = (rel: string): Promise<FileStat | null> => io.lstat(join(root, rel)).catch(() => null)
  const unchanged = (stamp: Stamp | undefined, st: FileStat): boolean =>
    !!stamp && stamp.size === st.size && stamp.mtimeMs === st.mtimeMs
  const onDevice = async (rels: string[]): Promise<Set<string>> => {
    if (rels.length === 0) return new Set()
    const classes = await classifyAll(storageAt(root), rels)
    return new Set(rels.filter((rel) => classes.get(rel)?.status === 'ok'))
  }
  /** Creates the folder when missing; false for a symlink, which is never written through. */
  async function safeDir(dir: string): Promise<boolean> {
    let ok = safeDirs.get(dir)
    if (ok === undefined) {
      const st = await io.lstat(dir).catch(() => null)
      ok = !st?.isSymbolicLink()
      if (!st) await io.mkdir(dir, { recursive: true })
      safeDirs.set(dir, ok)
    }
    return ok
  }

  async function write(pages: ReadonlyArray<{ rel: string; body: string }>): Promise<number> {
    const pending: Array<{ rel: string; body: string; hash: string; exists: boolean }> = []
    await eachInBatches(pages, async ({ rel, body }) => {
      if (!(await safeDir(dirname(join(root, rel))))) return
      const st = await statOrNull(rel)
      if (st?.isSymbolicLink()) return
      // The run's own timestamp is in every page; on its own it is not a change.
      const stable = opts.generatedAt ? body.split(opts.generatedAt).join('') : body
      const hash = createHash('sha256').update(stable).digest('hex')
      const stamp = manifest[rel]
      if (st && stamp?.hash === hash && unchanged(stamp, st)) return
      pending.push({ rel, body, hash, exists: !!st })
    })
    const local = await onDevice(pending.filter((p) => p.exists).map((p) => p.rel))
    let written = 0
    await eachInBatches(pending, async ({ rel, body, hash, exists }) => {
      if (exists && !local.has(rel)) return
      await io.writeFile(join(root, rel), body, { encoding: 'utf8' })
      const st = await io.lstat(join(root, rel))
      manifest[rel] = { hash, size: st.size, mtimeMs: st.mtimeMs }
      dirty = true
      written += 1
    })
    return written
  }

  /** Deletes the pages Métis generated among `rels`; a page a person wrote stays. */
  async function removeGenerated(rels: readonly string[]): Promise<{ deleted: number; unverifiable: number }> {
    const out = { deleted: 0, unverifiable: 0 }
    const remove = async (rel: string): Promise<void> => {
      try {
        await io.unlink(join(root, rel))
        delete manifest[rel]
        dirty = true
        out.deleted += 1
      } catch {
        out.unverifiable += 1
      }
    }
    const doubtful: string[] = []
    await eachInBatches(rels, async (rel) => {
      const st = await statOrNull(rel)
      if (!st || st.isSymbolicLink() || !st.isFile()) return
      if (unchanged(manifest[rel], st)) await remove(rel)
      else doubtful.push(rel)
    })
    const local = await onDevice(doubtful)
    await eachInBatches(doubtful, async (rel) => {
      if (!local.has(rel)) {
        out.unverifiable += 1
        return
      }
      const text = await io.readFile(join(root, rel), 'utf8').catch(() => null)
      if (text === null) out.unverifiable += 1
      else if (isManagedFrontmatter(text)) await remove(rel)
    })
    return out
  }

  /** The `.md` pages of one folder ('' is the root), as paths relative to the Second-Brain folder. */
  async function pagesIn(folder: string): Promise<string[]> {
    const dir = join(root, folder)
    if (folder && (await io.lstat(dir).catch(() => null))?.isSymbolicLink()) return []
    const names = await io.readdir(dir).catch(() => [] as string[])
    return names.filter((n) => n.endsWith('.md')).map((n) => (folder ? `${folder}/${n}` : n))
  }

  async function prune(folder: string, active: ReadonlySet<string>): Promise<number> {
    const stale = (await pagesIn(folder)).filter((rel) => basename(rel) !== 'index.md' && !active.has(basename(rel)))
    return (await removeGenerated(stale)).deleted
  }

  async function append(rel: string, header: string, line: string): Promise<void> {
    const st = await statOrNull(rel)
    if (st?.isSymbolicLink()) return
    if (st && !(await onDevice([rel])).has(rel)) return
    await io.appendFile(join(root, rel), st ? line : header + line, 'utf8')
  }

  async function save(): Promise<void> {
    if (!dirty) return
    if (Object.keys(manifest).length === 0) await io.unlink(manifestPath).catch(() => undefined)
    else await io.writeFile(manifestPath, JSON.stringify(manifest), { encoding: 'utf8', mode: 0o600 })
    dirty = false
  }

  return { root, write, removeGenerated, pagesIn, prune, append, save }
}

/**
 * Removes every generated page after a meeting was deleted, forgotten or marked confidential. The pages do not say
 * which meetings they came from, so the whole generated set goes; the next run rebuilds it without that meeting.
 * A run in progress is stopped first, so it cannot write the retracted meeting back.
 */
export async function purgeOkfMirror(brainDir: string): Promise<{ deleted: number; unverifiable: number }> {
  generation += 1
  await Promise.all(running)
  const st = await lstat(join(brainDir, OKF_DIR_NAME)).catch(() => null)
  if (!st || st.isSymbolicLink()) return { deleted: 0, unverifiable: 0 }
  const mirror = await openMirror(brainDir)
  const pages: string[] = []
  for (const folder of ['', ...OKF_FOLDERS]) pages.push(...(await mirror.pagesIn(folder)))
  // log.md holds counts only.
  const out = await mirror.removeGenerated(pages.filter((rel) => rel !== 'log.md'))
  // Always Métis output, with no frontmatter to check.
  for (const name of ['ontology.yaml', '.okf-input.tmp.json']) {
    try {
      await unlink(join(mirror.root, name))
      out.deleted += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') out.unverifiable += 1
    }
  }
  await mirror.save()
  // The day no longer counts as done, so the folder is rebuilt at the next opportunity.
  if (out.deleted > 0) await unlink(join(brainDir, OKF_STATE_FILE)).catch(() => undefined)
  return out
}
