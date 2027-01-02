import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  allowRoots,
  entryEscapes,
  guardBoundary,
  isBoundaryRoot,
  isVaultEscape,
  staysInside,
  VaultEscape
} from './contain'
import { renameWhenFree } from '../../infra/storage/durable-write'
import { startInterval, type TimerDisposer } from '../../infra/scheduler/timers'

const held = new AsyncLocalStorage<Set<string>>()
const tails = new Map<string, Promise<void>>()
const lockDepth = new Map<string, number>()
let replaceStageHook: (() => void) | null = null
let lockReclaimHook: (() => void | Promise<void>) | null = null
let lockReclaimGapHook: (() => void | Promise<void>) | null = null
let lockStampHook: (() => void | Promise<void>) | null = null

/** Test seam: runs after a rewrite is synced and before it replaces the page. */
export function setReplaceStageHook(hook: (() => void) | null): void {
  replaceStageHook = hook
}

/**
 * Test seam. No-op in production. Runs after this caller has decided the lock
 * is reclaimable and before that directory is moved aside.
 */
export function setLockReclaimHook(hook: (() => void | Promise<void>) | null): void {
  lockReclaimHook = hook
}

/** Test seam. No-op in production. Runs after a dead lock is set aside and before the new one is published. */
export function setLockReclaimGapHook(hook: (() => void | Promise<void>) | null): void {
  lockReclaimGapHook = hook
}

/** Test seam. No-op in production. Runs after a new lock directory exists and before its pid is written. */
export function setLockStampHook(hook: (() => void | Promise<void>) | null): void {
  lockStampHook = hook
}

/** Serializes writers for one brain. Re-enters when a write calls health on the same root. */
export function withRootLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const current = held.getStore()
  if (current?.has(root)) return allowRoots([root], fn)
  const prev = (tails.get(root) ?? Promise.resolve()).then(
    () => undefined,
    () => undefined
  )
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  tails.set(
    root,
    prev.then(() => gate)
  )
  const next = new Set([...(current ?? []), root])
  return prev.then(() =>
    held.run(next, async () => {
      try {
        return await allowRoots([root], fn)
      } finally {
        release()
      }
    })
  )
}

export async function exists(path: string): Promise<boolean> {
  await guardBoundary(path)
  try {
    await stat(path)
    return true
  } catch (err) {
    if (isVaultEscape(err)) throw err
    return false
  }
}

export async function writeText(path: string, text: string): Promise<void> {
  await guardBoundary(path)
  await mkdir(dirname(path), { recursive: true })
  if (await exists(path)) {
    await writeFile(path, text)
    return
  }
  try {
    await writeFile(path, text, { flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('exists')
    throw err
  }
}

export interface ListedFile {
  rel: string
  bytes: number
}

/** Every regular file under root. Symlinks and junctions are not followed or counted. */
export async function listFiles(root: string): Promise<ListedFile[]> {
  try {
    await guardBoundary(root)
  } catch (err) {
    if (isVaultEscape(err)) return []
    throw err
  }
  let rootInfo: { isSymbolicLink(): boolean }
  try {
    rootInfo = await lstat(root)
  } catch {
    return []
  }
  if (rootInfo.isSymbolicLink() && !isBoundaryRoot(root)) return []
  const out: ListedFile[] = []
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch {
    return []
  }
  const seen = new Set<string>()
  async function walk(dir: string, prefix: string): Promise<void> {
    let dirReal = dir
    try {
      dirReal = await realpath(dir)
    } catch {
      return
    }
    if (!staysInside(rootReal, dirReal) || seen.has(dirReal)) return
    seen.add(dirReal)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return
    }
    names.sort()
    for (const name of names) {
      const abs = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      let info
      try {
        info = await lstat(abs)
      } catch {
        continue
      }
      if (await entryEscapes(rootReal, abs, info)) continue
      if (info.isDirectory()) {
        await walk(abs, rel)
        continue
      }
      if (!info.isFile()) continue
      try {
        const real = await realpath(abs)
        if (!staysInside(rootReal, real)) continue
      } catch {
        continue
      }
      out.push({ rel, bytes: info.size })
    }
  }
  await walk(rootReal, '')
  return out
}

export async function readText(path: string): Promise<string | null> {
  await guardBoundary(path)
  try {
    return await readFile(path, 'utf8')
  } catch (err) {
    if (isVaultEscape(err)) throw err
    return null
  }
}

/** Null when the file is missing or not valid UTF-8, so a rewrite cannot replace bytes. */
export async function losslessText(path: string): Promise<string | null> {
  await guardBoundary(path)
  try {
    const raw = await readFile(path)
    const text = raw.toString('utf8')
    return Buffer.from(text, 'utf8').equals(raw) ? text : null
  } catch (err) {
    if (isVaultEscape(err)) throw err
    return null
  }
}

export async function sameBytes(a: string, b: string): Promise<boolean> {
  await guardBoundary(a)
  await guardBoundary(b)
  try {
    const [left, right] = await Promise.all([readFile(a), readFile(b)])
    return left.length === right.length && left.equals(right)
  } catch (err) {
    if (isVaultEscape(err)) throw err
    return false
  }
}

/** Creates a new file, syncs it, and reads it back. Fails if the path already exists. */
export async function writeNewVerified(path: string, text: string): Promise<void> {
  await guardBoundary(path)
  await mkdir(dirname(path), { recursive: true })
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  const back = await readFile(path, 'utf8')
  if (back !== text) {
    await rm(path, { force: true })
    throw new Error('verify')
  }
}

async function stageCopy(from: string, partial: string): Promise<void> {
  await guardBoundary(from)
  await guardBoundary(partial)
  await mkdir(dirname(partial), { recursive: true })
  await notLink(from)
  await copyFile(from, partial)
  const handle = await open(partial, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  if (!(await sameBytes(from, partial))) {
    await rm(partial, { force: true })
    throw new Error('verify')
  }
}

/** Publishes a staged copy without replacing an existing destination. */
async function placeCopy(partial: string, to: string): Promise<void> {
  await guardBoundary(partial)
  await guardBoundary(to)
  try {
    await link(partial, to)
    return
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || (await exists(to))) throw new Error('exists')
  }
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(to, 'wx')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('exists')
    throw err
  }
  try {
    await handle.writeFile(await readFile(partial))
    await handle.sync()
  } catch (err) {
    await handle.close()
    await rm(to, { force: true })
    throw err
  }
  await handle.close()
}

/** Copies then removes the source. A crash after the copy leaves both; the source is removed only after verify. */
export async function commitFileCopy(from: string, to: string, afterStage?: () => void): Promise<void> {
  await guardBoundary(from)
  await guardBoundary(to)
  await notLink(from)
  await mkdir(dirname(to), { recursive: true })
  await notLink(to)
  if (await exists(to)) {
    if (await sameBytes(from, to)) {
      await notLink(from)
      await rm(from, { force: true })
      return
    }
    throw new Error('exists')
  }
  const partial = join(dirname(to), `.metis-stage-${randomUUID()}`)
  try {
    await stageCopy(from, partial)
    afterStage?.()
    if (await exists(to)) {
      if (await sameBytes(from, to)) {
        await notLink(from)
        await rm(from, { force: true })
        return
      }
      throw new Error('exists')
    }
    await placeCopy(partial, to)
    if (!(await exists(to)) || !(await sameBytes(from, to))) throw new Error('verify')
    await rm(from)
  } finally {
    await rm(partial, { force: true }).catch(() => undefined)
  }
}

async function notLink(path: string): Promise<void> {
  const info = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (info?.isSymbolicLink()) throw new VaultEscape()
}

export async function moveFile(from: string, to: string): Promise<void> {
  await guardBoundary(from)
  await guardBoundary(to)
  await notLink(from)
  await mkdir(dirname(to), { recursive: true })
  await notLink(to)
  if (await exists(to)) {
    if (await sameBytes(from, to)) {
      await notLink(from)
      await rm(from, { force: true })
      return
    }
    throw new Error('exists')
  }
  try {
    await notLink(from)
    await link(from, to)
    if (!(await sameBytes(from, to))) throw new Error('verify')
    await notLink(from)
    await rm(from)
    return
  } catch (err) {
    if ((err as Error).message === 'verify') throw err
    if (await exists(to)) {
      if (await sameBytes(from, to)) {
        await notLink(from)
        await rm(from, { force: true })
        return
      }
      throw new Error('exists')
    }
  }
  await commitFileCopy(from, to)
}

/** Replaces an existing file by syncing a temp sibling, then renaming. A crash before rename leaves the old bytes. */
export async function replaceText(path: string, text: string): Promise<void> {
  await guardBoundary(path)
  await mkdir(dirname(path), { recursive: true })
  const partial = join(dirname(path), `.metis-rewrite-${randomUUID()}`)
  await guardBoundary(partial)
  const handle = await open(partial, 'wx')
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    const back = await readFile(partial)
    if (!back.equals(Buffer.from(text, 'utf8'))) throw new Error('verify')
    replaceStageHook?.()
    await notLink(path)
    await renameWhenFree(partial, path)
  } catch (err) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw err
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function lockPid(dir: string): Promise<number> {
  const path = join(dir, 'pid')
  await guardBoundary(path)
  const raw = await readFile(path, 'utf8').catch((err) => {
    if (isVaultEscape(err)) throw err
    return ''
  })
  return Number(raw.trim())
}

const LOCK_RM_HELD_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])
const LOCK_RM_WAITS_MS = [25, 50, 100, 200, 400]

async function removeTreeWhenFree(path: string): Promise<void> {
  for (let attempt = 0; attempt <= LOCK_RM_WAITS_MS.length; attempt++) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      if (attempt >= LOCK_RM_WAITS_MS.length || !LOCK_RM_HELD_CODES.has(code)) throw err
      await new Promise((resolve) => setTimeout(resolve, LOCK_RM_WAITS_MS[attempt]))
    }
  }
}

async function removeLockDir(dir: string): Promise<void> {
  await guardBoundary(dir)
  const info = await lstat(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (!info) return
  if (info.isSymbolicLink()) throw new VaultEscape()
  await removeTreeWhenFree(dir)
}

/** A holder touches its pid file while it works. Windows gives a dead process number to an unrelated program. */
const LOCK_BEAT_MS = 30_000
const LOCK_SILENT_MS = 10 * 60_000
/** Silent stamps of live holders, with when this process first saw each. */
const silentSince = new Map<string, number>()
const beats = new Map<string, TimerDisposer>()

function beat(root: string, dir: string): void {
  const touch = (): void => {
    const now = new Date()
    void utimes(join(dir, 'pid'), now, now).catch(() => undefined)
  }
  beats.set(root, startInterval(touch, LOCK_BEAT_MS))
}

async function holderAlive(dir: string, pid: number): Promise<boolean> {
  if (!pidAlive(pid)) return false
  const info = await lstat(join(dir, 'pid')).catch(() => null)
  if (!info || Date.now() - info.mtimeMs < LOCK_SILENT_MS) return true
  // After a sleep a holder is silent until its next beat: take the lock only if it is still silent two beats on.
  const stamp = `${pid}:${info.mtimeMs}`
  const first = silentSince.get(stamp)
  if (first !== undefined && Date.now() - first < LOCK_SILENT_MS) return Date.now() - first < 2 * LOCK_BEAT_MS
  silentSince.set(stamp, Date.now())
  return true
}

/** Cross-process brain lock. A live holder blocks; a dead or long silent one is reclaimed. */
export async function claimRootLock(root: string): Promise<boolean> {
  const depth = lockDepth.get(root) ?? 0
  if (depth > 0) {
    lockDepth.set(root, depth + 1)
    return true
  }
  const metis = join(root, '.metis')
  const dir = join(metis, 'root.lock')
  await guardBoundary(dir)
  const metisInfo = await lstat(metis).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (metisInfo?.isSymbolicLink()) throw new VaultEscape()
  await mkdir(metis, { recursive: true })
  const owned = await takeLockDir(dir)
  if (!owned) return false
  lockDepth.set(root, 1)
  beat(root, dir)
  return true
}

async function discardTree(path: string): Promise<void> {
  let info: { isSymbolicLink(): boolean } | null
  try {
    info = await lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  if (!info) return
  if (info.isSymbolicLink()) throw new VaultEscape()
  await guardBoundary(path)
  await removeTreeWhenFree(path).catch(() => undefined)
}

function sameLockClaim(observed: number | null, moved: number): boolean {
  if (observed === null) return !Number.isInteger(moved) || moved <= 0
  return moved === observed
}

/** True when dir is still the lock we decided to reclaim. A newer live pid is not ours to take. */
async function reclaimableLock(dir: string, observed: number | null): Promise<boolean> {
  if (!(await exists(dir))) return false
  const current = await lockPid(dir)
  if (observed === null) return !Number.isInteger(current) || current <= 0
  if (current !== observed) return false
  return current === process.pid || !(await holderAlive(dir, current))
}

/**
 * Publishes a private lock directory by rename on the same volume.
 * The caller that fails to move the old directory aside does not delete whatever is there now.
 */
async function replaceLockDir(dir: string, observed: number | null): Promise<boolean> {
  const parent = dirname(dir)
  const token = randomUUID()
  const staged = join(parent, `.root-lock-next-${token}`)
  const aside = join(parent, `.root-lock-prev-${token}`)
  let published = false
  let asideIsDead = false
  try {
    await guardBoundary(staged)
    await mkdir(staged)
    const stagedPid = join(staged, 'pid')
    await guardBoundary(stagedPid)
    await writeFile(stagedPid, `${process.pid}\n`, { flag: 'wx' })
    if (!(await reclaimableLock(dir, observed))) return false
    if (lockReclaimHook) await lockReclaimHook()
    const current = await lstat(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (current?.isSymbolicLink()) throw new VaultEscape()
    try {
      await rename(dir, aside)
    } catch {
      return false
    }
    const moved = await lockPid(aside)
    const liveOther = moved !== process.pid && (await holderAlive(aside, moved))
    if (liveOther || !sameLockClaim(observed, moved)) {
      for (let attempt = 0; attempt <= LOCK_RM_WAITS_MS.length; attempt++) {
        try {
          await rename(aside, dir)
          break
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code ?? ''
          if (attempt >= LOCK_RM_WAITS_MS.length || !LOCK_RM_HELD_CODES.has(code) || (await exists(dir))) {
            // A failed put-back leaves that directory where it is, including when its pid is alive.
            break
          }
          await new Promise((resolve) => setTimeout(resolve, LOCK_RM_WAITS_MS[attempt]))
        }
      }
      return false
    }
    asideIsDead = true
    if (lockReclaimGapHook) await lockReclaimGapHook()
    try {
      await rename(staged, dir)
    } catch {
      return false
    }
    published = true
    return true
  } finally {
    if (!published) await discardTree(staged)
    if (asideIsDead) await discardTree(aside)
  }
}

async function stampLockPid(dir: string): Promise<boolean> {
  const pidPath = join(dir, 'pid')
  await guardBoundary(pidPath)
  const existing = await lstat(pidPath).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (existing?.isSymbolicLink()) throw new VaultEscape()
  try {
    await writeFile(pidPath, `${process.pid}\n`, { flag: 'wx' })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // The directory we just created is already gone, or it now holds another pid.
    // Deleting it here can remove a lock this caller does not own.
    if (code === 'EEXIST' || code === 'ENOENT') return false
    const recorded = await lockPid(dir)
    if (!Number.isInteger(recorded) || recorded <= 0) await discardTree(dir)
    throw err
  }
  return true
}

async function takeLockDir(dir: string): Promise<boolean> {
  await guardBoundary(dir)
  try {
    await mkdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    const info = await lstat(dir).catch(() => null)
    if (info?.isSymbolicLink()) throw new VaultEscape()
    // A link inside the lock stays. Reclaim removes that directory.
    if (info?.isDirectory()) {
      const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        if (err.code === 'ENOTDIR') return [] as string[]
        throw err
      })
      if (!names) return false
      for (const name of names) {
        const child = await lstat(join(dir, name)).catch((err: NodeJS.ErrnoException) => {
          if (err.code === 'ENOENT') return null
          throw err
        })
        if (child?.isSymbolicLink()) throw new VaultEscape()
      }
    }
    const pid = await lockPid(dir)
    if (pid !== process.pid && (await holderAlive(dir, pid))) return false
    const stale = !Number.isInteger(pid) || pid <= 0
    if (stale && info && Date.now() - info.mtimeMs < 2000) return false
    return replaceLockDir(dir, stale ? null : pid)
  }
  if (lockStampHook) await lockStampHook()
  return stampLockPid(dir)
}

export async function releaseRootLock(root: string): Promise<void> {
  const depth = lockDepth.get(root) ?? 0
  if (depth > 1) {
    lockDepth.set(root, depth - 1)
    return
  }
  lockDepth.delete(root)
  beats.get(root)?.()
  beats.delete(root)
  const dir = join(root, '.metis', 'root.lock')
  try {
    if ((await lockPid(dir)) !== process.pid) return
    await removeLockDir(dir)
  } catch (err) {
    if (isVaultEscape(err)) return
    throw err
  }
}

const CLOUD_ROOT = /OneDrive|CloudStorage/i
const SYNC_PARTIAL = /(^~\$)|\.tmp$|conflicted copy/i

/** True when this folder looks cloud-backed and a recent partial is still in it. */
export async function cloudSyncActive(root: string): Promise<boolean> {
  return allowRoots([root], () => cloudPartialActive(root))
}

async function cloudPartialActive(root: string): Promise<boolean> {
  if (!CLOUD_ROOT.test(root)) return false
  const now = Date.now()
  for (const file of await listFiles(root)) {
    if (file.rel.startsWith('.metis/')) continue
    const name = file.rel.split('/').pop() ?? file.rel
    if (!SYNC_PARTIAL.test(name)) continue
    const abs = join(root, file.rel)
    await guardBoundary(abs)
    const info = await lstat(abs).catch(() => null)
    if (info?.isSymbolicLink()) continue
    if (info && now - info.mtimeMs < 120000) return true
  }
  return false
}
