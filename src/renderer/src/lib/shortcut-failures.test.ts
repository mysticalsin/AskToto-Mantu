import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { displayAccelerator, isMac } from './keys'
import { createShortcutFailureAnnouncer, shortcutFailureMessage } from './shortcut-failures'

const plain = (a: string): string => a
const hide = { action: 'hide', accel: 'CommandOrControl+Shift+H' }
const listen = { action: 'toggle-listen', accel: 'Control+Alt+L' }
const DESTINATION = 'Shortcuts → Keyboard shortcuts'
const ONE =
  'Show / hide shortcut CommandOrControl+Shift+H is used by another app. ' +
  'Choose a different one in Shortcuts → Keyboard shortcuts.'
const MANY =
  'Show / hide shortcut CommandOrControl+Shift+H and 1 more are used by another app. ' +
  'Choose different ones in Shortcuts → Keyboard shortcuts.'

function expectIdentity(message: string | null): void {
  expect(message).toContain(DESTINATION)
  expect(message).not.toContain('Settings → Shortcuts')
  expect(message ?? '').not.toMatch(/Settings\s*→\s*Shortcuts/)
}

describe('shortcutFailureMessage (D10-5)', () => {
  it('names the action and keys and points at Identity, under Keyboard shortcuts', () => {
    expect(shortcutFailureMessage([hide], plain)).toBe(ONE)
  })

  it('names the first failure and counts the rest', () => {
    expect(shortcutFailureMessage([hide, listen], plain)).toBe(MANY)
  })

  it('counts every extra failure and still names Identity, not a Shortcuts tab', () => {
    const ask = { action: 'ask', accel: 'F1' }
    const msg = shortcutFailureMessage([hide, listen, ask], plain)
    expect(msg).toContain('and 2 more are used by another app')
    expectIdentity(msg)
  })

  it('has no message for an empty list', () => {
    expect(shortcutFailureMessage([], plain)).toBeNull()
  })

  it('has no message for a missing list', () => {
    expect(shortcutFailureMessage(null as never, plain)).toBeNull()
    expect(shortcutFailureMessage(undefined as never, plain)).toBeNull()
  })

  it('falls back to the raw action id when it has no label', () => {
    const msg = shortcutFailureMessage([{ action: 'mystery', accel: 'F13' }], plain)
    expect(msg).toContain('mystery shortcut F13')
    expectIdentity(msg)
  })

  it('does not read Object.prototype when the action id is constructor, toString, or __proto__', () => {
    const ctor = shortcutFailureMessage([{ action: 'constructor', accel: 'F13' }], plain)
    const asText = shortcutFailureMessage([{ action: 'toString', accel: 'F14' }], plain)
    const proto = shortcutFailureMessage([{ action: '__proto__', accel: 'F15' }], plain)
    expect(ctor).toContain('constructor shortcut F13')
    expect(ctor).not.toContain('function')
    expect(asText).toContain('toString shortcut F14')
    expect(asText).not.toContain('native code')
    expect(proto).toContain('__proto__ shortcut F15')
    expect(proto).not.toContain('[object Object]')
    expectIdentity(ctor)
    expectIdentity(asText)
    expectIdentity(proto)
  })

  it('names General when the action id and accelerator are blank', () => {
    expect(shortcutFailureMessage([{ action: '   ', accel: '' }], plain)).toBe(
      'A shortcut is used by another app. Choose a different one in Shortcuts → Keyboard shortcuts.'
    )
  })

  it('skips a hole and a row with no action, and does not print undefined', () => {
    const missingAccel = shortcutFailureMessage([{ action: 'hide' } as never], plain)
    expect(missingAccel).toBe(
      'Show / hide shortcut is used by another app. Choose a different one in Shortcuts → Keyboard shortcuts.'
    )
    expect(shortcutFailureMessage([{} as never], plain)).toBeNull()
    const withHole = shortcutFailureMessage([null as never, hide], plain)
    expect(withHole).toContain('Show / hide shortcut CommandOrControl+Shift+H')
    expect(withHole).not.toContain('undefined')
    expectIdentity(withHole)
  })

  it('keeps the Identity destination for mac glyphs and Windows words', () => {
    const mac = (a: string): string =>
      a
        .replace(/CommandOrControl/g, '⌘')
        .replace(/Shift/g, '⇧')
        .replace(/\+/g, '')
    const win = (a: string): string => a.replace(/CommandOrControl/g, 'Ctrl')
    const macMsg = shortcutFailureMessage([hide], mac)
    const winMsg = shortcutFailureMessage([hide], win)
    expect(macMsg).toContain('⌘⇧H')
    expect(winMsg).toContain('Ctrl+Shift+H')
    expectIdentity(macMsg)
    expectIdentity(winMsg)
  })

  it('uses the Shortcuts tab label and the Keyboard shortcuts section title', () => {
    const tabs = readModuleSource(__dirname, '../features/settings/settings-tabs').text
    const root = readModuleSource(__dirname, '../features/settings/SettingsRoot').text
    expect(tabs).toMatch(/id: 'shortcuts'[\s\S]{0,120}label: 'Shortcuts'/)
    expect(root).toContain('title="Keyboard shortcuts"')
    expectIdentity(shortcutFailureMessage([hide], plain))
  })

  it('trims a padded action id before the label lookup and treats it as that action', () => {
    const padded = { action: ' hide ', accel: hide.accel }
    const msg = shortcutFailureMessage([padded], plain)
    expect(msg).toContain('Show / hide shortcut CommandOrControl+Shift+H')
    expectIdentity(msg)
    const announce = createShortcutFailureAnnouncer(plain)
    expect(announce([padded])).toContain('Show / hide')
    expect(announce([hide])).toBeNull()
  })

  it('uses the platform formatter by default and still names Identity', () => {
    const msg = shortcutFailureMessage([hide])
    expect(msg).toContain(displayAccelerator(hide.accel))
    expect(msg).toContain(isMac ? '⌘+⇧+H' : 'Ctrl+Shift+H')
    expectIdentity(msg)
  })

  it('does not say Settings then Shortcuts for a long list', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ action: `custom-${i}`, accel: `F${i}` }))
    many[0] = hide
    const msg = shortcutFailureMessage(many, plain)
    expect(msg).toContain('and 11 more')
    expect(msg).toContain('Shortcuts → Keyboard shortcuts')
    expect(msg).toContain('Keyboard shortcuts')
    expect(msg ?? '').not.toMatch(/Settings\s*→\s*Shortcuts/)
  })
})

describe('createShortcutFailureAnnouncer (D10-5)', () => {
  it('announces a failure set once per session, in any order', () => {
    const announce = createShortcutFailureAnnouncer(plain)
    expectIdentity(announce([hide, listen]))
    expect(announce([listen, hide])).toBeNull()
    expect(announce([hide, listen])).toBeNull()
  })

  it('announces again when the set changes, and never for an empty set', () => {
    const announce = createShortcutFailureAnnouncer(plain)
    expect(announce([])).toBeNull()
    expectIdentity(announce([hide]))
    expectIdentity(announce([hide, listen]))
    expect(announce([])).toBeNull()
  })

  it('a missing list does not swallow the next real failure', () => {
    const announce = createShortcutFailureAnnouncer(plain)
    expect(announce(null as never)).toBeNull()
    expect(announce(undefined as never)).toBeNull()
    expectIdentity(announce([hide]))
  })

  it('treats a hole beside a real failure as that one failure', () => {
    const announce = createShortcutFailureAnnouncer(plain)
    expectIdentity(announce([null as never, hide]))
    expect(announce([hide])).toBeNull()
  })

  it('two announcers do not share a seen set', () => {
    const first = createShortcutFailureAnnouncer(plain)
    const second = createShortcutFailureAnnouncer(plain)
    expectIdentity(first([hide]))
    expectIdentity(second([hide]))
  })
})
