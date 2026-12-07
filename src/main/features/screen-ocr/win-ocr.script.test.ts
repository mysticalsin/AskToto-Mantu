import { spawn } from 'node:child_process'
import { constants as osConstants, getPriority } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { WINDOWS_POWERSHELL } from '../../win-security'
import { parseWinOcrReply } from './win-ocr'

// Drives the real resources/win-ocr/metis-win-ocr.ps1 under the pinned Windows PowerShell 5.1, the way
// win-ocr.ts launches it. Only a Windows host has that binary and the Windows OCR engine.
const SCRIPT = join(__dirname, '..', '..', '..', '..', 'resources', 'win-ocr', 'metis-win-ocr.ps1')
const onWindows = process.platform === 'win32'

/** A plain white PNG, built by hand so the test needs no image library. */
function whitePng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 255)])
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

interface HelperRun {
  lines: string[]
  /** Samples taken while the helper was alive, from startup through the last reply. */
  priorities: number[]
}

/** Runs the helper over the given request lines and returns its reply lines. */
function runHelper(requests: string[]): Promise<HelperRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      WINDOWS_POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    const priorities: number[] = []
    const samplePriority = (): void => {
      if (!child.pid) return
      try {
        priorities.push(getPriority(child.pid))
      } catch {
        // The process can exit between a poll and the read.
      }
    }
    // Poll through the WinRT load. A reply-only sample can run after the process has already exited.
    const poll = setInterval(samplePriority, 50)
    const stop = (): void => {
      clearInterval(poll)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      samplePriority()
    })
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    child.on('error', (error: Error) => {
      if (settled) return
      settled = true
      stop()
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      stop()
      const lines = stdout.split(/\r?\n/).filter((l) => l.length > 0)
      if (code !== 0) reject(new Error(`helper exited ${code}: ${stderr.slice(0, 500)}`))
      else resolve({ lines, priorities })
    })
    child.stdin.end(requests.map((r) => `${r}\n`).join(''))
  })
}

function expectBelowNormal(priorities: number[]): void {
  const below = osConstants.priority.PRIORITY_BELOW_NORMAL
  const normal = osConstants.priority.PRIORITY_NORMAL
  const firstBelow = priorities.indexOf(below)
  const label = `priorities=${priorities.join(',')}`
  expect(firstBelow, label).toBeGreaterThanOrEqual(0)
  const before = priorities.slice(0, firstBelow)
  const after = priorities.slice(firstBelow)
  expect(before, label).toEqual(new Array(before.length).fill(normal))
  expect(after, label).toEqual(new Array(after.length).fill(below))
}

describe('metis-win-ocr.ps1 (real Windows PowerShell)', () => {
  it.skipIf(!onWindows)(
    'answers each image request with one reply carrying the size and a line list',
    async () => {
      const png = whitePng(320, 200).toString('base64')
      const { lines, priorities } = await runHelper([`41\t${png}`, `42\t${png}`])
      expect(lines).toHaveLength(2)
      expectBelowNormal(priorities)
      expect(lines.join('\n')).not.toContain(png)
      for (const [index, id] of [41, 42].entries()) {
        const parsed = parseWinOcrReply(lines[index], id)
        // A machine with no OCR language replies with that code instead; both are protocol-correct.
        if (parsed && 'error' in parsed) expect(parsed.error).toBe('no-ocr-language')
        else expect(parsed).toMatchObject({ width: 320, height: 200, lines: [] })
      }
    },
    60_000
  )

  it.skipIf(!onWindows)(
    'replies to a malformed request instead of going silent',
    async () => {
      const { lines, priorities } = await runHelper(['no-tab-here', '7\tnot base64!'])
      expect(lines).toHaveLength(2)
      expectBelowNormal(priorities)
      expect(lines.join('\n')).not.toContain('not base64!')
      expect(JSON.parse(lines[0])).toEqual({ id: -1, ok: false, error: 'bad-request' })
      expect(JSON.parse(lines[1])).toMatchObject({ id: 7, ok: false })
    },
    60_000
  )
})
