import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SEGMENTATION_ARCHIVE_SHA256,
  SEGMENTATION_MODEL_SHA256,
  ensureSegmentationModel
} from './speaker-segmentation-ensure'

const temps: string[] = []
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

describe('ensureSegmentationModel (PyAnnote 3.0 ONNX provisioner)', () => {
  it('pins non-empty 64-hex SHA-256 digests for archive and model', () => {
    expect(SEGMENTATION_ARCHIVE_SHA256).toMatch(/^[0-9a-f]{64}$/)
    expect(SEGMENTATION_MODEL_SHA256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('returns cached when destination file matches pinned bytes and SHA-256', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-seg-test-'))
    temps.push(dir)
    const dest = join(dir, 'segmentation.onnx')
    const payload = Buffer.from('fake-pyannote-model-bytes')
    writeFileSync(dest, payload)

    const res = await ensureSegmentationModel({
      bundledPath: join(dir, 'missing-bundled.onnx'),
      destPath: dest,
      expectedModelBytes: payload.length,
      expectedModelSha256: sha256(payload),
      isCloudOnly: () => true
    })
    expect(res).toEqual({ ok: true, path: dest, source: 'cached' })
  })

  it('refuses download under cloud-only profile when uncached', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-seg-cloud-'))
    temps.push(dir)
    const res = await ensureSegmentationModel({
      bundledPath: join(dir, 'missing-bundled.onnx'),
      destPath: join(dir, 'segmentation.onnx'),
      isCloudOnly: () => true
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toBe('cloud-only')
  })

  it('downloads, verifies archive + extracted ONNX SHA-256, and atomically installs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-seg-dl-'))
    temps.push(dir)
    const dest = join(dir, 'models', 'speaker', 'segmentation.onnx')
    const fakeArchive = Buffer.from('fake-tar-bz2-payload')
    const fakeModel = Buffer.from('verified-pyannote-onnx-model')

    const res = await ensureSegmentationModel({
      bundledPath: join(dir, 'missing-bundled.onnx'),
      destPath: dest,
      url: 'https://example.test/pyannote.tar.bz2',
      expectedArchiveBytes: fakeArchive.length,
      expectedArchiveSha256: sha256(fakeArchive),
      expectedModelBytes: fakeModel.length,
      expectedModelSha256: sha256(fakeModel),
      headroomBytes: 0,
      isCloudOnly: () => false,
      statfsImpl: () => ({ bavail: 1024 * 1024, bsize: 4096 }),
      fetchImpl: (async () =>
        new Response(fakeArchive, { status: 200 })) as unknown as typeof import('electron').net.fetch,
      extractImpl: (_archivePath, extractDir) => {
        const sub = join(extractDir, 'sherpa-onnx-pyannote-segmentation-3-0')
        mkdirSync(sub, { recursive: true })
        writeFileSync(join(sub, 'model.onnx'), fakeModel)
      }
    })

    expect(res).toEqual({ ok: true, path: dest, source: 'downloaded' })
    expect(existsSync(dest)).toBe(true)
    expect(readFileSync(dest)).toEqual(fakeModel)
  })
})
