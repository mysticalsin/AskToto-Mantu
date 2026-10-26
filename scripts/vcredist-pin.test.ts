import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fetchVcRedist } from './fetch-managed-node.mjs'
import { VC_REDIST_PIN, assertPinConfigured, provisionVcRedist, verifyVcRedistFile } from './lib/vcredist-pin.mjs'

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const body = Buffer.from('synthetic vc redist fixture')
const goodPin = {
  version: '14.0.0.0',
  url: 'https://download.visualstudio.microsoft.com/download/pr/fixture/vc_redist.x64.exe',
  sha256: createHash('sha256').update(body).digest('hex'),
  size: body.length
}

function temp() {
  const root = mkdtempSync(join(tmpdir(), 'metis-vcredist-'))
  scratch.push(root)
  return root
}

describe('SEC-T H5: vc_redist pin', () => {
  it('refuses while the committed pin is unset', async () => {
    expect(() => assertPinConfigured(VC_REDIST_PIN)).toThrow(/not configured/)
    const dest = join(temp(), 'vc_redist.x64.exe')
    let downloaded = false
    await expect(
      fetchVcRedist(dest, async () => {
        downloaded = true
      })
    ).rejects.toThrow(/not configured/)
    expect(downloaded).toBe(false)
    expect(existsSync(dest)).toBe(false)
  })

  it('refuses an aka.ms redirect url', () => {
    expect(() => assertPinConfigured({ ...goodPin, url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe' })).toThrow(
      /aka\.ms/
    )
  })

  it('accepts a file matching the pinned hash and size', () => {
    const file = join(temp(), 'a.exe')
    writeFileSync(file, body)
    expect(() => verifyVcRedistFile(file, goodPin)).not.toThrow()
  })

  it('refuses a wrong hash and a wrong size', () => {
    const file = join(temp(), 'a.exe')
    writeFileSync(file, Buffer.from('tampered vc redist fixtur'))
    expect(() => verifyVcRedistFile(file, { ...goodPin, size: 25 })).toThrow(/sha256 mismatch/)
    expect(() => verifyVcRedistFile(file, goodPin)).toThrow(/size mismatch/)
  })

  it('does not place a downloaded file that fails verification', async () => {
    const dest = join(temp(), 'out', 'vc_redist.x64.exe')
    await expect(
      provisionVcRedist(dest, async (_url: string, to: string) => writeFileSync(to, 'x'.repeat(body.length)), goodPin)
    ).rejects.toThrow(/sha256 mismatch/)
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(`${dest}.partial`)).toBe(false)
  })

  it('places a verified download from the pinned url', async () => {
    const dest = join(temp(), 'out', 'vc_redist.x64.exe')
    let requested = ''
    await provisionVcRedist(
      dest,
      async (url: string, to: string) => {
        requested = url
        writeFileSync(to, body)
      },
      goodPin
    )
    expect(requested).toBe(goodPin.url)
    expect(readFileSync(dest)).toEqual(body)
  })

  it('discards a tampered cached file instead of trusting it', async () => {
    const dest = join(temp(), 'vc_redist.x64.exe')
    writeFileSync(dest, 'tampered cache')
    await provisionVcRedist(dest, async (_u: string, to: string) => writeFileSync(to, body), goodPin)
    expect(readFileSync(dest)).toEqual(body)
  })

  it('keeps a matching cached file without downloading', async () => {
    const dest = join(temp(), 'vc_redist.x64.exe')
    writeFileSync(dest, body)
    await provisionVcRedist(
      dest,
      async () => {
        throw new Error('no download expected')
      },
      goodPin
    )
    expect(readFileSync(dest)).toEqual(body)
  })
})
