import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryIdentity } from '../../memory-partition/memory-partitions'

interface FakeWindow {
  destroyed: boolean
  isDestroyed(): boolean
  destroy(): void
  on(event: string, fn: () => void): void
  once: ReturnType<typeof vi.fn>
  removeListener: ReturnType<typeof vi.fn>
  show: ReturnType<typeof vi.fn>
  setContentProtection: ReturnType<typeof vi.fn>
  setTitle: ReturnType<typeof vi.fn>
  setSkipTaskbar: ReturnType<typeof vi.fn>
  webContents: {
    setWindowOpenHandler: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
  }
}

const built = vi.hoisted(() => ({ windows: [] as unknown[] }))

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(function construct() {
    const listeners = new Map<string, () => void>()
    const win = {
      destroyed: false,
      isDestroyed: () => win.destroyed,
      destroy: () => {
        win.destroyed = true
        listeners.get('closed')?.()
      },
      on: (event: string, fn: () => void) => {
        listeners.set(event, fn)
      },
      once: vi.fn(),
      removeListener: vi.fn(),
      show: vi.fn(),
      setContentProtection: vi.fn(),
      setTitle: vi.fn(),
      // The artifact preview keeps itself off the Windows taskbar.
      setSkipTaskbar: vi.fn(),
      webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn(), loadURL: vi.fn(() => Promise.resolve()) }
    }
    built.windows.push(win)
    return win
  }),
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn()
    })
  },
  clipboard: { writeText: vi.fn(), writeImage: vi.fn() },
  nativeImage: { createFromDataURL: vi.fn(), createFromBuffer: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() }
}))
vi.mock('../../note-save', () => ({ saveNoteWithEffects: vi.fn() }))

const key = (c: string): string => c.repeat(64)
const verified = (owner: string): MemoryIdentity => ({
  kind: 'verified',
  scope: { tenantKey: key('1'), ownerKey: key(owner) }
})

const windows = (): FakeWindow[] => built.windows as FakeWindow[]

/** Fresh module graph per test: the preview window is module state, and the partitions are configured per graph. */
async function composed(initial: MemoryIdentity) {
  vi.resetModules()
  const access = await import('../../memory-partition/memory-access')
  const { createMemoryPartitions } = await import('../../memory-partition/memory-partitions')
  const world = { identity: initial }
  let text: string | null = null
  access.configureMemoryPartitions(
    createMemoryPartitions({
      source: { identity: () => world.identity },
      ledger: {
        read: async () => text,
        write: async (next) => {
          text = next
        }
      }
    })
  )
  const { composeArtifacts } = await import('./compose')
  composeArtifacts({ ipcMain: { handle: vi.fn(), on: vi.fn() }, assertMainWindow: vi.fn(), requireAuth: () => true })
  const { openArtifactPreviewWindow } = await import('../../windows/artifact-preview-window')
  return { world, access, openArtifactPreviewWindow }
}

let reset: (() => void) | null = null

beforeEach(() => {
  built.windows.length = 0
})

afterEach(() => {
  reset?.()
  reset = null
})

describe('artifacts compose: the preview window ends with its owner', () => {
  it('sign-out ends the preview window shown for the signed-out owner', async () => {
    const t = await composed(verified('a'))
    reset = t.access.resetMemoryAccessForTests
    await t.access.resolveMemoryAccess()
    t.openArtifactPreviewWindow({ title: 'a.md', html: '<p>A</p>' })
    const win = windows()[0]
    expect(win.destroyed).toBe(false)

    t.world.identity = { kind: 'signed-out' }
    t.access.reconcileMemoryAccess()

    expect(win.destroyed).toBe(true)
    expect(() => t.access.reconcileMemoryAccess()).not.toThrow()
  })

  it("an owner switch ends the previous owner's preview before the next owner sees it", async () => {
    const t = await composed(verified('a'))
    reset = t.access.resetMemoryAccessForTests
    await t.access.resolveMemoryAccess()
    t.openArtifactPreviewWindow({ title: 'a.md', html: '<p>A</p>' })
    const first = windows()[0]
    expect(first.destroyed).toBe(false)

    t.world.identity = verified('b')
    await t.access.resolveMemoryAccess()

    expect(first.destroyed).toBe(true)
    t.openArtifactPreviewWindow({ title: 'b.md', html: '<p>B</p>' })
    expect(windows()).toHaveLength(2)
    expect(windows()[1]).not.toBe(first)
  })
})
