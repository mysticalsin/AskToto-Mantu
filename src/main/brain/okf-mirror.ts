/**
 * Disk side of the plain-text Second-Brain folder. Every call is asynchronous and batched so a large brain never
 * holds the main thread, a page is rewritten only when its content changed, and a cloud-only file is never read
 * (that would force a download).
 *
 * A file is replaced or deleted only when it was read and carries our marker: ours are rewritten, pruned and
 * purged, typed additions included (each page says so), and removing the marker line makes a page the person's.
 * One exception, for removals only: a truly cloud-only page the manifest lists, still at the size we wrote.
 * The daily clean-up also leaves marked files under names we never generate (renamed and conflict copies).
 * Nothing is written through a link or junction.
 */
import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { storageAt } from '../infra/storage/meetings-storage'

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
export const OKF_MANIFEST_FILE = 'okf-manifest.json'
const notice = (marker: 'managed_by' | 'model'): string =>
  `Written by Métis. Changes here are replaced. To keep a page, delete its ${marker} line. Put your own notes in a page of your own.`
/** How long a removal waits for a running organizer before it goes on and reports itself unfinished. */
const HOLD_LIMIT_MS = 15_000
/** Files handled between two turns of the event loop. */
const BATCH = 20
/** The storage gateway gives one deadline to each cloud check, so a check stays this small. */
const CHECK_BATCH = 100
const CHECK_TRIES = 3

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
  rename(from: string, to: string): Promise<void>
  unlink(path: string): Promise<void>
}

const NODE_FS: MirrorFs = { lstat, readFile, writeFile, appendFile, mkdir, readdir, rename, unlink }

/** The run was overtaken: a meeting started, publishing was turned off, or a meeting was retracted. */
export class OkfInterrupted extends Error {}

let generation = 0
let holds = 0
const running = new Set<Promise<unknown>>()

export const okfGeneration = (): number => generation

/** True once a run that read the brain at `since` may no longer write what it read. */
export const okfRunIsStale = (since: number): boolean => holds > 0 || generation !== since

export function trackOkfRun<T>(work: Promise<T>): Promise<T> {
  const settled: Promise<unknown> = work.catch(() => undefined).then(() => running.delete(settled))
  running.add(settled)
  return work
}

/** Stops the organizer and keeps it stopped until the returned function is called: nothing may be written back
 *  while data is being removed, and nothing read before or during the removal may be written after it.
 *  `timedOut`: a run was still going after `limitMs`. */
export async function holdOkfRuns(limitMs = HOLD_LIMIT_MS): Promise<(() => void) & { timedOut: boolean }> {
  holds += 1
  generation += 1
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), limitMs)
  })
  const idle = (async () => {
    while (running.size > 0) await Promise.all(running)
    return false
  })()
  const timedOut = await Promise.race([idle, limit])
  clearTimeout(timer)
  const release = () => {
    holds -= 1
    generation += 1
  }
  return Object.assign(release, { timedOut })
}

export async function stopOkfRuns(): Promise<void> {
  ;(await holdOkfRuns())()
}

/** `work` with the organizer held off for as long as it runs. */
export function holdingOkfRuns<A extends unknown[], R>(work: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    const release = await holdOkfRuns()
    try {
      return await work(...args)
    } finally {
      release()
    }
  }
}

/** A removal of everything, with the organizer held off: not `ok` when a run would not stop. */
export async function eraseHoldingOkfRuns(erase: () => { ok: boolean }): Promise<{ ok: boolean }> {
  const release = await holdOkfRuns()
  try {
    const out = erase()
    return release.timedOut ? { ok: false } : out
  } finally {
    release()
  }
}

interface Stamp {
  /** Of the page without the run's timestamp: decides whether it needs writing. */
  hash: string
  size: number
  mtimeMs: number
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

function parseManifest(text: string): Record<string, Stamp> {
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  return Object.fromEntries(
    Object.entries(parsed as Record<string, Stamp>).filter(([, v]) => !!v && typeof v.hash === 'string')
  )
}

/** Whether a file carries the mark of a page Métis generated. */
function isMarked(rel: string, text: string): boolean {
  if (rel === 'ontology.yaml') return /^model: "mantu-intelligence-ontology"/m.test(text)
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

/** The page with the line that says who writes it, under the frontmatter. */
function withNotice(rel: string, body: string): string {
  if (!rel.endsWith('.md')) return `# ${notice('model')}\n${body}`
  const close = '\n---\n'
  const end = body.indexOf(close, 3)
  if (end === -1) return body
  const head = end + close.length
  return `${body.slice(0, head)}\n${notice('managed_by')}\n${body.slice(head)}`
}

/** A name the organizer, this one or an earlier version, can have given a file. */
function canBeGenerated(rel: string): boolean {
  if (rel === 'ontology.yaml' || rel === 'index.md') return true
  const [folder, name, ...rest] = rel.split('/')
  return rest.length === 0 && (OKF_FOLDERS as readonly string[]).includes(folder) && /^[a-z0-9-]+\.md$/.test(name ?? '')
}

/** 'unchecked': the cloud check gave no answer. */
type Presence = 'local' | 'dataless' | 'unchecked'

const missingAsNull = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  throw error
}

export async function openMirror(
  brainDir: string,
  opts: { fs?: MirrorFs; shouldStop?: () => boolean; generatedAt?: string } = {}
) {
  const io = opts.fs ?? NODE_FS
  const root = join(brainDir, OKF_DIR_NAME)
  const manifestPath = join(brainDir, OKF_MANIFEST_FILE)
  let manifest: Record<string, Stamp> = {}
  try {
    manifest = parseManifest(await io.readFile(manifestPath, 'utf8'))
  } catch {
    /* first run, or a damaged manifest: the pages' own marker still says whose they are */
  }
  let dirty = false
  const safeDirs = new Map<string, boolean>()
  const listings = new Map<string, string[]>()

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
  /** null when there is no such file; throws when it cannot be asked. */
  const statIfAny = (path: string): Promise<FileStat | null> => io.lstat(path).catch(missingAsNull)
  const unchanged = (stamp: Stamp | undefined, st: FileStat): boolean =>
    !!stamp && stamp.size === st.size && stamp.mtimeMs === st.mtimeMs
  /** Asks again for every file without an answer. A batch with no answer at all ends the check: the rest stay
   *  unchecked, so a broken or hung probe cannot hold a removal for every batch in turn. */
  const presenceOf = async (rels: readonly string[]): Promise<Map<string, Presence>> => {
    const out = new Map<string, Presence>()
    for (let start = 0; start < rels.length; start += CHECK_BATCH) {
      await pause()
      const batch = rels.slice(start, start + CHECK_BATCH)
      let open = batch
      for (let tries = 0; tries < CHECK_TRIES && open.length > 0; tries++) {
        const classes = await storageAt(root).classify(open)
        open = open.filter((rel) => {
          const status = classes.get(rel)?.status
          if (status !== 'ok' && status !== 'dataless') return true
          out.set(rel, status === 'ok' ? 'local' : 'dataless')
          return false
        })
      }
      if (open.length === batch.length) break
    }
    return out
  }
  const namesIn = async (folder: string): Promise<string[]> => {
    let names = listings.get(folder)
    if (!names) {
      names = (await io.readdir(join(root, folder)).catch(missingAsNull)) ?? []
      listings.set(folder, names)
    }
    return names
  }
  /** A file that differs from ours only by case is the same file on macOS and Windows: it is not ours. */
  const takenByAnotherCase = async (rel: string): Promise<boolean> => {
    const name = basename(rel)
    const names = await namesIn(dirname(rel))
    return !names.includes(name) && names.some((n) => n.toLowerCase() === name.toLowerCase())
  }
  /** Creates the folder when missing; false for a link or junction, which is never written through. */
  async function safeDir(dir: string): Promise<boolean> {
    let ok = safeDirs.get(dir)
    if (ok === undefined) {
      const st = await statIfAny(dir)
      ok = !st?.isSymbolicLink()
      if (!st) await io.mkdir(dir, { recursive: true })
      safeDirs.set(dir, ok)
    }
    return ok
  }
  const safeFor = async (rel: string): Promise<boolean> =>
    (await safeDir(root)) && (await safeDir(dirname(join(root, rel))))

  /** What the file itself says. 'unread': it is not on this device, was not checked, or cannot be opened. */
  async function readOwner(rel: string, presence: Presence): Promise<'ours' | 'theirs' | 'unread'> {
    if (presence !== 'local') return 'unread'
    const text = await io.readFile(join(root, rel), 'utf8').catch(() => null)
    if (text === null) return 'unread'
    return isMarked(rel, text) ? 'ours' : 'theirs'
  }
  const forget = (rel: string): void => {
    if (!manifest[rel]) return
    delete manifest[rel]
    dirty = true
  }

  /** `kept`: left to the person (their file, or a linked folder). `skipped`: ours, not written this time. */
  async function write(
    pages: ReadonlyArray<{ rel: string; body: string }>
  ): Promise<{ written: number; kept: number; skipped: number }> {
    const out = { written: 0, kept: 0, skipped: 0 }
    interface Pending {
      rel: string
      body: string
      hash: string
      st: FileStat | null
    }
    const pending: Pending[] = []
    await eachInBatches(pages, async ({ rel, body: page }) => {
      try {
        if (!(await safeFor(rel))) {
          out.kept += 1
          return
        }
        const st = await statIfAny(join(root, rel))
        if ((st && !st.isFile()) || (await takenByAnotherCase(rel))) {
          out.kept += 1
          return
        }
        const body = withNotice(rel, page)
        // The run's own timestamp is in every page; on its own it is not a change.
        const hash = sha(opts.generatedAt ? body.split(opts.generatedAt).join('') : body)
        if (st && manifest[rel]?.hash === hash && unchanged(manifest[rel], st)) return
        pending.push({ rel, body, hash, st })
      } catch {
        out.skipped += 1
      }
    })
    const checked = await presenceOf(pending.filter((p) => p.st).map((p) => p.rel))
    await eachInBatches(pending, async ({ rel, body, hash, st }) => {
      const target = join(root, rel)
      try {
        const presence = checked.get(rel) ?? 'unchecked'
        const owner = st ? await readOwner(rel, presence) : 'ours'
        if (owner !== 'ours') {
          if (owner === 'theirs') forget(rel)
          // Our own page that could not be read this time is tried again; a cloud-only one is left as it is.
          if (owner === 'unread' && manifest[rel] && presence !== 'dataless') out.skipped += 1
          else out.kept += 1
          return
        }
        await replace(target, body)
        const now = await io.lstat(target)
        manifest[rel] = { hash, size: now.size, mtimeMs: now.mtimeMs }
        dirty = true
        out.written += 1
      } catch {
        out.skipped += 1
      }
    })
    return out
  }

  /** Through a temp file and a rename, so a crash never leaves half a page. */
  async function replace(target: string, body: string, mode?: number): Promise<void> {
    const tmp = `${target}.metis-tmp`
    try {
      await io.writeFile(tmp, body, { encoding: 'utf8', ...(mode ? { mode } : {}) })
      await io.rename(tmp, target)
    } catch (error) {
      await io.unlink(tmp).catch(() => undefined)
      throw error
    }
  }

  /** Deletes our pages among `rels`. `theirs` were left to the person; `failed` may be ours and are still there.
   *  `retraction`: a meeting is being removed, so a page that may hold it and cannot be read counts as failed. */
  async function removeGenerated(
    rels: readonly string[],
    retraction = false
  ): Promise<{ deleted: number; theirs: number; failed: number }> {
    const out = { deleted: 0, theirs: 0, failed: 0 }
    const remove = async (rel: string): Promise<void> => {
      try {
        await io.unlink(join(root, rel))
        forget(rel)
        out.deleted += 1
      } catch {
        out.failed += 1
      }
    }
    const leave = (rel: string, presence: Presence): void => {
      const mayHoldIt = retraction && canBeGenerated(rel)
      if (mayHoldIt || (manifest[rel] && presence !== 'dataless')) out.failed += 1
      else out.theirs += 1
    }
    const found: Array<{ rel: string; st: FileStat }> = []
    await eachInBatches(rels, async (rel) => {
      try {
        const st = await statIfAny(join(root, rel))
        if (!st) forget(rel)
        else if (!st.isFile()) out.theirs += 1
        else found.push({ rel, st })
      } catch {
        leave(rel, 'unchecked')
      }
    })
    const checked = await presenceOf(found.map((f) => f.rel))
    await eachInBatches(found, async ({ rel, st }) => {
      const presence = checked.get(rel) ?? 'unchecked'
      const owner = await readOwner(rel, presence)
      if (owner === 'ours' || (presence === 'dataless' && manifest[rel]?.size === st.size)) await remove(rel)
      else if (owner === 'unread') leave(rel, presence)
      else {
        forget(rel)
        out.theirs += 1
      }
    })
    return out
  }

  /** The file names of one folder ('' is the root). A link is left alone; `failed` is a folder that cannot be read. */
  async function list(folder: string): Promise<{ names: string[]; blocked?: 'linked' | 'failed' }> {
    try {
      for (const dir of new Set([root, join(root, folder)])) {
        if ((await statIfAny(dir))?.isSymbolicLink()) return { names: [], blocked: 'linked' }
      }
      return { names: (await io.readdir(join(root, folder)).catch(missingAsNull)) ?? [] }
    } catch {
      return { names: [], blocked: 'failed' }
    }
  }

  async function prune(
    folder: string,
    active: ReadonlySet<string>
  ): Promise<{ deleted: number; kept: number; skipped: number }> {
    const wanted = new Set([...active, 'index.md'].map((n) => n.toLowerCase()))
    const stale = (await list(folder)).names
      .filter((n) => n.endsWith('.md') && !wanted.has(n.toLowerCase()))
      .map((n) => `${folder}/${n}`)
    const ours = stale.filter((rel) => manifest[rel] || canBeGenerated(rel))
    const r = await removeGenerated(ours)
    return { deleted: r.deleted, kept: r.theirs + stale.length - ours.length, skipped: r.failed }
  }

  /** The activity log holds counts only. A log that cannot be written is not worth failing a run for. */
  async function append(rel: string, header: string, line: string): Promise<void> {
    try {
      if (!(await safeFor(rel))) return
      const path = join(root, rel)
      const st = await statIfAny(path)
      if (st) {
        if (!st.isFile() || (await presenceOf([rel])).get(rel) !== 'local') return
        if (!(await io.readFile(path, 'utf8')).includes('title: "Second Brain Activity Log"')) return
      }
      await io.appendFile(path, st ? line : header + line, 'utf8')
    } catch {
      /* best-effort */
    }
  }

  async function save(): Promise<void> {
    if (!dirty) return
    if (Object.keys(manifest).length === 0) await io.unlink(manifestPath).catch(() => undefined)
    else {
      await io.mkdir(brainDir, { recursive: true })
      await replace(manifestPath, JSON.stringify(manifest), 0o600)
    }
    dirty = false
  }

  return { root, write, removeGenerated, list, prune, append, save }
}

const leftBehind = new Map<string, number>()

/** How many of our own files the last purge of this brain could not remove. */
export const okfLeftBehind = (brainDir: string): number => leftBehind.get(brainDir) ?? 0

/** The sentence that tells the person how many pages the last purge left, or '' when none. */
export function okfLeftNote(brainDir: string): string {
  const n = okfLeftBehind(brainDir)
  if (n === 0) return ''
  const pages = n === 1 ? '1 page was' : `${n} pages were`
  return `${pages} left untouched in ${join(brainDir, OKF_DIR_NAME)} because Métis could not remove or check ${n === 1 ? 'it' : 'them'}.`
}

/**
 * Removes every generated page after a meeting was deleted, forgotten or marked confidential. The pages do not say
 * which meetings they came from, so the whole generated set goes; the next run rebuilds it without that meeting.
 * A run in progress is stopped first, so it cannot write the retracted meeting back. `unverifiable` counts only
 * what a retry can fix; `untouched` counts what belongs to the person or is not ours to reach.
 */
export const purgeOkfMirror = holdingOkfRuns(
  async (brainDir: string): Promise<{ deleted: number; unverifiable: number; untouched: number }> => {
    leftBehind.set(brainDir, 1) // until this run proves otherwise
    const done = (deleted: number, failed: number, untouched: number) => {
      // A run that would not stop can still write, so the removal is not finished.
      const left = failed + (running.size > 0 ? 1 : 0)
      leftBehind.set(brainDir, left)
      return { deleted, unverifiable: left, untouched }
    }
    const rootStat = await lstat(join(brainDir, OKF_DIR_NAME)).catch(missingAsNull)
    if (!rootStat) return done(0, 0, 0)
    if (rootStat.isSymbolicLink()) return done(0, 0, 1)
    const mirror = await openMirror(brainDir)
    const pages: string[] = ['ontology.yaml']
    const temps: string[] = []
    const blocked = { linked: 0, failed: 0 }
    for (const folder of ['', ...OKF_FOLDERS]) {
      const listed = await mirror.list(folder)
      if (listed.blocked) blocked[listed.blocked] += 1
      for (const name of listed.names) {
        const rel = folder ? `${folder}/${name}` : name
        // log.md holds counts only.
        if (name.endsWith('.md') && rel !== 'log.md') pages.push(rel)
        // Always Métis output, with nothing to check.
        else if (name.endsWith('.metis-tmp') || name === '.okf-input.tmp.json') temps.push(rel)
      }
    }
    const out = await mirror.removeGenerated(pages, true)
    for (const rel of temps) {
      try {
        await unlink(join(mirror.root, rel))
        out.deleted += 1
      } catch {
        out.failed += 1
      }
    }
    await mirror.save()
    // The day no longer counts as done, so the folder is rebuilt at the next opportunity.
    if (out.deleted > 0) await unlink(join(brainDir, OKF_STATE_FILE)).catch(() => undefined)
    return done(out.deleted, blocked.failed + out.failed, blocked.linked + out.theirs)
  }
)
