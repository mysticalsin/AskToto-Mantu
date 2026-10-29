/**
 * posix trust checks for a pinned stdio executable (CAP-30 F2). A pin proves the bytes at hash time only; this
 * decides whether anyone but the owner or root could have changed or swapped them: owner and write bits of the file,
 * its folder and every folder above, plus an identity snapshot (dev, inode, size, mtime) compared across the hash.
 * The filesystem is injected, so the rules are testable with a fake tree. Nothing here returns a path or a mode.
 */
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'

export interface FileInfo {
  readonly uid: number
  /** st_mode, including the file-type bits. */
  readonly mode: number
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
}

export interface TreeChild {
  readonly name: string
  readonly dir: boolean
}

export type StatFn = (p: string) => Promise<FileInfo> | FileInfo
/** Direct children of a folder. Throws on a symlink or any unreadable entry (refused). */
export type ListChildrenFn = (dir: string) => Promise<readonly TreeChild[]>

const S_IFMT = 0o170000
const S_IFREG = 0o100000
const S_IFDIR = 0o040000
const GROUP_WRITE = 0o020
const WORLD_WRITE = 0o002

/** Most entries read from a node-mode script folder before it is refused as too large to verify. */
export const MAX_TREE_ENTRIES = 2000

const ownerOk = (i: FileInfo, uid: number): boolean => i.uid === 0 || i.uid === uid
const isReg = (i: FileInfo): boolean => (i.mode & S_IFMT) === S_IFREG
const isDir = (i: FileInfo): boolean => (i.mode & S_IFMT) === S_IFDIR
/** Owned by the user or root and not group/world-writable. */
const strict = (i: FileInfo, uid: number): boolean => ownerOk(i, uid) && (i.mode & (GROUP_WRITE | WORLD_WRITE)) === 0
/** A folder above the file: never world-writable; group-writable only when root owns it (the admin group). */
const above = (i: FileInfo, uid: number): boolean =>
  isDir(i) && ownerOk(i, uid) && (i.mode & WORLD_WRITE) === 0 && ((i.mode & GROUP_WRITE) === 0 || i.uid === 0)

export const defaultUid = (): number => (typeof process.getuid === 'function' ? process.getuid() : -1)

export const defaultStat: StatFn = async (p) => {
  const s = await lstat(p)
  return { uid: s.uid, mode: s.mode, dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs }
}

export const defaultListChildren: ListChildrenFn = async (dir) => {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries.map((e) => {
    if (e.isSymbolicLink()) throw new Error('symlink in script tree')
    if (!e.isDirectory() && !e.isFile()) throw new Error('special file in script tree')
    return { name: e.name, dir: e.isDirectory() }
  })
}

async function chainAbove(start: string, stat: StatFn, uid: number): Promise<boolean> {
  let d = start
  for (;;) {
    if (!above(await stat(d), uid)) return false
    const up = path.posix.dirname(d)
    if (up === d) return true
    d = up
  }
}

/**
 * The file must be regular and strict, its folder strict, every folder above `above`. Returns the file's identity
 * snapshot, or null (untrusted, or any stat error: fail closed).
 */
export async function pinnedFileTrust(file: string, stat: StatFn, uid: number): Promise<FileInfo | null> {
  try {
    const f = await stat(file)
    if (!isReg(f) || !strict(f, uid)) return null
    const dir = path.posix.dirname(file)
    const d = await stat(dir)
    if (!isDir(d) || !strict(d, uid)) return null
    const up = path.posix.dirname(dir)
    if (up !== dir && !(await chainAbove(up, stat, uid))) return null
    return f
  } catch {
    return null
  }
}

/** The app-owned managed Node: regular file and its folder chain `above`-trusted (an app bundle may be admin-group owned). */
export async function systemFileTrust(file: string, stat: StatFn, uid: number): Promise<boolean> {
  try {
    const f = await stat(file)
    if (!isReg(f) || !ownerOk(f, uid) || (f.mode & WORLD_WRITE) !== 0) return false
    if ((f.mode & GROUP_WRITE) !== 0 && f.uid !== 0) return false
    return await chainAbove(path.posix.dirname(file), stat, uid)
  } catch {
    return false
  }
}

export const sameIdentity = (a: FileInfo, b: FileInfo): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs

/** Every file and folder under `root` (breadth first), or null when unreadable, a symlink, or over the cap. */
export async function collectTree(
  root: string,
  list: ListChildrenFn,
  join: (a: string, b: string) => string
): Promise<Array<{ path: string; dir: boolean }> | null> {
  const out: Array<{ path: string; dir: boolean }> = []
  const queue = [root]
  try {
    while (queue.length > 0) {
      const dir = queue.shift()!
      for (const child of await list(dir)) {
        const p = join(dir, child.name)
        out.push({ path: p, dir: child.dir })
        if (out.length > MAX_TREE_ENTRIES) return null
        if (child.dir) queue.push(p)
      }
    }
  } catch {
    return null
  }
  return out
}

/** posix: every entry (and its owner) in the script tree is strict. */
export async function entriesTrusted(
  entries: ReadonlyArray<{ path: string }>,
  stat: StatFn,
  uid: number
): Promise<boolean> {
  try {
    const infos = await Promise.all(entries.map((e) => stat(e.path)))
    return infos.every((i) => strict(i, uid))
  } catch {
    return false
  }
}
