// A stored on-device choice must stop the knowledge graph build before the runner is spawned, including a
// choice made while the interpreter and backend probes are still awaiting.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'

vi.mock('electron', () => ({ app: { getAppPath: () => '/app', getPath: () => '/tmp' } }))

const state = vi.hoisted(() => ({
  held: null as string | null,
  flipOnProbe: false,
  execCalls: [] as string[][],
  builds: 0
}))

vi.mock('./on-device-intent', () => ({
  onDeviceSendRefusal: () => state.held
}))
vi.mock('./store', () => ({
  getSettings: () => ({ graphifyBackend: 'auto', publishBrainPages: true, encryptTranscripts: false }) as Settings,
  getAllowedProviders: () => null
}))
vi.mock('./transcripts', () => ({ resolveMeetingsFolder: () => '/notes' }))

// execFile is promisified by graphify.ts: answer the interpreter probe, count runner spawns, refuse the rest.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execFile = (file: string, args: string[], _opts: unknown, cb: (e: Error | null, v?: unknown) => void): void => {
    state.execCalls.push([file, ...args])
    if (args[0] === '-c') {
      if (state.flipOnProbe) state.held = LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE
      cb(null, { stdout: '', stderr: '' })
      return
    }
    // The backend probe finds the local Claude Code CLI on the path.
    if (args[0] === 'claude') {
      cb(null, { stdout: '/usr/local/bin/claude', stderr: '' })
      return
    }
    if (args.includes('build')) {
      state.builds++
      cb(null, { stdout: '{"ok":true}', stderr: '' })
      return
    }
    cb(new Error('not installed'))
  }
  return { ...actual, execFile }
})

describe('graph build with an on-device choice', () => {
  let buildGraph: typeof import('./graphify')['buildGraph']

  beforeEach(async () => {
    state.held = null
    state.flipOnProbe = false
    state.execCalls = []
    state.builds = 0
    // A fresh module per test: the interpreter probe result is cached for the life of the module.
    vi.resetModules()
    ;({ buildGraph } = await import('./graphify'))
  })

  it('never runs the runner when the choice is already held, and says why', async () => {
    state.held = LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE

    const status = await buildGraph()

    expect(state.execCalls.filter((call) => call.includes('build'))).toEqual([])
    expect(state.builds).toBe(0)
    expect(status.error).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('does not run the runner when the choice flips during the interpreter probe', async () => {
    state.flipOnProbe = true

    const status = await buildGraph()

    expect(state.execCalls.length).toBeGreaterThan(0)
    expect(state.builds).toBe(0)
    expect(status.error).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('runs the runner for an ordinary profile', async () => {
    await buildGraph()

    expect(state.builds).toBe(1)
  })
})
