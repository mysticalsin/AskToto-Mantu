import { join } from 'node:path'
import {
  BRAIN_LAYOUT_INCOMPLETE,
  BRAIN_REORGANIZE_FAILED,
  BRAIN_RESTORE_FAILED,
  healthStatusLine,
  type BrainStructureView
} from '@shared/brain-structure'
import { allowRoots, isVaultEscape } from './contain'
import { checkBrainHealth } from './health'
import { cloudSyncActive, exists, readText, withRootLock, writeText } from './io'
import { migrateBrain, planMigration, restoreBrain } from './migrate'
import { foundationRoot } from './paths'

const RESTORE_PROGRESS = 'Restoring the previous layout.'
const REORGANIZE_PROGRESS = 'Reorganizing the brain.'
const RESTORE_STOPPED = `${BRAIN_RESTORE_FAILED} ${BRAIN_LAYOUT_INCOMPLETE}`
const REORGANIZE_STOPPED = `${BRAIN_REORGANIZE_FAILED} ${BRAIN_LAYOUT_INCOMPLETE}`
const MIGRATE_ERRORS = new Set(['busy', 'sync', 'disk-space', 'backup', 'conflict', 'interrupted', 'link'])
const PARTIAL_MIGRATE = new Set(['backup', 'conflict', 'interrupted'])

type LayoutKind = 'restore' | 'reorganize'
type LayoutSettings = { meetingsFolder?: string; publishBrainPages?: boolean }

let running = false
let progress = ''
let outcomeRoot: string | null = null
let outcome: BrainStructureView | null = null
let inflight: Promise<BrainStructureView> | null = null
let inflightKind: LayoutKind | null = null
let jobsStarted = 0

function failure(line: string, error: string): BrainStructureView {
  return { ok: false, error, line, items: [], progress: '' }
}

function remember(root: string, next: BrainStructureView): BrainStructureView {
  outcomeRoot = root
  outcome = next
  return next
}

function clearOutcome(root: string): void {
  if (outcomeRoot === root) {
    outcomeRoot = null
    outcome = null
  }
}

function busyView(kind: LayoutKind): BrainStructureView {
  const line = kind === 'restore' ? BRAIN_RESTORE_FAILED : BRAIN_REORGANIZE_FAILED
  return failure(line, 'busy')
}

/** Same action joins the job. The other action gets its own failure and leaves this job alone. */
function sameJob(kind: LayoutKind): Promise<BrainStructureView> | null {
  if (!inflight) return null
  if (inflightKind === kind) return inflight
  return Promise.resolve(busyView(kind))
}

function track(job: Promise<BrainStructureView>, kind: LayoutKind): Promise<BrainStructureView> {
  jobsStarted += 1
  inflight = job
  inflightKind = kind
  return job.finally(() => {
    if (inflight === job) {
      inflight = null
      inflightKind = null
    }
  })
}

export async function foundationStatus(settings: LayoutSettings): Promise<BrainStructureView> {
  const root = foundationRoot(settings)
  const present = !!root && (await exists(root))
  if (present && root && (await cloudSyncActive(root))) {
    const line = 'Waiting for cloud sync.'
    return { line, items: [], progress: line, ok: true }
  }
  if (running) {
    const line = progress || REORGANIZE_PROGRESS
    return { line, items: [], progress: line, ok: true }
  }
  if (outcome && outcome.ok === false && outcomeRoot === (root ?? '')) {
    return { ...outcome, items: [...outcome.items] }
  }
  if (!present || !root) return { line: 'Organized', items: [], progress: '', ok: true }
  const report = await checkBrainHealth(root, { fix: false }).catch(() => ({ items: [] }))
  const items = report.items.slice(0, 30).map((item) => `${item.path}: ${item.rule}`)
  return { line: healthStatusLine(report.items.length), items, progress: '', ok: true }
}

function syncedRoot(root: string): boolean {
  return /OneDrive|CloudStorage/i.test(root)
}

async function migrationPending(root: string, pages: boolean): Promise<boolean> {
  try {
    return await allowRoots([root], () => migrationPendingInside(root, pages))
  } catch (err) {
    if (!isVaultEscape(err)) throw err
  }
  // The map path left the vault. Plan from real files only, and do not read the link.
  try {
    return await allowRoots([root], () => pendingFromPlan(root, pages))
  } catch (err) {
    if (isVaultEscape(err)) return true
    throw err
  }
}

async function pendingFromPlan(root: string, pages: boolean): Promise<boolean> {
  const plan = await planMigration(root, { pages })
  if (plan.moves.length > 0) return true
  for (const item of plan.projections) {
    if (!(await exists(join(root, item.to)))) return true
  }
  return false
}

async function migrationPendingInside(root: string, pages: boolean): Promise<boolean> {
  const raw = await readText(join(root, '.metis/migration-map.json'))
  if (raw) {
    try {
      if ((JSON.parse(raw) as { restored?: boolean }).restored === true) return false
    } catch {
      return true
    }
  }
  const plan = await planMigration(root, { pages })
  if (plan.moves.length > 0) return true
  for (const item of plan.projections) {
    if (!(await exists(join(root, item.to)))) return true
  }
  if (!raw) return false
  try {
    return (JSON.parse(raw) as { completed?: boolean }).completed !== true
  } catch {
    return true
  }
}

function migrateToken(error: unknown): string {
  return typeof error === 'string' && MIGRATE_ERRORS.has(error) ? error : 'failed'
}

function safeProgress(line: unknown, fallback: string): string {
  if (typeof line !== 'string') return fallback
  const clean = line
    .replace(/[\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean || clean.length > 80 || /[/\\]/.test(clean)) return fallback
  return clean
}

function reorganizeFailure(error: unknown, backup: unknown): BrainStructureView {
  const token = migrateToken(error)
  // A link with no backup stopped before any copy. A backup means files may already have moved.
  const closedLink = token === 'link' && typeof backup !== 'string'
  const partial = !closedLink && (token === 'failed' || PARTIAL_MIGRATE.has(token) || token === 'link')
  return failure(partial ? REORGANIZE_STOPPED : BRAIN_REORGANIZE_FAILED, token)
}

function reorganizeSettled(result: unknown): BrainStructureView | null {
  const rec =
    result && typeof result === 'object' ? (result as { ok?: unknown; error?: unknown; backup?: unknown }) : null
  if (rec?.ok === true && (typeof rec.error !== 'string' || rec.error.length === 0)) return null
  return reorganizeFailure(rec?.error, rec?.backup)
}

function restoreSettled(result: unknown): BrainStructureView | null {
  const rec =
    result && typeof result === 'object' ? (result as { ok?: unknown; kept?: unknown; error?: unknown }) : null
  if (!rec || rec.ok !== true) return failure(BRAIN_RESTORE_FAILED, rec?.error === 'link' ? 'link' : 'failed')
  if (typeof rec.error === 'string' && rec.error.length > 0) return failure(BRAIN_LAYOUT_INCOMPLETE, 'partial')
  if (!Array.isArray(rec.kept) || rec.kept.length > 0) return failure(BRAIN_LAYOUT_INCOMPLETE, 'partial')
  return null
}

async function healthAfter(root: string, settings: LayoutSettings): Promise<BrainStructureView> {
  clearOutcome(root)
  running = false
  progress = ''
  return foundationStatus(settings)
}

function runMigration(root: string, settings: LayoutSettings): Promise<BrainStructureView> {
  const joined = sameJob('reorganize')
  if (joined) return joined
  running = true
  progress = REORGANIZE_PROGRESS
  const job = (async (): Promise<BrainStructureView> => {
    try {
      const result = await migrateBrain(root, {
        synced: syncedRoot(root),
        pages: settings.publishBrainPages !== false,
        onProgress: (line) => {
          progress = safeProgress(line, REORGANIZE_PROGRESS)
        }
      })
      running = false
      progress = ''
      const failed = reorganizeSettled(result)
      if (failed) return remember(root, failed)
      return healthAfter(root, settings)
    } catch {
      running = false
      progress = ''
      return remember(root, failure(REORGANIZE_STOPPED, 'failed'))
    }
  })()
  return track(job, 'reorganize')
}

export function startReorganize(settings: LayoutSettings): Promise<BrainStructureView> {
  const joined = sameJob('reorganize')
  if (joined) return joined
  const root = foundationRoot(settings)
  if (!root) return Promise.resolve(remember('', failure(BRAIN_REORGANIZE_FAILED, 'unavailable')))
  return runMigration(root, settings)
}

/** Settings action. Does not block Listen. The returned view is the settled outcome. */
export function startRestore(settings: LayoutSettings): Promise<BrainStructureView> {
  const joined = sameJob('restore')
  if (joined) return joined
  const root = foundationRoot(settings)
  if (!root) return Promise.resolve(remember('', failure(BRAIN_RESTORE_FAILED, 'unavailable')))
  running = true
  progress = RESTORE_PROGRESS
  const job = (async (): Promise<BrainStructureView> => {
    try {
      const result = await restoreBrain(root)
      running = false
      progress = ''
      const failed = restoreSettled(result)
      if (failed) return remember(root, failed)
      return healthAfter(root, settings)
    } catch {
      running = false
      progress = ''
      return remember(root, failure(RESTORE_STOPPED, 'failed'))
    }
  })()
  return track(job, 'restore')
}

/** App start: migrate only when this brain still has work. Does not block Listen. */
export function scheduleFoundationMigration(settings: LayoutSettings): Promise<void> {
  const root = foundationRoot(settings)
  if (!root || running || inflight) return Promise.resolve()
  const seen = jobsStarted
  return exists(root)
    .then((ok) => (ok ? migrationPending(root, settings.publishBrainPages !== false) : false))
    .then((pending) => {
      // A restore or reorganize that started while the plan was read owns the layout.
      if (jobsStarted !== seen || inflight) return undefined
      if (pending) return runMigration(root, settings)
      return undefined
    })
    .catch(() => {
      if (jobsStarted !== seen || inflight) return
      remember(root, failure(BRAIN_REORGANIZE_FAILED, 'failed'))
    })
    .then(() => undefined)
}

export async function runDueFoundationHealth(settings: LayoutSettings): Promise<void> {
  const root = foundationRoot(settings)
  if (!root || !(await exists(root))) return
  if (await cloudSyncActive(root)) return
  const today = new Date().toISOString().slice(0, 10)
  const marker = join(root, '.metis', 'health-ran-on')
  await withRootLock(root, async () => {
    if ((await readText(marker))?.trim() === today) return
    await checkBrainHealth(root, { fix: true })
    await writeText(marker, `${today}\n`)
  })
}
