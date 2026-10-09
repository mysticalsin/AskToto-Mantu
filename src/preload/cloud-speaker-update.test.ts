import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../shared/ipc'

type SpeakerUpdate = { id: string; name?: string; echo?: boolean; source?: 'profile' | 'cluster' }
type Listener = (event: unknown, payload: SpeakerUpdate) => void

const bridge = vi.hoisted(() => ({
  exposed: null as unknown,
  listeners: new Map<string, Listener>()
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: unknown): void => { bridge.exposed = api }
  },
  ipcRenderer: {
    on: (channel: string, listener: Listener): void => { bridge.listeners.set(channel, listener) },
    removeListener: (channel: string, listener: Listener): void => {
      if (bridge.listeners.get(channel) === listener) bridge.listeners.delete(channel)
    },
    invoke: vi.fn(),
    send: vi.fn()
  },
  webUtils: { getPathForFile: vi.fn() }
}))

describe('cloud speaker correction bridge', () => {
  it('delivers one final-id correction through the preload subscription and removes its listener', async () => {
    await import('./index')
    const api = bridge.exposed as {
      onCloudSttSpeakerUpdate?: (cb: (update: SpeakerUpdate) => void) => () => void
    }
    expect(typeof api.onCloudSttSpeakerUpdate).toBe('function')
    const callback = vi.fn()
    const unsubscribe = api.onCloudSttSpeakerUpdate!(callback)
    const channel = (IPC as typeof IPC & { cloudSttSpeakerUpdate: string }).cloudSttSpeakerUpdate
    expect(channel).toBeTypeOf('string')
    const listener = bridge.listeners.get(channel)
    expect(listener).toBeTypeOf('function')

    const update: SpeakerUpdate = { id: 'older-timed-final', name: 'Ava', source: 'profile' }
    listener?.(undefined, update)
    expect(callback).toHaveBeenCalledExactlyOnceWith(update)
    unsubscribe()
    expect(bridge.listeners.has(channel)).toBe(false)
  })

  it('sends only an owner-scoped profile correction from exact main-side provider evidence', () => {
    const main = readFileSync(join(__dirname, '../main/index.ts'), 'utf8')
    const start = main.indexOf('ipcMain.handle(IPC.cloudSttStart')
    const stop = main.indexOf('ipcMain.handle(IPC.cloudSttStop', start)
    expect(start).toBeGreaterThan(-1)
    expect(stop).toBeGreaterThan(start)
    const cloudStart = main.slice(start, stop)

    expect(cloudStart).toMatch(/onFinal:\s*\(\s*line\s*,\s*evidence\s*\)\s*=>/)
    expect(cloudStart).toContain('e.sender.send(IPC.cloudSttFinal, line)')
    expect(cloudStart).toContain('evidence.samples')
    expect(cloudStart).toContain('labelThemAudio')
    const profileSourcePattern = /\.source\s*===\s*['"]profile['"]/
    expect(cloudStart).toMatch(profileSourcePattern)
    expect(cloudStart).toContain('IPC.cloudSttSpeakerUpdate')
    expect(cloudStart).toContain('line.id')
    const labelAt = cloudStart.indexOf('await labelThemAudio')
    expect(labelAt).toBeGreaterThan(-1)
    expect(cloudStart.slice(labelAt)).toContain('isCurrentCloudSttOwner')
  })
})
