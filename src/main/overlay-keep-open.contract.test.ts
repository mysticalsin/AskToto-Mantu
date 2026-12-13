/** R6: History/Settings never park the window, a parked strip always re-expands, and "Keep open" holds the overlay. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const rendererLib = join(__dirname, '../renderer/src/lib')

function body(marker: string, len = 700): string {
  const i = src.indexOf(marker)
  expect(i, marker).toBeGreaterThan(-1)
  return src.slice(i, i + len)
}

describe('leaving Settings for History keeps the window open', () => {
  it('the renderer asks for the surface mode unless the view is a plain close', () => {
    const effects = readFileSync(join(rendererLib, 'overlay-window-effects.ts'), 'utf8')
    expect(effects).toMatch(/windowMode\(view === 'answer' \? 'bar' : 'surface'\)/)
  })
  it('main re-opens a rest state before sizing the window for the surface', () => {
    expect(body('ipcMain.handle(IPC.windowMode')).toMatch(
      /mode === 'surface'\) applyOverlayChrome\(\{ type: 'surface-open' \}\)[\s\S]*setWindowMode\(\)/
    )
  })
})

describe('a parked strip always re-expands', () => {
  it('a stale Settings flag on a parked strip is cleared so the hover watch can reveal', () => {
    const tick = body('function tickOverlayCursorWatch', 1800)
    expect(tick).toMatch(
      new RegExp(
        'if \\(settingsSurfaceOpen\\(\\) && islandResting\\(\\)\\) leaveSettingsSurface\\(\\)' +
          '[\\s\\S]*if \\(settingsSurfaceOpen\\(\\)\\) \\{'
      )
    )
  })
})

describe('Keep open', () => {
  it('a pinned overlay refuses a pointer-driven park, but an explicit close parks and unpins', () => {
    const park = body('function parkOverlayAfterHideSpring', 500)
    expect(park).toMatch(/settingsSurfaceOpen\(\) \|\| \(overlayPinned\(\) && !force\)\) return false/)
    expect(park).toMatch(/if \(force\) applyOverlayChrome\(\{ type: 'drop-pin' \}\)/)
  })
  it('the pin is session state: set only through the IPC, never persisted', () => {
    expect(src).toMatch(/ipcMain\.handle\(\s*IPC\.overlayPin/)
    expect(src).not.toMatch(/setSettings\(\{[^}]*overlayPinned/)
  })
  it('the answer footer carries the control and Settings has the always-open preference', () => {
    expect(readFileSync(join(__dirname, '../renderer/src/components/Answer.tsx'), 'utf8')).toContain(
      '<KeepOpenButton />'
    )
    expect(readFileSync(join(__dirname, '../renderer/src/features/settings/SettingsRoot.tsx'), 'utf8')).toContain(
      'Always keep answers open'
    )
  })
})
