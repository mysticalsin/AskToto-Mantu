/**
 * engine-install.ts: stage, verify, self-test and activate one speech pack.
 * Moved unchanged from engine.ts. The filesystem helpers and callbacks are the same closures as before.
 */
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { adoptExtracted, createArchiveSink, type ExtractArchive } from './archive'
import {
  downloadVerified,
  nearestExistingPath,
  pathExists,
  reuseVerifiedFiles,
  sha256File,
  sizeOf,
  type DownloadDeps
} from './download'
import { SpeechPackError } from './errors'
import { componentBytes, speechPackFileUrl, type SpeechPackComponent } from './manifest'
import { runPinnedSpeechPackSelfTest } from './self-test'
import {
  authorizePriorPackRestore,
  priorPackRestoreStillCurrent,
  rollbackSpeechPackActivation
} from './activation-authority'
import type { SpeechPackMarkerSnapshot } from './marker'
import type { SpeechPackComponentId } from './manifest'
import type { SpeechPackState } from './state-events'
import { DISK_HEADROOM_BYTES, SimulatedActivationProcessStop, type SpeechPackEngineOptions } from './engine-types'
import type { EngineFilesystem } from './engine-fs'

export function createEngineInstaller(input: {
  fs: EngineFilesystem
  options: SpeechPackEngineOptions
  deps: DownloadDeps
  freeBytes: (path: string) => number | Promise<number>
  fixture: { readonly bytes: number; readonly sha256: string }
  rootDir: string
  set: (id: SpeechPackComponentId, state: SpeechPackState, freshlyVerified?: boolean) => void
  assertAuthorized: (component: SpeechPackComponent, signal: AbortSignal) => void
  assertActivationAuthorized: (component: SpeechPackComponent, signal: AbortSignal) => Promise<void>
  activationStep: (step: import('./engine-types').ActivationStep) => Promise<void>
}) {
  const {
    options,
    deps,
    freeBytes,
    fixture,
    rootDir,
    set,
    assertAuthorized,
    assertActivationAuthorized,
    activationStep
  } = input
  const {
    assertExistingOwnedPaths,
    hasMarker,
    finalDir,
    dirVerified,
    stagingDir,
    workDir,
    verifiedAsideDirs,
    fileAt,
    filePathIsRegular,
    prepareComponentPaths,
    readMarkerSnapshot,
    markerPath,
    restoreMarkerSnapshot,
    restoreAside,
    writeMarker
  } = input.fs
  const exists = pathExists
  async function deactivate(
    c: SpeechPackComponent,
    previousMarker: SpeechPackMarkerSnapshot | null,
    transaction: symbol
  ): Promise<void> {
    await rollbackSpeechPackActivation({
      currentVersion: c.version,
      previousMarker,
      authorize: () =>
        authorizePriorPackRestore(
          c.id,
          previousMarker?.marker ?? null,
          options.authorizeRollback,
          options.authorizeRollbackCurrent,
          transaction
        ),
      stillCurrent: () =>
        priorPackRestoreStillCurrent(
          c.id,
          previousMarker?.marker ?? null,
          options.authorizeRollbackCurrent,
          transaction
        ),
      restoreMarker: () => restoreMarkerSnapshot(c, previousMarker as SpeechPackMarkerSnapshot, transaction),
      removeCurrent: () => rm(finalDir(c), { recursive: true, force: true }),
      restoreAside: () => restoreAside(c, previousMarker, transaction),
      removeMarker: () => rm(markerPath(c), { force: true })
    })
  }

  // --- one install ---
  async function install(
    c: SpeechPackComponent,
    signal: AbortSignal,
    forceRepair: boolean,
    transaction: symbol
  ): Promise<void> {
    await assertExistingOwnedPaths(c)
    if (!forceRepair && (await hasMarker(c)) && (await exists(finalDir(c)))) {
      if (await dirVerified(c, finalDir(c))) {
        set(c.id, { status: 'ready' })
        return
      }
      // The old activated directory remains in place until its verified replacement is ready to swap in.
    }
    const staging = stagingDir(c)
    const work = workDir(c)
    const source = c.source
    const archiveDest = join(work, 'archive.download')
    const reusableDirs = (await exists(finalDir(c))) && (await dirVerified(c, finalDir(c))) ? [finalDir(c)] : []
    reusableDirs.push(...(await verifiedAsideDirs(c)))
    let missing: SpeechPackComponent['files'][number][] = []
    for (const f of c.files) {
      const path = fileAt(staging, f.path)
      if (!(await filePathIsRegular(staging, f.path))) throw new SpeechPackError('tamper', 'staged path is unsafe')
      if ((await sizeOf(path)) !== f.bytes || (await sha256File(path)) !== f.sha256) missing.push(f)
    }

    // Everything below the disk check writes to disk; nothing above it does.
    let bytesTotal = 0
    let required = DISK_HEADROOM_BYTES
    if (reusableDirs.length > 0) required += missing.reduce((total, file) => total + file.bytes, 0)
    if (missing.length > 0) {
      if (source.kind === 'files') {
        if (source.baseUrl === null) throw new SpeechPackError('http', 'source is not pinned')
        bytesTotal = componentBytes(c)
        for (const f of missing) required += Math.max(0, f.bytes - (await sizeOf(`${fileAt(staging, f.path)}.partial`)))
      } else {
        if (source.archive === null) throw new SpeechPackError('http', 'source is not pinned')
        if (!options.extractArchive) throw new SpeechPackError('http', 'no archive extractor available')
        bytesTotal = source.archive.bytes
        const archiveSize = await sizeOf(archiveDest)
        let archiveVerified = false
        if (archiveSize === source.archive.bytes) {
          try {
            archiveVerified = (await sha256File(archiveDest)) === source.archive.sha256
          } catch {
            // A failed read cannot count as trusted space already held for the pinned archive.
          }
        }
        const held = archiveVerified
          ? source.archive.bytes
          : Math.min(source.archive.bytes, await sizeOf(`${archiveDest}.partial`))
        // Download remainder, plus the extraction cap (the archive holds files beyond the pinned ones) while the archive still exists.
        required += Math.max(0, source.archive.bytes - held) + source.extractCapBytes
      }
      const free = await freeBytes(await nearestExistingPath(staging))
      if (free < required) throw new SpeechPackError('disk', 'not enough free disk space', required, free)
    }

    // Preflight above is read-only. Create owned directories only after pins, source and available space pass.
    await prepareComponentPaths(c)

    if (
      reusableDirs.length > 0 &&
      !(await reuseVerifiedFiles({
        candidates: reusableDirs,
        destination: staging,
        files: missing,
        authorize: async () => {
          await assertActivationAuthorized(c, signal)
          return true
        },
        validateCurrent: () => {
          assertAuthorized(c, signal)
          return true
        }
      }))
    )
      throw new SpeechPackError('policy', 'verified pack reuse was interrupted or changed')
    if (reusableDirs.length > 0) {
      missing = []
      for (const file of c.files) {
        const path = fileAt(staging, file.path)
        if (!(await filePathIsRegular(staging, file.path)))
          throw new SpeechPackError('tamper', 'reused staged path is unsafe')
        if ((await sizeOf(path)) !== file.bytes || (await sha256File(path)) !== file.sha256) missing.push(file)
      }
    }

    if (missing.length > 0 && source.kind === 'files') {
      let done = c.files.reduce((n, f) => n + (missing.includes(f) ? 0 : f.bytes), 0)
      for (const file of missing) {
        const url = speechPackFileUrl(c, file) as string
        await downloadVerified(
          {
            url,
            dest: fileAt(staging, file.path),
            bytes: file.bytes,
            sha256: file.sha256,
            signal,
            resumeScope: options.resumeScope,
            trustedRoot: rootDir,
            authorize: () => options.authorizeTransfer?.(c.id) !== false,
            onProgress: (onDisk) => set(c.id, { status: 'downloading', bytesDone: done + onDisk, bytesTotal })
          },
          deps
        )
        done += file.bytes
        set(c.id, { status: 'downloading', bytesDone: done, bytesTotal })
      }
    } else if (missing.length > 0 && source.kind === 'archive' && source.archive) {
      const archive = source.archive
      await downloadVerified(
        {
          url: archive.url,
          dest: archiveDest,
          bytes: archive.bytes,
          sha256: archive.sha256,
          signal,
          resumeScope: options.resumeScope,
          trustedRoot: rootDir,
          authorize: () => options.authorizeTransfer?.(c.id) !== false,
          onProgress: (onDisk) => set(c.id, { status: 'downloading', bytesDone: onDisk, bytesTotal })
        },
        deps
      )
      set(c.id, { status: 'verifying' })
      const extractDir = join(work, 'extract')
      await rm(extractDir, { recursive: true, force: true })
      await mkdir(extractDir, { recursive: true })
      await (options.extractArchive as ExtractArchive)(
        archiveDest,
        createArchiveSink(extractDir, source.extractCapBytes),
        signal
      )
      await adoptExtracted(extractDir, source.entryPrefix, c.files, staging, source.extractCapBytes)
    }
    await rm(work, { recursive: true, force: true })

    set(c.id, { status: 'verifying' })
    for (const file of c.files) {
      const path = fileAt(staging, file.path)
      if (!(await filePathIsRegular(staging, file.path))) throw new SpeechPackError('tamper', 'staged path is unsafe')
      if ((await sizeOf(path)) !== file.bytes || (await sha256File(path)) !== file.sha256) {
        await rm(path, { force: true })
        throw new SpeechPackError('tamper', 'staged file does not match its pin')
      }
    }
    await activationStep('staged-verified')

    // Cancel wins at every step: it is checked again before the self-test and before the activation rename.
    assertAuthorized(c, signal)
    set(c.id, { status: 'self-testing' })
    let decoded = ''
    try {
      decoded = (
        await runPinnedSpeechPackSelfTest({
          componentId: c.id,
          packDir: staging,
          wavPath: options.fixtureWavPath,
          signal,
          fixture,
          selfTest: options.selfTest
        })
      ).trim()
    } catch {
      decoded = ''
    }
    assertAuthorized(c, signal)
    // A verified set that cannot decode the fixture is not a usable pack.
    if (decoded.trim() === '') throw new SpeechPackError('tamper', 'self-test decoded no text')
    await activationStep('self-tested')

    await assertActivationAuthorized(c, signal)
    const dest = finalDir(c)
    const aside = `${dest}.old-${Date.now()}`
    const previousMarker = await readMarkerSnapshot(c)
    let movedAside = false
    let promoted = false
    try {
      await mkdir(dirname(dest), { recursive: true })
      if (!previousMarker) await rm(markerPath(c), { force: true })
      // An existing pack is renamed aside, never deleted first, so the swap has no moment without a whole directory.
      if (await exists(dest)) {
        await assertActivationAuthorized(c, signal)
        assertAuthorized(c, signal)
        await rename(dest, aside)
        movedAside = true
        await activationStep('old-moved-aside')
        await assertActivationAuthorized(c, signal)
      }
      await assertActivationAuthorized(c, signal)
      assertAuthorized(c, signal)
      await rename(staging, dest)
      promoted = true
      await activationStep('renamed')
      await writeMarker(c, signal)
      // Every failure after the first activation rename restores the exact prior marker and complete directory.
      await assertActivationAuthorized(c, signal)
      await activationStep('ready-check')
      await assertActivationAuthorized(c, signal)
      assertAuthorized(c, signal)
      set(c.id, { status: 'ready' }, true)
      // A synchronous ready listener can still cancel; settlement follows only after this check and rollback.
      if (signal.aborted && signal.reason === 'cancel') throw signal.reason
    } catch (error) {
      if (error instanceof SimulatedActivationProcessStop) throw error
      if (movedAside || promoted) await deactivate(c, previousMarker, transaction)
      throw error
    }
  }

  return { install }
}
