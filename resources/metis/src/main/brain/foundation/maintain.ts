import { join } from 'node:path'
import { healthStatusLine, type BrainStructureView } from '@shared/brain-structure'
import { checkBrainHealth } from './health'
import { cloudSyncActive, exists, readText, withRootLock, writeText } from './io'
import { migrateBrain, planMigration, restoreBrain } from './migrate'
import { foundationRoot } from './paths'

let running = false
let progress = ''

async function previousLayoutExists(root: string): Promise<boolean> {
  const raw = await readText(join(root, '.metis/migration-map.json'))
  if (!raw) return false
  try {
    const map = JSON.parse(raw) as { moves?: unknown[]; backup?: unknown }
    return Array.isArray(map.moves) && map.moves.length > 0 && typeof map.backup === 'string' && map.backup !== ''
  } catch {
    return false
  }
}

export async function foundationStatus(settings: { meetingsFolder?: string }): Promise<BrainStructureView> {
  const root = foundationRoot(settings)
  const present = !!root && (await exists(root))
  if (present && root && (await cloudSyncActive(root))) {
    const line = 'Waiting for cloud sync.'
    return { line, items: [], progress: line, ok: true, canRestore: false }
  }
  if (running) {
    const line = progress || 'Reorganizing the brain.'
    return { line, items: [], progress: line, ok: true, canRestore: false }
  }
  if (!present || !root) return { line: 'Organized', items: [], progress: '', ok: true, canRestore: false }
  const report = await checkBrainHealth(root, { fix: false }).catch(() => ({ items: [] }))
  const items = report.items.slice(0, 30).map((item) => `${item.path}: ${item.rule}`)
  return {
    line: healthStatusLine(report.items.length),
    items,
    progress: '',
    ok: true,
    canRestore: await previousLayoutExists(root)
  }
}

function syncedRoot(root: string): boolean {
  return /OneDrive|CloudStorage/i.test(root)
}

async function migrationPending(root: string): Promise<boolean> {
  const raw = await readText(join(root, '.metis/migration-map.json'))
  if (raw) {
    try {
      if ((JSON.parse(raw) as { restored?: boolean }).restored === true) return false
    } catch {
      return true
    }
  }
  const plan = await planMigration(root)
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

function runMigration(root: string): Promise<void> {
  if (running) return Promise.resolve()
  running = true
  progress = 'Reorganizing the brain.'
  return migrateBrain(root, {
    synced: syncedRoot(root),
    onProgress: (line) => {
      progress = line
    }
  })
    .finally(() => {
      running = false
      progress = ''
    })
    .then(
      () => undefined,
      () => undefined
    )
}

export function startReorganize(settings: { meetingsFolder?: string }): Promise<void> {
  const root = foundationRoot(settings)
  if (!root) return Promise.resolve()
  return runMigration(root)
}

/** Settings action. Does not block Listen. */
export function startRestore(settings: { meetingsFolder?: string }): Promise<void> {
  const root = foundationRoot(settings)
  if (!root || running) return Promise.resolve()
  running = true
  progress = 'Restoring the previous layout.'
  return restoreBrain(root)
    .finally(() => {
      running = false
      progress = ''
    })
    .then(
      () => undefined,
      () => undefined
    )
}

/** App start: migrate only when this brain still has work. Does not block Listen. */
export function scheduleFoundationMigration(settings: { meetingsFolder?: string }): Promise<void> {
  const root = foundationRoot(settings)
  if (!root || running) return Promise.resolve()
  return exists(root)
    .then((ok) => (ok ? migrationPending(root) : false))
    .then((pending) => {
      if (pending) return runMigration(root)
    })
    .catch(() => undefined)
}

export async function runDueFoundationHealth(settings: { meetingsFolder?: string }): Promise<void> {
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
