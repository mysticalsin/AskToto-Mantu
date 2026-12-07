/**
 * The long-lived OCR helper replies with one JSON line and stays up. A complete line is parsed as soon
 * as the newline arrives. A line that never finishes, then an exit, is not a read.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))
vi.mock('./logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: () => true }
})
const spawnMock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: spawnMock.spawn }))

import { extractScreenText, resetMacOcrSessionForTests } from './mac-helper'

const realPlatform = process.platform
beforeAll(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
afterAll(() => Object.defineProperty(process, 'platform', { value: realPlatform }))
afterEach(() => resetMacOcrSessionForTests())

type FakeProc = EventEmitter & {
  stdout: EventEmitter
  stderr: EventEmitter
  stdin: { write: (data: string, callback?: (error?: Error | null) => void) => boolean; on: () => void }
  killed: boolean
  kill: () => void
}

function fakeProc(): FakeProc {
  const proc = new EventEmitter() as FakeProc
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.stdin = {
    write(_data: string, callback?: (error?: Error | null) => void) {
      callback?.()
      return true
    },
    on() {
      return undefined
    }
  }
  proc.killed = false
  proc.kill = () => {
    proc.killed = true
  }
  return proc
}

const OCR_LINE = `${JSON.stringify({
  id: 1,
  ok: true,
  width: 1280,
  height: 800,
  lines: [
    {
      text: 'quarterly pipeline review with the enterprise accounts team',
      confidence: 0.99,
      box: [0.1, 0.2, 0.5, 0.04]
    },
    {
      text: 'decision: move the Cahe pilot to general availability in Q4',
      confidence: 0.98,
      box: [0.1, 0.4, 0.5, 0.04]
    }
  ]
})}\n`

describe('extractScreenText long-lived helper', () => {
  it('parses a reply split across two chunks and does not need the process to exit', async () => {
    const proc = fakeProc()
    spawnMock.spawn.mockReturnValue(proc)
    const pending = extractScreenText('aW1n')
    const half = Math.floor(OCR_LINE.length / 2)
    proc.stdout.emit('data', Buffer.from(OCR_LINE.slice(0, half)))
    proc.stdout.emit('data', Buffer.from(OCR_LINE.slice(half)))
    const result = await pending
    expect(result).not.toBeNull()
    expect(result).toContain('quarterly pipeline review')
    expect(result).toContain('Cahe pilot')
    expect(proc.killed).toBe(false)
  })

  it('returns null when the process exits before the reply line is complete', async () => {
    const proc = fakeProc()
    spawnMock.spawn.mockReturnValue(proc)
    const pending = extractScreenText('aW1n')
    proc.stdout.emit('data', Buffer.from(OCR_LINE.slice(0, 40)))
    proc.emit('exit', 0, null)
    await expect(pending).resolves.toBeNull()
  })
})
