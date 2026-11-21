import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { checkEmbeddedCloudflareKey } from './check-embedded-cloudflare-key.mjs'

let scratch: string
let dir: string
let localBundlePath: string

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'metis-embedded-key-gate-'))
  dir = join(scratch, 'release')
  localBundlePath = join(scratch, 'build', 'cloudflare-embed', 'key.json')
  mkdirSync(join(dir, 'resources', 'cloudflare-embed'), { recursive: true })
})

afterEach(() => {
  delete process.env.METIS_EMBED_CLOUDFLARE_KEY
  rmSync(scratch, { recursive: true, force: true })
})

describe('checkEmbeddedCloudflareKey', () => {
  it('passes a package whose cloudflare-embed directory is empty', () => {
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(true)
  })

  it('fails a package that carries a key.json', () => {
    write(join(dir, 'resources', 'cloudflare-embed', 'key.json'), '{"ciphertext":"a"}')
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/key\.json/)
  })

  it('fails a staged key.json and tells the builder to delete it', () => {
    write(localBundlePath, '{"ciphertext":"a"}')
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/delete it/i)
  })

  it('has no opt-in: METIS_EMBED_CLOUDFLARE_KEY=1 still fails a staged key', () => {
    process.env.METIS_EMBED_CLOUDFLARE_KEY = '1'
    write(localBundlePath, '{"ciphertext":"a"}')
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(false)
  })

  it('has no opt-in: METIS_EMBED_CLOUDFLARE_KEY=1 still fails a packaged key', () => {
    process.env.METIS_EMBED_CLOUDFLARE_KEY = '1'
    write(join(dir, 'resources', 'cloudflare-embed', 'key.json'), '{"ciphertext":"a"}')
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(false)
  })

  it('treats an empty key.json as no key', () => {
    write(join(dir, 'resources', 'cloudflare-embed', 'key.json'), '')
    const result = checkEmbeddedCloudflareKey({ dir, localBundlePath })
    expect(result.ok).toBe(true)
  })

  it('passes a macOS app bundle with no key in Contents/Resources', () => {
    const macDir = join(scratch, 'mac')
    mkdirSync(join(macDir, 'Metis.app', 'Contents', 'Resources', 'cloudflare-embed'), { recursive: true })
    expect(checkEmbeddedCloudflareKey({ dir: macDir, localBundlePath }).ok).toBe(true)
  })

  it('fails a macOS app bundle that carries a key in Contents/Resources', () => {
    const macDir = join(scratch, 'mac')
    write(join(macDir, 'Metis.app', 'Contents', 'Resources', 'cloudflare-embed', 'key.json'), '{"a":1}')
    expect(checkEmbeddedCloudflareKey({ dir: macDir, localBundlePath }).ok).toBe(false)
  })
})
