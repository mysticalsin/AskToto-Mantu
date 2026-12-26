/**
 * BUG-H-T1131-002: the coach window's content protection (CP) is stamped at
 * construction. Settings save and a managed drift must re-apply the current bit,
 * the same way the overlay, the Intelligence dashboard, and Home already do.
 * The same path runs on macOS and Windows: there is no platform branch.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

function readSource(dir: string, base: string, ext: string): string {
  return readFileSync(join(dir, `${base}.${ext}`), 'utf8')
}

const stored = vi.hoisted(() => ({ contentProtection: true }))

vi.mock('electron')
vi.mock('../store', () => ({
  getSettings: () => stored
}))

interface FakeWindow {
  title: string
  url: string
  destroyed: boolean
  setContentProtection: ReturnType<typeof vi.fn>
  isDestroyed: () => boolean
  getTitle: () => string
  webContents: { getURL: () => string }
}

function window(title: string, url = 'about:blank', destroyed = false): FakeWindow {
  return {
    title,
    url,
    destroyed,
    setContentProtection: vi.fn(),
    isDestroyed: () => destroyed,
    getTitle: () => title,
    webContents: { getURL: () => url }
  }
}

async function sync(windows: FakeWindow[], packaged = false): Promise<void> {
  const electron = await import('electron')
  if (packaged) (electron.app as { isPackaged?: boolean }).isPackaged = true
  ;(electron.BrowserWindow as unknown as { getAllWindows: () => FakeWindow[] }).getAllWindows = () => windows
  const mod = await import('./coach-capture')
  mod.syncCoachContentProtection()
}

beforeEach(() => {
  stored.contentProtection = true
  delete process.env.ASKTOTO_DISABLE_CP
  delete (app as { isPackaged?: boolean }).isPackaged
  vi.resetModules()
})

describe('coach capture protection follows the live setting (BUG-H-T1131-002)', () => {
  it('names the coach window the right-edge draft constructs', async () => {
    const { COACH_WINDOW_TITLE } = await import('./coach-capture')
    expect(COACH_WINDOW_TITLE).toBe('Métis Coach')
  })

  it('re-applies the current setting on the coach and leaves every other window alone', async () => {
    const coach = window('Métis Coach')
    const overlay = window('Métis')
    stored.contentProtection = false
    await sync([overlay, coach])
    expect(coach.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
    expect(overlay.setContentProtection).not.toHaveBeenCalled()
  })

  it('re-applies protection when the setting is on, including a second coach window', async () => {
    const first = window('Métis Coach')
    const second = window('Other', 'file:///app/coach.html')
    stored.contentProtection = true
    await sync([first, second])
    expect(first.setContentProtection).toHaveBeenCalledExactlyOnceWith(true)
    expect(second.setContentProtection).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('still finds a coach whose document is coach.html after the window title changes', async () => {
    const coach = window('Métis', 'http://127.0.0.1:5173/coach.html')
    stored.contentProtection = false
    await sync([coach])
    expect(coach.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('ignores a query string and a malformed document url', async () => {
    const queried = window('Métis', 'http://127.0.0.1:5173/coach.html?view=1')
    const broken = window('Métis', '::::')
    stored.contentProtection = false
    await sync([queried, broken])
    expect(queried.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
    expect(broken.setContentProtection).not.toHaveBeenCalled()
  })

  it('skips a destroyed coach window and an empty window list', async () => {
    const coach = window('Métis Coach', 'about:blank', true)
    await sync([coach])
    expect(coach.setContentProtection).not.toHaveBeenCalled()
    await sync([])
  })

  it('an unpackaged ASKTOTO_DISABLE_CP forces the coach capturable', async () => {
    const coach = window('Métis Coach')
    process.env.ASKTOTO_DISABLE_CP = '1'
    await sync([coach])
    expect(coach.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('a packaged build keeps the exclusion even with ASKTOTO_DISABLE_CP set', async () => {
    const coach = window('Métis Coach')
    process.env.ASKTOTO_DISABLE_CP = '1'
    await sync([coach], true)
    expect(coach.setContentProtection).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('uses one decision on macOS and Windows', () => {
    const src = readSource(__dirname, 'coach-capture', 'ts')
    expect(src).not.toMatch(/process\.platform/)
    expect(src).not.toMatch(/darwin|win32/)
  })

  it('a coach that throws still lets the next coach take the setting', async () => {
    const first = window('Métis Coach')
    first.setContentProtection.mockImplementation(() => {
      throw new Error('destroyed')
    })
    const second = window('Métis Coach')
    stored.contentProtection = false
    await sync([first, second])
    expect(second.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('ignores a hash-only name and a path that only looks like the coach document', async () => {
    const hashed = window('Métis', 'http://127.0.0.1:5173/coach.html#panel')
    const lookalike = window('Métis', 'http://127.0.0.1:5173/coach.html.bak')
    stored.contentProtection = false
    await sync([hashed, lookalike])
    expect(hashed.setContentProtection).toHaveBeenCalledExactlyOnceWith(false)
    expect(lookalike.setContentProtection).not.toHaveBeenCalled()
  })
})
