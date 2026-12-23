/**
 * PyAnnote 3.0 speaker segmentation model resolution and on-demand provisioning (5.99 MB ONNX).
 *
 * Works identically on macOS and Windows with zero external `tar`/`bzip2` tools: downloads the
 * pinned k2-fsa `sherpa-onnx-pyannote-segmentation-3-0.tar.bz2` archive via Electron `net.fetch`,
 * verifies exact archive byte length + SHA-256, extracts `model.onnx` in-process via
 * `scripts/tar-bz2-extract.mjs`, verifies the extracted ONNX byte length + SHA-256, and atomically
 * renames it into `<userData>/models/speaker/segmentation.onnx`.
 */
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync
} from 'node:fs'
import { rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, net } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { extractTarBz2Windows } from '../../scripts/tar-bz2-extract.mjs'
import { mainLog } from './logger'
import * as storeMod from './store'
import { renameWhenFree, renameWhenFreeSync } from './infra/storage/durable-write'

export const SEGMENTATION_MODEL_URL =
  'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.onnx'
export const SEGMENTATION_ARCHIVE_URL = SEGMENTATION_MODEL_URL
export const SEGMENTATION_ARCHIVE_BYTES = 6958444
export const SEGMENTATION_ARCHIVE_SHA256 = '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488'
export const SEGMENTATION_MODEL_BYTES = 5992913
export const SEGMENTATION_MODEL_SHA256 = '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079'
export const SEGMENTATION_DISK_HEADROOM_BYTES = 64 * 1024 * 1024

const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const MAX_REDIRECTS = 8

export type EnsureSegmentationModelResult =
  | { ok: true; path: string; source: 'bundled' | 'cached' | 'downloaded' }
  | { ok: false; reason: 'cloud-only' | 'disk-space' | 'network' | 'verify' | 'io'; error: string }

export interface EnsureSegmentationModelDeps {
  bundledPath?: string
  destPath?: string
  url?: string
  expectedArchiveBytes?: number
  expectedArchiveSha256?: string
  expectedModelBytes?: number
  expectedModelSha256?: string
  headroomBytes?: number
  isCloudOnly?: () => boolean
  fetchImpl?: typeof net.fetch
  extractImpl?: (archivePath: string, destDir: string) => void
  statfsImpl?: (path: string) => { bavail: number; bsize: number }
}

let inFlight: Promise<EnsureSegmentationModelResult> | null = null

function findRepoRoot(startDir: string): string {
  let dir = startDir
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return startDir
}

export function bundledSegmentationModelPath(): string {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'models')
    : join(findRepoRoot(__dirname), 'resources', 'models')
  return join(base, 'speaker', 'segmentation.onnx')
}

export function userDataSegmentationModelPath(): string {
  return join(app.getPath('userData'), 'models', 'speaker', 'segmentation.onnx')
}

/** Resolve PyAnnote 3.0 segmentation ONNX: bundled resources first, then per-user cache. */
export function resolveSegmentationModelPath(
  bundled: string = bundledSegmentationModelPath(),
  userDataPath: string = userDataSegmentationModelPath()
): string {
  if (existsSync(bundled)) return bundled
  if (existsSync(userDataPath)) return userDataPath
  return bundled
}

function sha256OfFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function fileMatchesPinned(filePath: string, expectedBytes: number, expectedSha256: string): Promise<boolean> {
  try {
    if (statSync(filePath).size !== expectedBytes) return false
    const actual = await sha256OfFile(filePath)
    return actual.toLowerCase() === expectedSha256.toLowerCase()
  } catch {
    return false
  }
}

function defaultIsCloudOnly(): boolean {
  try {
    return isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings()))
  } catch {
    return false
  }
}

function hasEnoughDiskSpace(
  dir: string,
  requiredBytes: number,
  statfsImpl: (path: string) => { bavail: number; bsize: number } = statfsSync
): boolean {
  try {
    const stats = statfsImpl(dir)
    const avail = Number(stats.bavail) * Number(stats.bsize)
    return !Number.isFinite(avail) || avail >= requiredBytes
  } catch {
    return true
  }
}

function safeUnlink(target: string): void {
  try {
    rmSync(target, { recursive: true, force: true })
  } catch {
    /* ignore cleanup failure */
  }
}

async function fetchFollowingRedirects(
  url: string,
  signal: AbortSignal,
  fetchImpl: typeof net.fetch
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(current, { signal })
    if (res.status < 300 || res.status >= 400) return res
    const loc = res.headers.get('location')
    if (!loc) return res
    const next = new URL(loc, current)
    if (next.protocol !== 'https:') throw new Error('Refusing non-HTTPS redirect for speaker segmentation model.')
    current = next.toString()
  }
  throw new Error('Too many redirects while downloading speaker segmentation model.')
}

async function downloadToFile(url: string, dest: string, fetchImpl: typeof net.fetch): Promise<void> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | null = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const resetTimer = (ms: number): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), ms)
  }
  try {
    const response = await fetchFollowingRedirects(url, controller.signal, fetchImpl)
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status} downloading speaker segmentation model`)
    }
    resetTimer(IDLE_TIMEOUT_MS)
    const reader = response.body.getReader()
    const out = createWriteStream(dest)
    const nodeStream = new Readable({
      async read() {
        try {
          const { done, value } = await reader.read()
          resetTimer(IDLE_TIMEOUT_MS)
          if (done) this.push(null)
          else this.push(Buffer.from(value))
        } catch (err) {
          this.destroy(err instanceof Error ? err : new Error(String(err)))
        }
      }
    })
    await pipeline(nodeStream, out)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function ensureOnce(deps: EnsureSegmentationModelDeps): Promise<EnsureSegmentationModelResult> {
  const bundled = deps.bundledPath ?? bundledSegmentationModelPath()
  const dest = deps.destPath ?? userDataSegmentationModelPath()
  const url = deps.url ?? SEGMENTATION_MODEL_URL
  const isTarBz2 = /\.tar\.bz2(?:$|\?)/i.test(url)
  const expectedArchiveBytes = deps.expectedArchiveBytes ?? SEGMENTATION_ARCHIVE_BYTES
  const expectedArchiveSha256 = deps.expectedArchiveSha256 ?? SEGMENTATION_ARCHIVE_SHA256
  const expectedModelBytes = deps.expectedModelBytes ?? SEGMENTATION_MODEL_BYTES
  const expectedModelSha256 = deps.expectedModelSha256 ?? SEGMENTATION_MODEL_SHA256
  const headroomBytes = deps.headroomBytes ?? SEGMENTATION_DISK_HEADROOM_BYTES
  const isCloudOnly = deps.isCloudOnly ?? defaultIsCloudOnly
  const extractImpl = deps.extractImpl ?? extractTarBz2Windows

  if (existsSync(bundled) && (await fileMatchesPinned(bundled, expectedModelBytes, expectedModelSha256))) {
    return { ok: true, path: bundled, source: 'bundled' }
  }
  if (existsSync(dest) && (await fileMatchesPinned(dest, expectedModelBytes, expectedModelSha256))) {
    return { ok: true, path: dest, source: 'cached' }
  }
  if (isCloudOnly()) {
    return { ok: false, reason: 'cloud-only', error: 'Cloud-only profile disables local model downloads.' }
  }

  const destDir = dirname(dest)
  try {
    mkdirSync(destDir, { recursive: true })
  } catch (err) {
    return { ok: false, reason: 'io', error: err instanceof Error ? err.message : String(err) }
  }

  const neededBytes = (isTarBz2 ? expectedArchiveBytes : 0) + expectedModelBytes + headroomBytes
  if (!hasEnoughDiskSpace(destDir, neededBytes, deps.statfsImpl)) {
    return { ok: false, reason: 'disk-space', error: 'Not enough free disk space for speaker segmentation model.' }
  }

  const archivePartial = `${dest}.tar.bz2.partial`
  const extractDir = `${dest}.extract`
  const modelPartial = `${dest}.partial`
  safeUnlink(archivePartial)
  safeUnlink(extractDir)
  safeUnlink(modelPartial)

  const fetchImpl = deps.fetchImpl ?? (net && typeof net.fetch === 'function' ? net.fetch.bind(net) : fetch)
  if (!isTarBz2) {
    try {
      await downloadToFile(url, modelPartial, fetchImpl)
    } catch (err) {
      safeUnlink(modelPartial)
      return { ok: false, reason: 'network', error: err instanceof Error ? err.message : String(err) }
    }
    try {
      const modelOk = await fileMatchesPinned(modelPartial, expectedModelBytes, expectedModelSha256)
      if (!modelOk) {
        safeUnlink(modelPartial)
        return { ok: false, reason: 'verify', error: 'PyAnnote model.onnx failed SHA-256 verification.' }
      }
      await renameWhenFree(modelPartial, dest)
      mainLog.info('[speaker-segmentation] PyAnnote 3.0 segmentation model ready at', dest)
      return { ok: true, path: dest, source: 'downloaded' }
    } catch (err) {
      safeUnlink(modelPartial)
      return { ok: false, reason: 'io', error: err instanceof Error ? err.message : String(err) }
    }
  }

  try {
    await downloadToFile(url, archivePartial, fetchImpl)
  } catch (err) {
    safeUnlink(archivePartial)
    return { ok: false, reason: 'network', error: err instanceof Error ? err.message : String(err) }
  }

  try {
    const archiveOk = await fileMatchesPinned(archivePartial, expectedArchiveBytes, expectedArchiveSha256)
    if (!archiveOk) {
      safeUnlink(archivePartial)
      return { ok: false, reason: 'verify', error: 'PyAnnote segmentation archive failed SHA-256 verification.' }
    }
    mkdirSync(extractDir, { recursive: true })
    extractImpl(archivePartial, extractDir)
    safeUnlink(archivePartial)

    const extracted = join(extractDir, 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx')
    const direct = join(extractDir, 'model.onnx')
    const candidate = existsSync(extracted) ? extracted : existsSync(direct) ? direct : ''
    if (!candidate) {
      safeUnlink(extractDir)
      return { ok: false, reason: 'verify', error: 'Extracted PyAnnote archive did not contain model.onnx.' }
    }
    const modelOk = await fileMatchesPinned(candidate, expectedModelBytes, expectedModelSha256)
    if (!modelOk) {
      safeUnlink(extractDir)
      return { ok: false, reason: 'verify', error: 'Extracted PyAnnote model.onnx failed SHA-256 verification.' }
    }
    renameSync(candidate, modelPartial)
    safeUnlink(extractDir)
    renameWhenFreeSync(modelPartial, dest)
    mainLog.info('[speaker-segmentation] PyAnnote 3.0 segmentation model ready at', dest)
    return { ok: true, path: dest, source: 'downloaded' }
  } catch (err) {
    safeUnlink(archivePartial)
    safeUnlink(extractDir)
    safeUnlink(modelPartial)
    return { ok: false, reason: 'io', error: err instanceof Error ? err.message : String(err) }
  }
}

export function ensureSegmentationModel(
  deps: EnsureSegmentationModelDeps = {}
): Promise<EnsureSegmentationModelResult> {
  if (Object.keys(deps).length > 0) return ensureOnce(deps)
  if (!inFlight) {
    inFlight = ensureOnce({}).finally(() => {
      inFlight = null
    })
  }
  return inFlight
}
