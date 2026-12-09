import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { resolve } from 'node:path'

export type SpeechPackBuildProfile = 'full' | 'lean' | 'development'
export type SpeechPackProfileRead = { profile: SpeechPackBuildProfile } | { profile: null; error: 'invalid-profile' }

const PROFILE_FILE = 'speech-pack-profile.json'
const MAX_PROFILE_BYTES = 128
const MAX_PROFILE_BYTES_BIGINT = BigInt(MAX_PROFILE_BYTES)
const RACILY_CLEAN_MS = 2_000

interface CachedProfileEntry {
  dev: bigint
  ino: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  result: SpeechPackProfileRead
}

const profileCache = new Map<string, CachedProfileEntry>()

export function resetSpeechPackProfileCacheForTests(): void {
  profileCache.clear()
}

async function readBounded(handle: Awaited<ReturnType<typeof open>>, maxBytes: number): Promise<Buffer | null> {
  const bytes = Buffer.alloc(maxBytes + 1)
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  if (offset > maxBytes) return null
  return bytes.subarray(0, offset)
}

/**
 * Read only the package-owned profile resource. A runtime setting never selects lean. In development,
 * the caller's explicit `app.isPackaged` fact selects the development path without reading a file.
 * Validated reads on settled files are memoized by inode/size/mtimeNs/ctimeNs to avoid reopening the
 * manifest on every hot-path ASR call, while still failing closed on any filesystem change.
 */
export async function readSpeechPackProfile(
  resourcesRoot: string,
  isPackaged: boolean
): Promise<SpeechPackProfileRead> {
  if (!isPackaged) return { profile: 'development' }
  const path = resolve(resourcesRoot, PROFILE_FILE)
  let stat: Awaited<ReturnType<typeof lstat>>
  try {
    stat = await lstat(path, { bigint: true })
  } catch (error) {
    profileCache.delete(path)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { profile: 'full' }
    return { profile: null, error: 'invalid-profile' }
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > MAX_PROFILE_BYTES_BIGINT) {
    profileCache.delete(path)
    return { profile: null, error: 'invalid-profile' }
  }
  const mtimeMs = Number(stat.mtimeNs / 1_000_000n)
  const ctimeMs = Number(stat.ctimeNs / 1_000_000n)
  const settled = Date.now() - Math.max(mtimeMs, ctimeMs) >= RACILY_CLEAN_MS
  const cached = profileCache.get(path)
  if (
    settled &&
    cached &&
    cached.dev === stat.dev &&
    cached.ino === stat.ino &&
    cached.size === stat.size &&
    cached.mtimeNs === stat.mtimeNs &&
    cached.ctimeNs === stat.ctimeNs
  ) {
    return cached.result
  }
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const opened = await handle.stat({ bigint: true })
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.size > MAX_PROFILE_BYTES_BIGINT ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino
    ) {
      profileCache.delete(path)
      return { profile: null, error: 'invalid-profile' }
    }
    const bytes = await readBounded(handle, MAX_PROFILE_BYTES)
    const afterRead = await handle.stat({ bigint: true })
    const afterPath = await lstat(path, { bigint: true })
    if (
      !bytes ||
      afterRead.dev !== opened.dev ||
      afterRead.ino !== opened.ino ||
      afterRead.size !== opened.size ||
      afterPath.dev !== opened.dev ||
      afterPath.ino !== opened.ino ||
      afterPath.size !== opened.size
    ) {
      profileCache.delete(path)
      return { profile: null, error: 'invalid-profile' }
    }
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      profileCache.delete(path)
      return { profile: null, error: 'invalid-profile' }
    }
    const record = parsed as Record<string, unknown>
    if (Object.keys(record).sort().join(',') !== 'profile,schema' || record.schema !== 1) {
      profileCache.delete(path)
      return { profile: null, error: 'invalid-profile' }
    }
    if (record.profile !== 'full' && record.profile !== 'lean') {
      profileCache.delete(path)
      return { profile: null, error: 'invalid-profile' }
    }
    const result: SpeechPackProfileRead = { profile: record.profile }
    profileCache.set(path, {
      dev: opened.dev,
      ino: opened.ino,
      size: opened.size,
      mtimeNs: opened.mtimeNs,
      ctimeNs: opened.ctimeNs,
      result
    })
    return result
  } catch {
    profileCache.delete(path)
    return { profile: null, error: 'invalid-profile' }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
