import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { adaptAcceleratorForPlatform, isSafeAccelerator } from './accelerator'

const PLATFORMS: readonly NodeJS.Platform[] = ['darwin', 'win32', 'linux']
const MOD_POOL = [
  'Command',
  'Cmd',
  'Control',
  'Ctrl',
  'CommandOrControl',
  'CmdOrCtrl',
  'Alt',
  'Option',
  'Shift',
  'Super',
  'Meta'
] as const
const SAFE_MAIN_KEYS = ['A', 'S', 'K', 'F5', 'Return', 'Up', 'Left', '\\', '+'] as const

describe('accelerator invariants (fast-check)', () => {
  it('adaptAcceleratorForPlatform is idempotent and preserves safety on every platform', () => {
    const modsArb = fc.array(fc.constantFrom(...MOD_POOL), { minLength: 1, maxLength: 4 })
    const keyArb = fc.constantFrom(...SAFE_MAIN_KEYS)
    const platformArb = fc.constantFrom(...PLATFORMS)

    fc.assert(
      fc.property(modsArb, keyArb, platformArb, (mods, key, platform) => {
        const accel = [...mods, key].join('+')
        const once = adaptAcceleratorForPlatform(accel, platform)
        const twice = adaptAcceleratorForPlatform(once, platform)
        expect(twice).toBe(once)
        expect(isSafeAccelerator(once)).toBe(true)
        if (key === '+') {
          expect(once.endsWith('++')).toBe(true)
        }
      }),
      { seed: 20261224, numRuns: 200 }
    )
  })

  it('deduplicates Command, Cmd, CommandOrControl, CmdOrCtrl, Super, and Meta aliases on macOS', () => {
    const cmdAliases = ['Command', 'Cmd', 'CommandOrControl', 'CmdOrCtrl', 'Super', 'Meta'] as const
    const aliasSubset = fc.array(fc.constantFrom(...cmdAliases), { minLength: 2, maxLength: 5 })
    const keyArb = fc.constantFrom(...SAFE_MAIN_KEYS)

    fc.assert(
      fc.property(aliasSubset, keyArb, (aliases, key) => {
        const accel = [...aliases, 'Shift', key].join('+')
        const adapted = adaptAcceleratorForPlatform(accel, 'darwin')
        // Strip trailing literal '+' main key before counting modifier tokens
        const modPortion = key === '+' ? adapted.slice(0, -2) : adapted.slice(0, adapted.lastIndexOf('+'))
        const mods = modPortion.split('+')
        const cmdCount = mods.filter((m) =>
          /^(?:command|cmd|commandorcontrol|cmdorctrl|super|meta)$/i.test(m)
        ).length
        expect(cmdCount).toBe(1)
        expect(isSafeAccelerator(adapted)).toBe(true)
      }),
      { seed: 20261225, numRuns: 150 }
    )
  })

  it('preserves trailing + key in Cmd+Shift++ across all platforms', () => {
    expect(adaptAcceleratorForPlatform('Cmd+Shift++', 'darwin')).toBe('Cmd+Shift++')
    expect(adaptAcceleratorForPlatform('Cmd+Shift++', 'win32')).toBe('CommandOrControl+Shift++')
    expect(adaptAcceleratorForPlatform('Cmd+Shift++', 'linux')).toBe('CommandOrControl+Shift++')
    expect(isSafeAccelerator('Cmd+Shift++')).toBe(true)
    expect(isSafeAccelerator('Ctrl+')).toBe(false)
  })
})
