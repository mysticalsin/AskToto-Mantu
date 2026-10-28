import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get as httpGet, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { HIGH_TIER_ASR_MODEL, asrModelFileUrl } from '../src/main/asr-model-manifest'
import {
  PARAKEET_REVISION,
  PARAKEET_TDT_V3_INT8,
  WHISPER_BASE_Q8,
  WHISPER_BASE_REVISION,
  isImmutableUrl,
  speechPackFileUrl
} from '../src/main/features/components/speech-pack/manifest'
import {
  assertImmutableHfUrl,
  loadAsrPins,
  parakeetPlan,
  whisperBasePlan,
  whisperLargeV3TurboPlan
} from './lib/asr-pins.mjs'
import { download, downloadPlan } from './fetch-models.mjs'

const REPO = join(__dirname, '..')
const pins = loadAsrPins(REPO)
const repoDir = '/tmp/metis-pin-fixture'

describe('fetch-models pins are tied to the speech-pack manifest (single source of truth)', () => {
  it('whisper-base: revision, URLs, sizes and digests equal the speech-pack manifest', () => {
    expect(pins.sources.whisperBase.revision).toBe(WHISPER_BASE_REVISION)
    const plan = whisperBasePlan(pins, repoDir)
    expect(plan).toHaveLength(WHISPER_BASE_Q8.files.length)
    for (const file of WHISPER_BASE_Q8.files) {
      const entry = plan.find((p) => p.url === speechPackFileUrl(WHISPER_BASE_Q8, file))
      expect(entry, file.path).toBeDefined()
      expect(entry?.bytes).toBe(file.bytes)
      expect(entry?.sha256).toBe(file.sha256)
      expect(entry?.dest).toBe(join(repoDir, 'resources', 'models', ...file.path.split('/')))
    }
  })

  it('parakeet: model files equal the speech-pack manifest; smoke WAVs are pinned from the runtime manifest', () => {
    expect(pins.sources.parakeet.revision).toBe(PARAKEET_REVISION)
    const plan = parakeetPlan(pins, repoDir)
    for (const file of PARAKEET_TDT_V3_INT8.files) {
      const entry = plan.find((p) => p.url === speechPackFileUrl(PARAKEET_TDT_V3_INT8, file))
      expect(entry, file.path).toBeDefined()
      expect(entry?.bytes).toBe(file.bytes)
      expect(entry?.sha256).toBe(file.sha256)
    }
    expect(plan).toHaveLength(PARAKEET_TDT_V3_INT8.files.length + 4)
  })

  it('large-v3-turbo: revision, URLs, sizes and digests equal asr-model-manifest', () => {
    const plan = whisperLargeV3TurboPlan(pins, repoDir)
    expect(plan).toHaveLength(HIGH_TIER_ASR_MODEL.files.length)
    for (const file of HIGH_TIER_ASR_MODEL.files) {
      const entry = plan.find((p) => p.url === asrModelFileUrl(HIGH_TIER_ASR_MODEL, file))
      expect(entry, file.path).toBeDefined()
      expect(entry?.bytes).toBe(file.bytes)
      expect(entry?.sha256).toBe(file.sha256)
    }
  })

  it('every planned URL is commit-pinned and every pin is complete', () => {
    const all = [
      ...whisperBasePlan(pins, repoDir),
      ...parakeetPlan(pins, repoDir),
      ...whisperLargeV3TurboPlan(pins, repoDir)
    ]
    for (const entry of all) {
      expect(isImmutableUrl(entry.url)).toBe(true)
      expect(entry.url).not.toMatch(/\/resolve\/(main|master)\//)
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(entry.bytes).toBeGreaterThan(0)
    }
  })

  it('refuses a mutable revision and a file with no recorded pin', () => {
    const mutable = structuredClone(pins)
    mutable.sources.whisperBase.revision = 'main'
    expect(() => whisperBasePlan(mutable, repoDir)).toThrow(/mutable revision/)
    const unpinned = structuredClone(pins)
    delete unpinned.assets['resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tokens.txt']
    expect(() => parakeetPlan(unpinned, repoDir)).toThrow(/no sha256\/size pin/)
    expect(() => assertImmutableHfUrl('https://huggingface.co/a/b/resolve/main/x.bin')).toThrow(/mutable/)
  })

  it('fetch-models.mjs no longer uses resolve/main or the unpinned GitHub archive', () => {
    const source = readFileSync(join(REPO, 'scripts', 'fetch-models.mjs'), 'utf8')
    expect(source).not.toMatch(/resolve\/main/)
    expect(source).not.toMatch(/releases\/download/)
    expect(source).not.toMatch(/tar\.bz2'/)
  })
})

describe('download() verifies pins before the rename (fake pack server)', () => {
  async function withServer(body: Buffer, run: (url: string) => Promise<void>) {
    const sockets = new Set<Socket>()
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(body.length) })
      res.end(body)
    })
    server.on('connection', (s) => {
      sockets.add(s)
      s.on('close', () => sockets.delete(s))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('no port')
    try {
      await run(`http://127.0.0.1:${addr.port}/f.bin`)
    } finally {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const opts = { requestGet: httpGet, maxAttempts: 3, backoffBaseMs: 1 }

  it('renames a file whose size and sha256 match', async () => {
    const body = Buffer.from('synthetic-fixture-bytes')
    const dir = mkdtempSync(join(tmpdir(), 'metis-pin-ok-'))
    try {
      await withServer(body, async (url) => {
        await download(url, join(dir, 'f.bin'), { ...opts, expected: { bytes: body.length, sha256: sha(body) } })
      })
      expect(readFileSync(join(dir, 'f.bin'))).toEqual(body)
      expect(existsSync(join(dir, 'f.bin.part'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a same-size substitution, leaves nothing behind, and does not retry', async () => {
    const body = Buffer.from('synthetic-fixture-bytes')
    const dir = mkdtempSync(join(tmpdir(), 'metis-pin-bad-'))
    let hits = 0
    try {
      await withServer(body, async (url) => {
        const counting = ((...args: Parameters<typeof httpGet>) => {
          hits += 1
          return httpGet(...args)
        }) as typeof httpGet
        await expect(
          download(url, join(dir, 'f.bin'), {
            ...opts,
            requestGet: counting,
            expected: { bytes: body.length, sha256: sha(Buffer.from('another-fixture-bytes!!')) }
          })
        ).rejects.toThrow(/sha256 mismatch/)
      })
      expect(hits).toBe(1)
      expect(readdirSync(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a wrong size, and replaces a stale present file that fails its pin', async () => {
    const body = Buffer.from('synthetic-fixture-bytes')
    const dir = mkdtempSync(join(tmpdir(), 'metis-pin-size-'))
    try {
      await withServer(body, async (url) => {
        await expect(
          download(url, join(dir, 'a.bin'), { ...opts, expected: { bytes: body.length + 1, sha256: sha(body) } })
        ).rejects.toThrow(/size mismatch/)
        writeFileSync(join(dir, 'b.bin'), 'stale-wrong-content-xx')
        await download(url, join(dir, 'b.bin'), { ...opts, expected: { bytes: body.length, sha256: sha(body) } })
      })
      expect(existsSync(join(dir, 'a.bin'))).toBe(false)
      expect(readFileSync(join(dir, 'b.bin'))).toEqual(body)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('downloadPlan pins each entry from the plan', async () => {
    const body = Buffer.from('synthetic-fixture-bytes')
    const dir = mkdtempSync(join(tmpdir(), 'metis-pin-plan-'))
    try {
      await withServer(body, async (url) => {
        await downloadPlan([{ url, dest: join(dir, 'x', 'f.bin'), bytes: body.length, sha256: sha(body) }], opts)
        await expect(
          downloadPlan([{ url, dest: join(dir, 'y.bin'), bytes: body.length, sha256: '0'.repeat(64) }], opts)
        ).rejects.toThrow(/sha256 mismatch/)
      })
      expect(readFileSync(join(dir, 'x', 'f.bin'))).toEqual(body)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
