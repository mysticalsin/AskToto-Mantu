import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { adaptAcceleratorForPlatform, isSafeAccelerator, shortcutRefusal } from './accelerator'
import { DEFAULT_SHORTCUTS } from './ipc'

/**
 * MQA-184 — the Settings → Shortcuts recorder trapped keyboard focus, and Shift+Tab did not escape it but
 * COMMITTED: 'Shift+Tab' was persisted and registered as an OS-global accelerator, so reverse-tab navigation
 * was swallowed everywhere for as long as Métis ran. The recorder no longer produces it (pinned in
 * src/renderer/src/components/Settings.key-recorder.test.ts), and main no longer binds it either — an
 * already-persisted or hand-edited settings.json must not be able to take a navigation key hostage.
 */
describe('isSafeAccelerator (MQA-184)', () => {
  it('rejects a navigation key, with or without modifiers (MQA-184)', () => {
    expect(isSafeAccelerator('Shift+Tab')).toBe(false)
    expect(isSafeAccelerator('Tab')).toBe(false)
    expect(isSafeAccelerator('CommandOrControl+Alt+tab')).toBe(false)
  })

  it('rejects a bare key, which would fire on ordinary typing (MQA-184)', () => {
    expect(isSafeAccelerator('A')).toBe(false)
    expect(isSafeAccelerator('Return')).toBe(false)
  })

  it('rejects a lone modifier or a malformed string (MQA-184)', () => {
    expect(isSafeAccelerator('CommandOrControl+Shift')).toBe(false)
    expect(isSafeAccelerator('')).toBe(false)
    expect(isSafeAccelerator('Ctrl+')).toBe(false)
    expect(isSafeAccelerator('NotAModifier+A')).toBe(false)
  })

  it('accepts every shipped default binding (MQA-184)', () => {
    for (const accel of Object.values(DEFAULT_SHORTCUTS)) {
      if (!accel) continue // '' is the unbind sentinel — registerShortcuts skips it before the guard
      expect(isSafeAccelerator(accel), accel).toBe(true)
    }
  })

  it('accepts the combos the recorder can produce (MQA-184)', () => {
    expect(isSafeAccelerator('CommandOrControl+Shift+Return')).toBe(true)
    expect(isSafeAccelerator('Alt+Shift+Up')).toBe(true)
    expect(isSafeAccelerator('CommandOrControl+\\')).toBe(true) // the shipped 'hide' binding
    expect(isSafeAccelerator('CommandOrControl+Alt+F5')).toBe(true)
  })
})

describe('shortcutRefusal: what the recorder does not take', () => {
  it('refuses Shift with a key that types something', () => {
    for (const accel of ['Shift+A', 'Shift+7', 'Shift+/', 'Shift++', 'Shift+Space']) {
      expect(shortcutRefusal(accel, 'darwin'), accel).toContain('ordinary typing')
    }
    expect(shortcutRefusal('Shift+F5', 'darwin')).toBeNull()
  })

  it('refuses the usual editing and window combinations, with one modifier', () => {
    for (const key of ['A', 'C', 'V', 'X', 'Z', 'Y', 'S', 'Q', 'W', 'N', 'O', 'P', 'F', 'T', 'R', 'H', 'M', ',']) {
      for (const mod of ['CommandOrControl', 'Control', 'Alt']) {
        expect(shortcutRefusal(`${mod}+${key}`, 'win32'), `${mod}+${key}`).toContain('second modifier')
      }
    }
    expect(shortcutRefusal('Alt+F4', 'win32')).toContain('second modifier')
    expect(shortcutRefusal('CommandOrControl+Space', 'darwin')).toContain('second modifier')
    expect(shortcutRefusal('CommandOrControl+Space', 'win32')).toBeNull()
  })

  it('never sends a Mac user from Command with Q to the log-out combination', () => {
    for (const accel of ['CommandOrControl+Q', 'CommandOrControl+Shift+Q', 'Command+Alt+Shift+Q']) {
      const said = shortcutRefusal(accel, 'darwin')
      expect(said, accel).toContain('log out')
      expect(said, accel).not.toContain('Shift')
    }
    expect(shortcutRefusal('CommandOrControl+Alt+Q', 'darwin')).toBeNull()
    expect(shortcutRefusal('CommandOrControl+Shift+Q', 'win32')).toBeNull()
  })

  it('takes two modifiers, other single ones and every shipped default', () => {
    for (const accel of ['CommandOrControl+Shift+C', 'CommandOrControl+\\', 'Alt+K', 'CommandOrControl+F5', '']) {
      expect(shortcutRefusal(accel, 'darwin'), accel).toBeNull()
    }
    for (const platform of ['darwin', 'win32'] as const) {
      for (const accel of Object.values(DEFAULT_SHORTCUTS)) {
        expect(shortcutRefusal(adaptAcceleratorForPlatform(accel, platform), platform), accel).toBeNull()
      }
    }
  })

  it('leaves a stored binding working: only the recorder refuses', () => {
    expect(isSafeAccelerator('CommandOrControl+C')).toBe(true)
  })
})

const mainSrc = readFileSync(join(__dirname, '..', 'main', 'index.ts'), 'utf8')
const registerShortcuts = mainSrc.slice(
  mainSrc.indexOf('function registerShortcuts()'),
  mainSrc.indexOf('let notifTimer')
)

describe('registerShortcuts refuses an unsafe stored accelerator (MQA-184)', () => {
  it('validates the accelerator before handing it to globalShortcut.register (MQA-184)', () => {
    const guardIdx = registerShortcuts.indexOf('isSafeAccelerator(accel)')
    const registerIdx = registerShortcuts.indexOf('globalShortcut.register(accel')
    expect(guardIdx).toBeGreaterThan(-1)
    expect(registerIdx).toBeGreaterThan(guardIdx)
  })

  it('surfaces the rejection in the Settings failures banner instead of failing silently (MQA-184)', () => {
    const guardIdx = registerShortcuts.indexOf('isSafeAccelerator(accel)')
    expect(registerShortcuts.slice(guardIdx, guardIdx + 300)).toContain('shortcutFailures.push({ action, accel })')
  })
})

describe('adaptAcceleratorForPlatform', () => {
  it('adapts Windows Super bindings to CommandOrControl on macOS', () => {
    expect(adaptAcceleratorForPlatform('Super+Shift+S', 'darwin')).toBe('CommandOrControl+Shift+S')
    expect(adaptAcceleratorForPlatform('Option+Left', 'darwin')).toBe('Alt+Left')
    expect(adaptAcceleratorForPlatform('Control+Command+A', 'darwin')).toBe('Control+Command+A')
  })

  it('adapts macOS Command and Control+Command bindings safely on Windows and Linux', () => {
    expect(adaptAcceleratorForPlatform('Command+Shift+S', 'win32')).toBe('CommandOrControl+Shift+S')
    expect(adaptAcceleratorForPlatform('Control+Command+A', 'win32')).toBe('Control+Alt+A')
    expect(adaptAcceleratorForPlatform('Control+Command+A', 'linux')).toBe('Control+Alt+A')
    expect(adaptAcceleratorForPlatform('Option+Shift+H', 'win32')).toBe('Alt+Shift+H')
  })
})
