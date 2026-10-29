import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakePackServer, type FakePackServer } from '../test-helpers/fake-pack-server'
import { downloadPinnedComponent, pinnedDownloadPlan } from './asr-pinned-download'
import {
  PARAKEET_TDT_V3_INT8,
  WHISPER_BASE_Q8,
  type SpeechPackComponent
} from './features/components/speech-pack/manifest'
import { PARAKEET_REQUIRED_FILES, WHISPER_FLOOR_REQUIRED_FILES } from './asr-bundled-ensure'

const REV = 'a'.repeat(40)
const good = Buffer.from('synthetic model bytes, not real data')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

function component(base: string, bytes = good): SpeechPackComponent {
  return {
    id: 'asr.whisper-base-q8',
    version: 'test',
    source: { kind: 'files', baseUrl: base },
    files: [
      { path: 'Xenova/whisper-base/config.json', sourcePath: 'config.json', bytes: bytes.length, sha256: sha(bytes) }
    ]
  }
}

describe('legacy ASR downloads are pinned and verified', () => {
  let server: FakePackServer
  let root: string
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'asr-pinned-'))
  })
  afterEach(async () => {
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses a mutable ref before touching the network', async () => {
    server = await fakePackServer({ '/repo/resolve/main/config.json': good })
    await expect(
      downloadPinnedComponent({ component: component(`${server.base}/repo/resolve/main`), destRoot: root })
    ).rejects.toThrow(/immutable/)
    expect(server.requests).toHaveLength(0)
    expect(readdirSync(root)).toEqual([])
  })

  it('discards a wrong-hash file and never leaves it at its installed path', async () => {
    const evil = Buffer.from('X'.repeat(good.length))
    server = await fakePackServer({ [`/repo/resolve/${REV}/config.json`]: evil })
    const dest = join(root, 'Xenova', 'whisper-base', 'config.json')
    await expect(
      downloadPinnedComponent({ component: component(`${server.base}/repo/resolve/${REV}`), destRoot: root })
    ).rejects.toThrow()
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(`${dest}.partial`)).toBe(false)
  })

  it('accepts the file whose length and sha256 match the pin', async () => {
    server = await fakePackServer({ [`/repo/resolve/${REV}/config.json`]: good })
    const seen: number[] = []
    await downloadPinnedComponent({
      component: component(`${server.base}/repo/resolve/${REV}`),
      destRoot: root,
      onProgress: (f) => seen.push(f)
    })
    expect(readFileSync(join(root, 'Xenova', 'whisper-base', 'config.json'))).toEqual(good)
    expect(seen.at(-1)).toBe(1)
  })

  it('the real manifest plans only commit-pinned urls for every file the legacy path needs', () => {
    const whisper = pinnedDownloadPlan(
      WHISPER_BASE_Q8,
      WHISPER_FLOOR_REQUIRED_FILES.map((rel) => `Xenova/whisper-base/${rel}`)
    )
    expect(whisper).toHaveLength(WHISPER_FLOOR_REQUIRED_FILES.length)
    const parakeet = pinnedDownloadPlan(PARAKEET_TDT_V3_INT8, [...PARAKEET_REQUIRED_FILES])
    expect(parakeet).toHaveLength(PARAKEET_REQUIRED_FILES.length)
    for (const { url, file } of [...whisper, ...parakeet]) {
      expect(url).toMatch(/\/resolve\/[0-9a-f]{40}\//)
      expect(url).not.toContain('/resolve/main')
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})
