import { describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_ACT, COACH_EDGE_IPC, COACH_EDGE_STATE } from '@shared/coach-edge'
import { readModuleSource } from '../test-helpers/module-source'

const invoked: unknown[][] = []
const listened: string[] = []
let exposed: { key: string; api: Record<string, Record<string, (...a: unknown[]) => unknown>> } | null = null
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: never) => (exposed = { key, api })
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => {
      invoked.push(args)
      return Promise.resolve(undefined)
    },
    on: (channel: string) => listened.push(channel),
    removeListener: vi.fn()
  }
}))

/**
 * The right-edge coach window used to load the full overlay preload, whose page-wide click listeners call
 * main-window-only channels. Main refuses those from any other window, so every click in the coach window logged
 * four refusals. It now has a preload of its own that reaches the coach-edge channels and nothing else.
 */
describe('coach window preload', () => {
  it('exposes only coachEdge open/shut/act/onView, on the shared coach-edge channels', async () => {
    await import('./coach')
    expect(exposed?.key).toBe('toto')
    const coachEdge = exposed?.api.coachEdge ?? {}
    expect(Object.keys(exposed?.api ?? {})).toEqual(['coachEdge'])
    expect(Object.keys(coachEdge).sort()).toEqual(['act', 'hit', 'onView', 'open', 'shut'])
    await coachEdge.open()
    await coachEdge.open(220)
    await coachEdge.shut()
    await coachEdge.act('done')
    await coachEdge.hit(true)
    expect(invoked).toEqual([
      [COACH_EDGE_IPC, 'open', undefined],
      [COACH_EDGE_IPC, 'open', 220],
      [COACH_EDGE_IPC, 'shut', undefined],
      [COACH_EDGE_IPC, 'act', 'done'],
      [COACH_EDGE_IPC, 'hit', true]
    ])
    const src = readModuleSource(__dirname, './coach').text
    expect(src).toContain("const IPC = 'coach-edge'")
    expect(src).toContain("const STATE = 'coach-edge:state'")
    expect(src).not.toMatch(/from ['"]@shared|from ['"]\.\.\/shared/)
    coachEdge.onView(() => {})
    // Preload registers one early-capture listener at module load (before React mounts) + one on onView(), both on COACH_EDGE_STATE only.
    expect(listened).toEqual([COACH_EDGE_STATE, COACH_EDGE_STATE])
    expect(COACH_EDGE_ACT).toBe('coach-edge:act')
  })

  it('has no page listeners and names none of the main-window-only channels', () => {
    const src = readModuleSource(__dirname, './coach').text
    expect(src).not.toMatch(/addEventListener|document\b/)
    expect(src).not.toMatch(/activation|conversations|startActivationCancel/i)
  })
})

describe('which windows load which preload', () => {
  it('the coach edge window loads the coach preload, built as its own entry', () => {
    const ipc = readModuleSource(__dirname, '../main/ipc/coach-edge-ipc').text
    expect(ipc).toMatch(/preload\/coach\.js/)
    expect(ipc).not.toMatch(/preload\/index\.js/)
    const cfg = readModuleSource(__dirname, '../../electron.vite.config').text
    expect(cfg).toMatch(/coach: resolve\(__dirname, 'src\/preload\/coach\.ts'\)/)
  })

  it('the dictation HUD page and preload call only their own two channels', () => {
    for (const file of [
      './dictation-hud',
      '../renderer/src/dictation-hud/main',
      '../renderer/src/dictation-hud/capture'
    ]) {
      const src = readModuleSource(__dirname, file).text
      expect(src, file).not.toMatch(/activation-cancel|startActivationCancel|conversations:open|window\.toto/)
    }
  })
})
