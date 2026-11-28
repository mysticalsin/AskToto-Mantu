import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFile, copyFile, cp, lstat, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, win32 } from 'node:path'

const ESCAPE = 'vault-escape'
const boundaries = new AsyncLocalStorage<string[]>()

export class VaultEscape extends Error {
  constructor() {
    super(ESCAPE)
    this.name = 'VaultEscape'
  }
}

export function isVaultEscape(err: unknown): boolean {
  return err instanceof VaultEscape || (err instanceof Error && err.message === ESCAPE)
}

/**
 * True when candidate is rootReal or a path inside it.
 * Windows paths use win32 rules so a sibling such as C:\\vault-evil does not pass.
 */
export function staysInside(rootReal: string, candidate: string): boolean {
  const win = /^[A-Za-z]:[\\/]/.test(rootReal) || rootReal.startsWith('\\\\')
  const path = win ? win32 : posix
  const rel = path.relative(rootReal, candidate)
  if (rel === '') return true
  if (path.isAbsolute(rel)) return false
  return !rel.split(/[/\\]/).includes('..')
}

/** A symlink, or a Windows junction. lstat reports both as symbolic links. */
function isLink(info: { isSymbolicLink(): boolean }): boolean {
  return info.isSymbolicLink()
}

/** True for a symlink, a junction, or a directory whose real path leaves rootReal. */
export async function entryEscapes(
  rootReal: string,
  abs: string,
  info: { isSymbolicLink(): boolean; isDirectory(): boolean }
): Promise<boolean> {
  if (isLink(info)) return true
  if (!info.isDirectory()) return false
  try {
    return !staysInside(rootReal, await realpath(abs))
  } catch {
    return true
  }
}

export function allowRoots<T>(roots: string[], fn: () => Promise<T>): Promise<T> {
  const parent = boundaries.getStore() ?? []
  return boundaries.run([...parent, ...roots], fn)
}

/** True when target is one of the roots the caller allowed, not a folder inside them. */
export function isBoundaryRoot(target: string): boolean {
  const roots = boundaries.getStore()
  if (!roots || roots.length === 0) return false
  const abs = resolve(target)
  return roots.some((root) => resolve(root) === abs)
}

export async function guardBoundary(target: string): Promise<void> {
  const roots = boundaries.getStore()
  if (!roots || roots.length === 0) return
  let blocked = false
  for (const root of roots) {
    try {
      await assertInside(root, target)
      return
    } catch (err) {
      if (!isVaultEscape(err)) throw err
      blocked = true
    }
  }
  if (blocked) throw new VaultEscape()
}

/**
 * A root that does not exist yet is judged from its lexical name.
 * A symlink on the way is resolved, and the target must stay under that future root.
 */
async function missingRootStays(root: string, target: string): Promise<void> {
  const lexicalRoot = resolve(root)
  const lexicalTarget = resolve(target)
  if (escapes(relative(lexicalRoot, lexicalTarget))) throw new VaultEscape()
  const missing: string[] = []
  let current = lexicalRoot
  for (;;) {
    let info
    try {
      info = await lstat(current)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') throw new VaultEscape()
      const parent = dirname(current)
      if (parent === current) throw new VaultEscape()
      const base = basename(current)
      if (base === '' || base === '.' || base === '..') throw new VaultEscape()
      missing.push(base)
      current = parent
      continue
    }
    if (!isLink(info)) return
    const real = await realpath(current).catch(() => '')
    if (!real) throw new VaultEscape()
    const targetRel = relative(current, lexicalTarget)
    if (escapes(targetRel)) throw new VaultEscape()
    const futureRoot = [...missing].reverse().reduce((dir, seg) => join(dir, seg), real)
    const futureTarget = targetRel === '' ? real : join(real, targetRel)
    if (!staysInside(futureRoot, futureTarget)) throw new VaultEscape()
    return
  }
}

function escapes(rel: string): boolean {
  if (rel === '') return false
  if (isAbsolute(rel)) return true
  return rel.split(/[/\\]/).includes('..')
}

/**
 * Resolved target must stay under resolved root. A missing leaf is allowed when its parent is inside.
 * A root that does not exist yet is judged lexically, so the first page can create it.
 */
export async function assertInside(root: string, target: string): Promise<void> {
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw new VaultEscape()
    await missingRootStays(root, target)
    return
  }
  const abs = resolve(target)
  let rel = relative(resolve(root), abs)
  if (escapes(rel)) rel = relative(rootReal, abs)
  if (rel === '') return
  if (escapes(rel)) throw new VaultEscape()
  const parts = rel.split(/[/\\]/).filter((seg) => seg.length > 0)
  let current = rootReal
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i] ?? ''
    if (seg === '.' || seg === '..') throw new VaultEscape()
    const next = join(current, seg)
    let info
    try {
      info = await lstat(next)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        const parentReal = await realpath(current).catch(() => '')
        if (!parentReal || !staysInside(rootReal, parentReal)) throw new VaultEscape()
        for (const rest of parts.slice(i)) {
          if (rest === '' || rest === '.' || rest === '..') throw new VaultEscape()
        }
        return
      }
      if (code === 'ENOTDIR' || code === 'ELOOP') throw new VaultEscape()
      throw err
    }
    if (isLink(info)) throw new VaultEscape()
    if (info.isDirectory()) {
      const real = await realpath(next).catch(() => '')
      if (!real || !staysInside(rootReal, real)) throw new VaultEscape()
    }
    current = next
  }
  const finalReal = await realpath(current).catch(() => '')
  if (!finalReal || !staysInside(rootReal, finalReal)) throw new VaultEscape()
}

/** Walks root without following a symlink or junction. */
export async function vaultHasLink(root: string): Promise<boolean> {
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return false
    return true
  }
  const pending = [rootReal]
  const seen = new Set<string>()
  while (pending.length > 0) {
    const dir = pending.pop()
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      return true
    }
    for (const name of names) {
      const abs = join(dir, name)
      let info
      try {
        info = await lstat(abs)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'ENOENT') continue
        return true
      }
      if (await entryEscapes(rootReal, abs, info)) return true
      if (info.isDirectory()) pending.push(abs)
    }
  }
  return false
}

/** missing, a symlink or junction, a real directory, or some other entry. */
export async function pathKind(path: string): Promise<'missing' | 'link' | 'dir' | 'other'> {
  try {
    const info = await lstat(path)
    if (isLink(info)) return 'link'
    if (!info.isDirectory()) return 'other'
    const real = await realpath(path)
    const parentReal = await realpath(dirname(path))
    if (real !== join(parentReal, basename(path))) return 'link'
    return 'dir'
  } catch {
    return 'missing'
  }
}

export async function copyTreeUnfollowed(from: string, to: string): Promise<void> {
  await guardBoundary(from)
  const name = basename(to)
  if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new VaultEscape()
  }
  if ((await pathKind(to)) === 'link') throw new VaultEscape()
  const info = await lstat(from)
  let source = from
  // The configured vault may itself be a link. Copy that real tree. An inner link is not a boundary.
  if (info.isSymbolicLink()) {
    if (!isBoundaryRoot(from)) throw new VaultEscape()
    source = await realpath(from)
  }
  await cp(source, to, { recursive: true, dereference: false, verbatimSymlinks: true })
}

export async function readBounded(path: string): Promise<Buffer> {
  await guardBoundary(path)
  const info = await lstat(path)
  if (isLink(info)) throw new VaultEscape()
  return readFile(path)
}

export async function removeBounded(path: string): Promise<void> {
  await guardBoundary(path)
  let info
  try {
    info = await lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  if (isLink(info)) throw new VaultEscape()
  await rm(path, { force: true })
}

export async function mkdirBounded(path: string): Promise<void> {
  await guardBoundary(path)
  await mkdir(path, { recursive: true })
}

export async function copyBounded(from: string, to: string): Promise<void> {
  await guardBoundary(from)
  await guardBoundary(to)
  const source = await lstat(from)
  if (isLink(source)) throw new VaultEscape()
  if ((await pathKind(to)) === 'link') throw new VaultEscape()
  await copyFile(from, to)
}

/** Appends to a regular file. A symlink leaf is refused, so the write cannot follow it. */
export async function appendBounded(path: string, text: string): Promise<void> {
  await guardBoundary(path)
  let info: { isSymbolicLink(): boolean } | null
  try {
    info = await lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    info = null
  }
  if (info && isLink(info)) throw new VaultEscape()
  await appendFile(path, text)
}
