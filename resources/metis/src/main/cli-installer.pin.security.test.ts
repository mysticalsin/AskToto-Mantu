import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

vi.mock('electron')
vi.mock('./managed-node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./managed-node')>()),
  resolveManagedNode: vi.fn(() => null)
}))

import { app } from 'electron'
import { installManagedCli, managedCliEntry } from './cli-installer'

const TAR_BLOCK = 512

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(TAR_BLOCK, 0)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header[156] = '0'.charCodeAt(0)
  header.write('ustar\0' + '00', 257, 8, 'ascii')
  return header
}

function buildTarball(name: string, content: string): Buffer {
  const data = Buffer.from(content, 'utf8')
  const header = tarHeader(name, data.length)
  const padLen = (TAR_BLOCK - (data.length % TAR_BLOCK)) % TAR_BLOCK
  return Buffer.concat([header, data, Buffer.alloc(padLen, 0), Buffer.alloc(TAR_BLOCK * 2, 0)])
}

function sha512Integrity(buf: Buffer): string {
  return 'sha512-' + createHash('sha512').update(buf).digest('base64')
}

let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'asktoto-cli-pin-'))
  mkdirSync(userData, { recursive: true })
  ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData : join(userData, name)
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(userData, { recursive: true, force: true })
})

describe('METIS-02 managed CLI pins', () => {
  it('does not fetch a tarball whose host is not registry.npmjs.org', async () => {
    const tgz = gzipSync(buildTarball('package/cli.js', 'console.log(1)\n'))
    const integrity = sha512Integrity(tgz)
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url))
        if (String(url).includes('/latest') || (String(url).includes('registry.npmjs.org') && !String(url).endsWith('.tgz'))) {
          return new Response(
            JSON.stringify({
              version: '9.9.9',
              dist: { tarball: 'https://example.invalid/pkg.tgz', integrity }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response(tgz, { status: 200, headers: { 'content-length': String(tgz.length) } })
      })
    )

    await expect(installManagedCli('claude', () => {})).rejects.toThrow()
    expect(urls.some((url) => url.includes('example.invalid'))).toBe(false)
  })

  it('refuses a registry packument whose version is not the in-repo pin even when integrity matches', async () => {
    const tgz = gzipSync(buildTarball('package/cli.js', 'console.log(1)\n'))
    const integrity = sha512Integrity(tgz)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes('registry.npmjs.org') && !href.endsWith('.tgz')) {
          return new Response(
            JSON.stringify({
              version: '0.0.1-not-pinned',
              dist: {
                tarball: 'https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-0.0.1-not-pinned.tgz',
                integrity
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response(tgz, { status: 200, headers: { 'content-length': String(tgz.length) } })
      })
    )

    await expect(installManagedCli('claude', () => {})).rejects.toThrow(/pin|version|placeholder|mismatch/i)
    expect(managedCliEntry('claude')).toBeNull()
  })

  it('requests the pinned registry version with redirects refused, not npm latest', () => {
    const src = readFileSync(new URL('./cli-installer.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/registry\.npmjs\.org\/\$\{[^}]+\}\/latest/)
    expect(src).toMatch(/redirect:\s*'error'/)
  })
})
