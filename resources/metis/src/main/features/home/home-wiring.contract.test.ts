import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HOME_WINDOW_TITLE } from '@shared/home'
import { windowPolicy } from '@shared/window-layering'
import { readModuleSource } from '../../../test-helpers/module-source'

const MAIN = join(__dirname, '..', '..')
const src = (specifier: string): string => readModuleSource(MAIN, specifier).text.replace(/\r\n/g, '\n')

/** G51: the Home entry points are thin seams in index.ts, and the window keeps every window rule. */
describe('Home wiring (G51)', () => {
  const index = src('./index')

  it('the global shortcut and the tray open Home through the shortcut registry and the tray menu', () => {
    expect(index).toMatch(/home: \(\) => openHome\('shortcut'\)/)
    expect(index).toMatch(/label: label\('Open Home', 'home'\), click: \(\) => openHome\('tray'\)/)
    // The shortcut goes through registerShortcuts, so its claim, duplicate and failure handling apply unchanged.
    const register = index.slice(index.indexOf('function registerShortcuts()'), index.indexOf('let notifTimer'))
    expect(register).toContain('for (const [action, fn] of Object.entries(shortcutActions))')
    expect(register).toContain('shortcutFailures.push({ action, accel })')
  })

  it('the Dock reaches an open Home before the overlay reveal, and only then', () => {
    // Search for the reveal from the handler on: the Windows overlay's restore listener reveals with 'activate' too.
    const start = index.indexOf("app.on('activate'")
    const activate = index.slice(start, index.indexOf("reveal('activate', { focus: true })", start))
    expect(activate).toContain('if (homeHandlesActivate()) return')
  })

  it('a capture-setting change reaches Home at once, beside the Intelligence dashboard', () => {
    const syncs = index.match(/syncIntelContentProtection\(\)[^\n]*\n\s*syncHomeAfterSettings\(\)/g) ?? []
    expect(syncs).toHaveLength(2)
  })

  it('Home is built from the owner-session wiring with the live listening state', () => {
    const wiring = src('./lifecycle/owner-session-wiring')
    expect(wiring).toContain('bootstrapHome({')
    expect(wiring).toContain('workspace: conversations.workspace')
    expect(index).toContain('listening: () => isMeetingListening()')
  })

  it('the window: titled with the contract title, sandboxed, no navigation, normal level, capture by the setting', () => {
    const win = src('./windows/home-window')
    expect(win).toContain(`title: '${HOME_WINDOW_TITLE}'`)
    expect(win).toMatch(/sandbox: true/)
    expect(win).toMatch(/contextIsolation: true/)
    expect(win).toMatch(/nodeIntegration: false/)
    expect(win).toMatch(/win\.setContentProtection\(opts\.contentProtection\)/)
    expect(win).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
    expect(win).toMatch(/'will-navigate', \(event\) => event\.preventDefault\(\)/)
    expect(win).toMatch(/'page-title-updated', \(event\) => event\.preventDefault\(\)/)
    expect(win).not.toMatch(/alwaysOnTop|setAlwaysOnTop/)
    expect(windowPolicy('home').alwaysOnTop).toBeNull()
    expect(windowPolicy('home').contentProtection).toBe('follows-setting')
    const feature = src('./features/home')
    expect(feature).toContain(
      "contentProtection: () => !devEnv('ASKTOTO_DISABLE_CP') && getSettings().contentProtection"
    )
    expect(feature).toContain('canOpen: () => getSettings().onboardingDone === true')
  })
})
