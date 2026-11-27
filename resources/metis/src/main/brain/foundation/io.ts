import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const held = new AsyncLocalStorage<Set<string>>()
const tails = new Map<string, Promise<void>>()
const lockDepth = new Map<string, number>()
let replaceStageHook: (() => void) | null = null

/** Test seam: runs after a rewrite is synced and before it replaces the page. */
export function setReplaceStageHook(hook: (() => void) | null): void {
  replaceStageHook = hook
}

/** Serializes writers for one brain. Re-enters when a write calls health on the same root. */
export function withRootLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const current = held.getStore()
  if (current?.has(root)) return fn()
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
        return await fn()
      } finally {
        release()
      }
    })
  )
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function writeText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

export interface ListedFile {
  rel: string
  bytes: number
}

/** Every regular file under root, relative paths using forward slashes. */
export async function listFiles(root: string): Promise<ListedFile[]> {
  const out: ListedFile[] = []
  async function walk(dir: string, prefix: string): Promise<void> {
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
        info = await stat(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) await walk(abs, rel)
      else if (info.isFile()) out.push({ rel, bytes: info.size })
    }
  }
  await walk(root, '')
  return out
}

export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/** Null when the file is missing or not valid UTF-8, so a rewrite cannot replace bytes. */
export async function losslessText(path: string): Promise<string | null> {
  try {
    const raw = await readFile(path)
    const text = raw.toString('utf8')
    return Buffer.from(text, 'utf8').equals(raw) ? text : null
  } catch {
    return null
  }
}

export async function sameBytes(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([readFile(a), readFile(b)])
    return left.length === right.length && left.equals(right)
  } catch {
    return false
  }
}

/** Creates a new file, syncs it, and reads it back. Fails if the path already exists. */
export async function writeNewVerified(path: string, text: string): Promise<void> {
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
  await mkdir(dirname(partial), { recursive: true })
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
  await mkdir(dirname(to), { recursive: true })
  if (await exists(to)) {
    if (await sameBytes(from, to)) {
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

export async function moveFile(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  if (await exists(to)) {
    if (await sameBytes(from, to)) {
      await rm(from, { force: true })
      return
    }
    throw new Error('exists')
  }
  try {
    await link(from, to)
    if (!(await sameBytes(from, to))) throw new Error('verify')
    await rm(from)
    return
  } catch (err) {
    if ((err as Error).message === 'verify') throw err
    if (await exists(to)) {
      if (await sameBytes(from, to)) {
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
  await mkdir(dirname(path), { recursive: true })
  const partial = join(dirname(path), `.metis-rewrite-${randomUUID()}`)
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
    await rename(partial, path)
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
  const raw = await readFile(join(dir, 'pid'), 'utf8').catch(() => '')
  return Number(raw.trim())
}

/** Cross-process brain lock. A live other pid blocks; a dead pid is reclaimed. */
export async function claimRootLock(root: string): Promise<boolean> {
  const depth = lockDepth.get(root) ?? 0
  if (depth > 0) {
    lockDepth.set(root, depth + 1)
    return true
  }
  const dir = join(root, '.metis', 'root.lock')
  await mkdir(join(root, '.metis'), { recursive: true })
  const owned = await takeLockDir(dir)
  if (!owned) return false
  lockDepth.set(root, 1)
  return true
}

async function takeLockDir(dir: string): Promise<boolean> {
  try {
    await mkdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    const pid = await lockPid(dir)
    if (pid !== process.pid && pidAlive(pid)) return false
    if (!Number.isInteger(pid) || pid <= 0) {
      const info = await stat(dir).catch(() => null)
      if (info && Date.now() - info.mtimeMs < 2000) return false
    }
    await rm(dir, { recursive: true, force: true })
    try {
      await mkdir(dir)
    } catch {
      return false
    }
  }
  try {
    await writeFile(join(dir, 'pid'), `${process.pid}\n`, { flag: 'wx' })
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
  return true
}

export async function releaseRootLock(root: string): Promise<void> {
  const depth = lockDepth.get(root) ?? 0
  if (depth > 1) {
    lockDepth.set(root, depth - 1)
    return
  }
  lockDepth.delete(root)
  const dir = join(root, '.metis', 'root.lock')
  if ((await lockPid(dir)) !== process.pid) return
  await rm(dir, { recursive: true, force: true })
}

const CLOUD_ROOT = /OneDrive|CloudStorage/i
const SYNC_PARTIAL = /(^~\$)|\.tmp$|conflicted copy/i

/** True when this folder looks cloud-backed and a recent partial is still in it. */
export async function cloudSyncActive(root: string): Promise<boolean> {
  if (!CLOUD_ROOT.test(root)) return false
  const now = Date.now()
  for (const file of await listFiles(root)) {
    if (file.rel.startsWith('.metis/')) continue
    const name = file.rel.split('/').pop() ?? file.rel
    if (!SYNC_PARTIAL.test(name)) continue
    const info = await stat(join(root, file.rel)).catch(() => null)
    if (info && now - info.mtimeMs < 120000) return true
  }
  return false
}
