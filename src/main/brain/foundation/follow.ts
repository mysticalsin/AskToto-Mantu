/**
 * The readable record pages Reorganize writes (people, organizations, projects and their decisions) follow their
 * record: removed when the record is gone, written again when it changed. Also removes the title pages an earlier
 * version wrote at every save. A page that does not have the shape Métis wrote belongs to the person and stays.
 */
import { lstat, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import { allowRoots, pathKind, removeBounded, vaultHasLink } from './contain'
import { rebuildIndexes } from './indexes'
import {
  claimRootLock,
  exists,
  listFiles,
  losslessText,
  readText,
  releaseRootLock,
  replaceText,
  withRootLock
} from './io'
import { applyProjection, MAP_REL, mergedAway, readMap, saveMap } from './migrate'
import { slugifyConcept } from './slug'
import { markdownTargets, parsePage } from './text'

const RECORD_FOLDERS = ['people', 'organizations', 'projects']
const RECORD_TYPES = ['person', 'organization', 'project']
// The "Joined" line is health.ts's own, from when an earlier version joined two record pages of one name.
const RECORD_LINE = /^(# .*|## Decisions|## Meetings|- .*|> Joined with another page of the same name\..*)?$/
const DECISION_LINE = /^(# .*|Who: .*)?$/

export interface FollowOptions {
  /** Publishing is on. Off: a page that would be written again is only removed. */
  write: boolean
  /** Record keys (`person:ada`). With neither list, every page follows its record. */
  changed?: Iterable<string>
  gone?: Iterable<string>
}

const recordRel = (key: string): string => {
  const at = key.indexOf(':')
  return `entities/${key.slice(0, at)}/${key.slice(at + 1)}.json`
}

function ours(text: string, types: string[], line: RegExp): boolean {
  const page = parsePage(text)
  return !!page && types.includes(page.fields.type) && page.body.split('\n').every((l) => line.test(l.trimEnd()))
}

/** Only a file that is not there is gone. A disk that gives no answer keeps its page. */
async function recordState(root: string, rel: string): Promise<'live' | 'merged' | 'gone'> {
  try {
    await lstat(join(root, rel))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'live'
  }
  return mergedAway((await readText(join(root, rel))) ?? '') ? 'merged' : 'live'
}

async function decisionLinks(root: string, rel: string): Promise<string[]> {
  return markdownTargets((await readText(join(root, rel))) ?? '')
    .map((target) => posix.join(posix.dirname(rel), target))
    .filter((target) => target.startsWith('decisions/'))
}

/** Removes our page. False when it could not be read or removed. */
async function removeOurs(
  root: string,
  rel: string,
  types: string[],
  line: RegExp,
  done: () => void
): Promise<boolean> {
  const abs = join(root, rel)
  try {
    await lstat(abs)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  const text = await readText(abs)
  if (text == null) return false
  if (!ours(text, types, line)) return true
  await removeBounded(abs)
  done()
  return true
}

/**
 * Takes away the dated copies Reorganize made: each holds the whole brain as it was before a removal. While a
 * Reorganize is unfinished it still needs its copy: that one stays and counts as held, so the removal is retried.
 */
export async function removeDatedCopies(root: string): Promise<{ removed: number; held: number }> {
  return withRootLock(root, async () => {
    const map = await readMap(root)
    const needed = map && !map.completed ? map.backup : ''
    const prefix = `${basename(root)}.backup-`
    const out = { removed: 0, held: 0 }
    for (const name of await readdir(dirname(root))) {
      // Only the copies this layout step made (dated); the store keeps its own under other names.
      if (!name.startsWith(prefix) || !/^\d{8}T\d{6}Z$/.test(name.slice(prefix.length))) continue
      const dir = join(dirname(root), name)
      try {
        if ((await pathKind(dir)) !== 'dir') continue
        if (name === needed) out.held += 1
        else {
          await rm(dir, { recursive: true, force: true })
          out.removed += 1
        }
      } catch {
        out.held += 1
      }
    }
    return out
  })
}

async function follow(root: string, opts: FollowOptions): Promise<number> {
  const map = await readMap(root)
  if (!map) return 0
  const gone = new Set([...(opts.gone ?? [])].map(recordRel))
  const changed = new Set([...(opts.changed ?? [])].map(recordRel))
  const all = !opts.changed && !opts.gone
  const wanted = map.projections.filter((p) => all || p.owed || gone.has(p.from) || changed.has(p.from))
  const before = JSON.stringify(map)
  let failed = 0
  const dropped = new Set<string>()
  const away = new Set<string>() // gone or merged away: no page to write now
  const removed: typeof wanted = []
  const decisions = new Set<string>()
  for (const item of wanted) {
    const state = gone.has(item.from) ? 'gone' : await recordState(root, item.from)
    if (state === 'gone') dropped.add(item.from)
    if (state !== 'live') away.add(item.from)
    try {
      const links = await decisionLinks(root, item.to)
      const ok = await removeOurs(root, item.to, RECORD_TYPES, RECORD_LINE, () => {
        removed.push(item)
        for (const link of links) decisions.add(link)
      })
      // The original an earlier join set aside names the record too, and its page is then written again.
      const parked = await removeOurs(root, `.metis/merged/${item.to}`, RECORD_TYPES, RECORD_LINE, () => {
        if (!removed.includes(item)) removed.push(item)
      })
      if (!ok || !parked) failed += 1
    } catch {
      failed += 1
    }
  }
  // A decision another remaining page links stays: its record still states it.
  if (decisions.size) {
    for (const file of await listFiles(root)) {
      if (!RECORD_FOLDERS.includes(file.rel.split('/')[0] ?? '') || file.rel.endsWith('/index.md')) continue
      for (const link of await decisionLinks(root, file.rel)) decisions.delete(link)
    }
    for (const rel of decisions) {
      const ok = await removeOurs(root, rel, ['decision'], DECISION_LINE, () => undefined).catch(() => false)
      if (!ok) failed += 1
    }
  }
  let written = 0
  if (opts.write) {
    for (const item of removed) if (!dropped.has(item.from)) item.owed = true
    const due = wanted.filter((item) => item.owed && !away.has(item.from))
    // Noted before any page is written, so that a quit from here on is finished at the next start.
    if (due.length) await saveMap(root, { ...map, follows: undefined })
    for (const item of due) {
      // A page that is there by now is the person's own.
      if (await exists(join(root, item.to))) delete item.owed
      else if (await applyProjection(root, item).catch(() => false)) {
        delete item.owed
        written += 1
      } else failed += 1
    }
  }
  map.projections = map.projections.filter((p) => !dropped.has(p.from))
  // A page left behind is tried again by the pass at the next start.
  if (failed) delete map.follows
  if (written || JSON.stringify(map) !== before) await saveMap(root, map)
  if (removed.length || written) await rebuildIndexes(root)
  return failed
}

/** Returns how many pages could not be handled (lock, link, disk). Costs nothing before a Reorganize. */
export async function followRecords(root: string, opts: FollowOptions): Promise<number> {
  try {
    if (!(await exists(join(root, MAP_REL)))) return 0
    return await withRootLock(root, async () => {
      if ((await vaultHasLink(root)) || !(await claimRootLock(root))) return 1
      try {
        return await follow(root, opts)
      } finally {
        await releaseRootLock(root)
      }
    })
  } catch {
    return 1
  }
}

/** Pages written before they followed their record: once per brain, and again after a removal was cut short. */
export async function followOnce(root: string, opts: { write: boolean; again: boolean }): Promise<void> {
  if (!(await exists(join(root, MAP_REL)))) return
  if (!opts.again && (await allowRoots([root], () => readMap(root)))?.follows === 1) return
  if ((await followRecords(root, { write: opts.write })) > 0) return
  await withRootLock(root, async () => {
    const map = await readMap(root)
    if (map) await saveMap(root, { ...map, follows: 1 })
  })
}

/** The page an earlier version wrote for a saved meeting: its title, one link to "You", nothing else. */
function isTitlePage(text: string): boolean {
  const page = parsePage(text)
  if (!page) return false
  const { type, title, description, timestamp } = page.fields
  if (type !== 'meeting' || !title || !timestamp?.includes('T')) return false
  // Two meetings of one day whose titles share a file name share a page: it holds both titles.
  if (description !== 'Reference only.' && slugifyConcept(description ?? '') !== slugifyConcept(title)) return false
  const you = '- Person: [You](../people/you.md)'
  const lines = page.body.split('\n').map((l) => l.trim())
  const known = new Set(['', `# ${title}`, title, description, 'Reference only.', '## Links', you])
  return lines.includes(you) && lines.every((l) => known.has(l))
}

async function dropLines(path: string, drop: (line: string) => boolean): Promise<void> {
  const text = await losslessText(path)
  if (text == null) return
  const next = text
    .split('\n')
    .filter((line) => !drop(line))
    .join('\n')
  if (next !== text) await replaceText(path, next)
}

/** Removes those title pages, their lines in the people pages and the log, and writes the indexes again. */
export async function removeTitlePages(root: string): Promise<void> {
  if (!(await exists(join(root, 'meetings')))) return
  await withRootLock(root, async () => {
    if (await vaultHasLink(root)) return
    const names: string[] = []
    for (const file of await listFiles(join(root, 'meetings'))) {
      if (file.rel.includes('/') || !file.rel.endsWith('.md') || file.rel === 'index.md') continue
      const abs = join(root, 'meetings', file.rel)
      if (isTitlePage((await readText(abs)) ?? '')) names.push(file.rel)
    }
    if (!names.length) return
    for (const file of await listFiles(join(root, 'people'))) {
      if (file.rel === 'index.md' || !file.rel.endsWith('.md')) continue
      await dropLines(join(root, 'people', file.rel), (l) => names.some((n) => l.includes(`](../meetings/${n})`)))
    }
    if (await exists(join(root, 'log.md')))
      await dropLines(join(root, 'log.md'), (l) => names.some((n) => l.endsWith(` meetings/${n}`)))
    // The pages last: while one is still there, the next start finds it and takes its lines out again.
    for (const name of names) await removeBounded(join(root, 'meetings', name))
    await rebuildIndexes(root)
  })
}
