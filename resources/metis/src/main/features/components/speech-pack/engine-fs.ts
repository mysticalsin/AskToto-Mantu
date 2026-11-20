/**
 * engine-fs.ts: speech-pack directories, activation markers and aside restores.
 * Moved unchanged from engine.ts. Callers pass the same authorization callbacks the factory closed over.
 */
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SpeechPackError } from './errors'
import { pathExists as exists, sha256File, sizeOf } from './download'
import { componentManifestIdentity } from './resolver'
import type { SpeechPackComponent } from './manifest'
import { authorizePriorPackRestore, priorPackRestoreStillCurrent } from './activation-authority'
import {
  hasUnsafeSpeechPackMarkerVersion,
  parseSpeechPackActivationMarker,
  type SpeechPackActivationMarker,
  type SpeechPackMarkerSnapshot
} from './marker'
import type { ActivationStep, SpeechPackEngineOptions } from './engine-types'

const MAX_MARKER_BYTES = 4096

export function createEngineFilesystem(deps: {
  rootDir: string
  assertActivationAuthorized: (component: SpeechPackComponent, signal: AbortSignal) => Promise<void>
  assertAuthorized: (component: SpeechPackComponent, signal: AbortSignal) => void
  activationStep: (step: ActivationStep) => Promise<void>
  authorizeRollback: SpeechPackEngineOptions['authorizeRollback']
  authorizeRollbackCurrent: SpeechPackEngineOptions['authorizeRollbackCurrent']
}) {
  const { rootDir } = deps
  const stagingDir = (c: SpeechPackComponent): string => join(rootDir, '.staging', c.id, c.version)
  const workDir = (c: SpeechPackComponent): string => join(rootDir, '.staging', c.id, 'work')
  const finalDir = (c: SpeechPackComponent): string => join(rootDir, c.id, c.version)
  const markerPath = (c: SpeechPackComponent): string => join(rootDir, c.id, 'active.json')
  const fileAt = (dir: string, path: string): string => join(dir, ...path.split('/'))
  async function dirVerified(c: SpeechPackComponent, dir: string): Promise<boolean> {
    if (
      !(await lstat(dir).then(
        (item) => item.isDirectory(),
        () => false
      ))
    )
      return false
    for (const file of c.files) {
      const path = fileAt(dir, file.path)
      if (!(await filePathIsRegular(dir, file.path))) return false
      if ((await sizeOf(path)) !== file.bytes || (await sha256File(path)) !== file.sha256) return false
    }
    return true
  }

  async function filePathIsRegular(dir: string, relativePath: string): Promise<boolean> {
    let current = dir
    const parts = relativePath.split('/')
    for (let index = 0; index < parts.length; index++) {
      current = join(current, parts[index])
      try {
        const item = await lstat(current)
        if (item.isSymbolicLink()) return false
        if (index === parts.length - 1) {
          if (!item.isFile() || item.nlink !== 1) return false
        } else if (!item.isDirectory()) return false
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
        throw error
      }
    }
    return true
  }

  async function writeMarker(c: SpeechPackComponent, signal: AbortSignal): Promise<void> {
    await deps.assertActivationAuthorized(c, signal)
    const marker: SpeechPackActivationMarker = {
      schema: 2,
      component: c.id,
      version: c.version,
      manifestIdentity: componentManifestIdentity(c)
    }
    await mkdir(dirname(markerPath(c)), { recursive: true })
    await writeFile(`${markerPath(c)}.tmp`, JSON.stringify(marker))
    await deps.activationStep('marker-tmp-written')
    await deps.assertActivationAuthorized(c, signal)
    deps.assertAuthorized(c, signal)
    await rename(`${markerPath(c)}.tmp`, markerPath(c))
    await deps.activationStep('marker-written')
  }

  async function readMarkerSnapshot(
    c: SpeechPackComponent,
    discardUnsafeVersion = false
  ): Promise<SpeechPackMarkerSnapshot | null> {
    try {
      const componentDir = await lstat(join(rootDir, c.id))
      if (!componentDir.isDirectory()) return null
      const markerFile = markerPath(c)
      const markerStat = await lstat(markerFile)
      if (!markerStat.isFile() || markerStat.nlink !== 1 || markerStat.size > MAX_MARKER_BYTES) return null
      const handle = await open(markerFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      let bytes: Buffer
      try {
        const opened = await handle.stat()
        if (
          !opened.isFile() ||
          opened.nlink !== 1 ||
          opened.size > MAX_MARKER_BYTES ||
          opened.dev !== markerStat.dev ||
          opened.ino !== markerStat.ino
        )
          return null
        bytes = await handle.readFile()
      } finally {
        await handle.close()
      }
      const marker = parseSpeechPackActivationMarker(bytes, c.id)
      if (!marker) {
        // Initialization may invalidate this owned receipt, but never follows its unsafe version path.
        if (discardUnsafeVersion && hasUnsafeSpeechPackMarkerVersion(bytes, c.id)) await rm(markerFile, { force: true })
        return null
      }
      const versionDir = await lstat(join(rootDir, c.id, marker.version))
      if (!versionDir.isDirectory()) return null
      return { marker, bytes }
    } catch {
      return null
    }
  }

  async function hasMarker(c: SpeechPackComponent): Promise<boolean> {
    const marker = (await readMarkerSnapshot(c))?.marker
    return marker?.version === c.version && marker.manifestIdentity === componentManifestIdentity(c)
  }

  async function restoreMarkerSnapshot(
    c: SpeechPackComponent,
    snapshot: SpeechPackMarkerSnapshot,
    transaction: symbol
  ): Promise<boolean> {
    try {
      const componentDir = await lstat(join(rootDir, c.id))
      if (!componentDir.isDirectory()) return false
      const versionDir = await lstat(join(rootDir, c.id, snapshot.marker.version))
      if (!versionDir.isDirectory()) return false
      const markerFile = markerPath(c)
      const temp = `${markerFile}.restore.tmp`
      await writeFile(temp, snapshot.bytes)
      if (
        !(await authorizePriorPackRestore(
          c.id,
          snapshot.marker,
          deps.authorizeRollback,
          deps.authorizeRollbackCurrent,
          transaction
        ))
      )
        return false
      if (!priorPackRestoreStillCurrent(c.id, snapshot.marker, deps.authorizeRollbackCurrent, transaction)) return false
      await rename(temp, markerFile)
      return true
    } catch {
      return false
    }
  }

  /** Pack directories renamed aside by an activation that did not get to delete them. */
  async function removeAsideDirs(c: SpeechPackComponent): Promise<void> {
    let names: string[] = []
    try {
      names = await readdir(join(rootDir, c.id))
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith(`${c.version}.old-`)) await rm(join(rootDir, c.id, name), { recursive: true, force: true })
    }
  }

  async function verifiedAsideDirs(c: SpeechPackComponent): Promise<string[]> {
    let names: string[] = []
    try {
      names = await readdir(join(rootDir, c.id))
    } catch {
      return []
    }
    const candidates = names
      .filter((name) => name.startsWith(`${c.version}.old-`))
      .sort((a, b) => Number(b.slice(`${c.version}.old-`.length)) - Number(a.slice(`${c.version}.old-`.length)))
    const verified: string[] = []
    for (const name of candidates) {
      const path = join(rootDir, c.id, name)
      if (await dirVerified(c, path)) verified.push(path)
    }
    return verified
  }

  /** Restore the latest complete old directory after a kill or a cancel during activation. */
  async function restoreAside(
    c: SpeechPackComponent,
    previousMarker: SpeechPackMarkerSnapshot | null,
    transaction: symbol
  ): Promise<boolean> {
    const candidates = await verifiedAsideDirs(c)
    if (candidates.length === 0) return false
    const dest = finalDir(c)
    if (await exists(dest)) return false
    if (
      !(await authorizePriorPackRestore(
        c.id,
        previousMarker?.marker ?? null,
        deps.authorizeRollback,
        deps.authorizeRollbackCurrent,
        transaction
      ))
    )
      return false
    if (!priorPackRestoreStillCurrent(c.id, previousMarker?.marker ?? null, deps.authorizeRollbackCurrent, transaction))
      return false
    await rename(candidates[0], dest)
    return true
  }

  async function ensureOwnedDirectory(path: string, create: boolean): Promise<void> {
    if (create) {
      try {
        await mkdir(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const item = await lstat(path)
    if (!item.isDirectory() || item.isSymbolicLink()) throw new SpeechPackError('tamper', 'pack directory is unsafe')
  }

  async function assertExistingOwnedPaths(c: SpeechPackComponent): Promise<void> {
    const paths = [
      rootDir,
      join(rootDir, '.staging'),
      join(rootDir, '.staging', c.id),
      join(rootDir, c.id),
      stagingDir(c),
      workDir(c),
      finalDir(c)
    ]
    for (const path of paths) {
      try {
        const item = await lstat(path)
        if (!item.isDirectory() || item.isSymbolicLink())
          throw new SpeechPackError('tamper', 'pack directory is unsafe')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    }
  }

  async function prepareComponentPaths(c: SpeechPackComponent): Promise<void> {
    await ensureOwnedDirectory(rootDir, true)
    await ensureOwnedDirectory(join(rootDir, '.staging'), true)
    await ensureOwnedDirectory(join(rootDir, '.staging', c.id), true)
    await ensureOwnedDirectory(join(rootDir, c.id), true)
    await ensureOwnedDirectory(stagingDir(c), true)
    await ensureOwnedDirectory(workDir(c), true)
  }

  return {
    stagingDir,
    workDir,
    finalDir,
    markerPath,
    fileAt,
    dirVerified,
    filePathIsRegular,
    writeMarker,
    readMarkerSnapshot,
    hasMarker,
    restoreMarkerSnapshot,
    removeAsideDirs,
    verifiedAsideDirs,
    restoreAside,
    ensureOwnedDirectory,
    assertExistingOwnedPaths,
    prepareComponentPaths
  }
}

export type EngineFilesystem = ReturnType<typeof createEngineFilesystem>
