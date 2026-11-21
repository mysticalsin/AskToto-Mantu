// resolveBin can shell out for a while on a cold cache. A choice made in that wait must stop the spawn that
// carries the transcript, and the stream must report the refusal rather than stay silent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { LOCAL_ONLY_ASK_UNAVAILABLE } from '@shared/intelligence-pass'

const h = vi.hoisted(() => ({ execFileImpl: vi.fn(), spawnImpl: vi.fn(), held: null as string | null }))

vi.mock('./on-device-intent', () => ({ onDeviceSendRefusal: () => h.held }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { execFile, spawn: h.spawnImpl }
})

import { clearBinCache, runCliStream } from './cli'

function fakeChild(): {
  child: EventEmitter & {
    stdin: { on: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
  }
} {
  const child = Object.assign(new EventEmitter(), {
    stdin: { on: vi.fn(), write: vi.fn(), end: vi.fn() },
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 4242,
    kill: vi.fn()
  })
  return { child }
}

describe('runCliStream with an on-device choice', () => {
  const REAL_PLATFORM = process.platform
  let live: { abort: () => void } | undefined

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    h.held = null
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
  })
  afterEach(() => {
    live?.abort()
    live = undefined
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })

  const start = (onError: () => void): void => {
    live = runCliStream({
      providerId: 'claude-cli',
      model: 'opus',
      system: '',
      prompt: 'Transcript: Maria said 40k',
      handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError }
    })
  }

  it('does not spawn or write stdin when the choice is made while the binary is resolved', async () => {
    h.execFileImpl.mockImplementation(async () => {
      h.held = LOCAL_ONLY_ASK_UNAVAILABLE
      return { stdout: '/usr/local/bin/claude\n', stderr: '' }
    })
    const { child } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const onError = vi.fn()

    start(onError)

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    expect(onError).toHaveBeenCalledWith(LOCAL_ONLY_ASK_UNAVAILABLE)
    expect(h.spawnImpl).not.toHaveBeenCalled()
    expect(child.stdin.write).not.toHaveBeenCalled()
  })

  it('still writes the prompt to stdin for an ordinary profile', async () => {
    h.execFileImpl.mockResolvedValue({ stdout: '/usr/local/bin/claude\n', stderr: '' })
    const { child } = fakeChild()
    h.spawnImpl.mockReturnValue(child)

    start(vi.fn())

    await vi.waitFor(() => expect(child.stdin.write).toHaveBeenCalledTimes(1))
    expect(child.stdin.write).toHaveBeenCalledWith('Transcript: Maria said 40k', 'utf8')
  })
})
