/** F11b: the task browser and the artifact preview are created hidden and shown on ready-to-show, never unpainted. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({ made: [] as unknown[] }))
class FakeWin {
  handlers = new Map<string, () => void>()
  options: Record<string, unknown>
  shown = 0
  destroyed = false
  webContents = {
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    getURL: () => ''
  }
  constructor(options: Record<string, unknown>) {
    this.options = options
    hoisted.made.push(this)
  }
  once = (event: string, listener: () => void) => void this.handlers.set(event, listener)
  removeListener = (event: string) => void this.handlers.delete(event)
  on = vi.fn()
  isDestroyed = () => this.destroyed
  destroy = () => void (this.destroyed = true)
  show = () => void (this.shown += 1)
  setContentProtection = vi.fn()
  setTitle = vi.fn()
}
const made = hoisted.made as FakeWin[]
vi.mock('electron', () => ({
  get BrowserWindow() {
    return FakeWin
  },
  session: { fromPartition: () => ({}) }
}))
vi.mock('../dev-env', () => ({ devToolsEnabled: () => false }))
vi.mock('../task-browser/task-browser-policy', () => ({
  applyTaskBrowserSessionPolicy: vi.fn(),
  taskBrowserWebPreferences: () => ({ sandbox: true })
}))

import { createTaskBrowserSurface } from './task-browser-window'
import { openArtifactPreviewWindow } from './artifact-preview-window'

beforeEach(() => {
  made.length = 0
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

const cases: Array<[string, () => void]> = [
  ['task browser', () => void createTaskBrowserSurface(true)],
  ['artifact preview', () => openArtifactPreviewWindow({ title: 't', html: '<p>x</p>' })]
]

for (const [name, open] of cases) {
  describe(`${name} window first show`, () => {
    it('is constructed hidden and not shown in the constructing task or the next', async () => {
      open()
      expect(made[0]!.options.show).toBe(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(made[0]!.shown).toBe(0)
    })

    it('is shown once on ready-to-show', () => {
      open()
      made[0]!.handlers.get('ready-to-show')!()
      expect(made[0]!.shown).toBe(1)
    })

    it('is shown after the fallback when ready-to-show never comes', async () => {
      open()
      await vi.advanceTimersByTimeAsync(1000)
      expect(made[0]!.shown).toBe(1)
    })
  })
}

describe('artifact preview replaced before its first show', () => {
  it('never shows the destroyed window', async () => {
    openArtifactPreviewWindow({ title: 'a', html: '' })
    openArtifactPreviewWindow({ title: 'b', html: '' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(made.map((w) => w.shown)).toEqual([0, 1])
  })
})
