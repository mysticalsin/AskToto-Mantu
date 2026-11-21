// The managed Dust chat may wait minutes for the CLI and Node to install before it spawns. A choice made in
// that wait must stop the spawn that carries the message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { LOCAL_ONLY_ASK_UNAVAILABLE } from '@shared/intelligence-pass'

vi.mock('electron')

const state = vi.hoisted(() => ({ held: null as string | null }))
vi.mock('./on-device-intent', () => ({ onDeviceSendRefusal: () => state.held }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn()
}))
vi.mock('./managed-node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./managed-node')>()),
  ensureManagedNode: vi.fn(),
  resolveManagedNode: vi.fn(),
  vcredistExePath: vi.fn(() => null)
}))
vi.mock('./cli-installer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cli-installer')>()),
  managedCliEntry: vi.fn(),
  installManagedCli: vi.fn()
}))

import { runManagedDustChat } from './dust-cli-chat'
import { managedCliEntry } from './cli-installer'
import { ensureManagedNode, resolveManagedNode } from './managed-node'

const MESSAGE = 'Transcript: Maria said 40k'

describe('runManagedDustChat with an on-device choice', () => {
  let dir: string

  beforeEach(() => {
    state.held = null
    dir = mkdtempSync(join(tmpdir(), 'metis-dust-chat-guard-'))
    vi.mocked(resolveManagedNode)
      .mockReset()
      .mockReturnValue({
        node: join(dir, 'node'),
        npm: join(dir, 'npm'),
        source: 'packaged' as const
      })
    vi.mocked(managedCliEntry)
      .mockReset()
      .mockReturnValue({ entry: join(dir, 'index.js'), version: '0.4.5' })
    vi.mocked(spawn)
      .mockReset()
      .mockImplementation(() => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn()
        }) as unknown as ChildProcess
        setImmediate(() => child.emit('close', 0))
        return child
      })
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const carriedMessage = (): number =>
    vi.mocked(spawn).mock.calls.filter(([, args]) => (args as string[]).some((a) => a.includes(MESSAGE))).length

  const opts = { message: MESSAGE, apiKey: 'qa-only-invalid-token', workspaceId: 'qa-workspace' }

  it('does not spawn the chat when the choice is made while the CLI is prepared', async () => {
    vi.mocked(ensureManagedNode)
      .mockReset()
      .mockImplementation(async () => {
        state.held = LOCAL_ONLY_ASK_UNAVAILABLE
        return null
      })

    const result = await runManagedDustChat(opts)

    expect(carriedMessage()).toBe(0)
    expect(result).toEqual({ ok: false, kind: 'error', error: LOCAL_ONLY_ASK_UNAVAILABLE })
  })

  it('spawns the chat for an ordinary profile', async () => {
    vi.mocked(ensureManagedNode).mockReset().mockResolvedValue(null)

    await runManagedDustChat(opts)

    expect(carriedMessage()).toBe(1)
  })
})
