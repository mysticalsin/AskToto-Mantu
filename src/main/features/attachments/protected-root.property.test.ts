import fc from 'fast-check'
import { describe, it } from 'vitest'
import { createProtectedRootCheck } from './protected-root'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

const segment = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')), { minLength: 1, maxLength: 6 })
  .map((chars) => chars.join(''))

describe('createProtectedRootCheck properties (P5)', () => {
  it('matches only the root and its children, including NFC, case and separator variants', () => {
    console.log(`fast-check createProtectedRootCheck seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(segment, segment, (name, child) => {
        const root = `/tmp/prot-${name}/Métis`
        const inside = `${root}/${child}`
        const linux = createProtectedRootCheck(root, 'linux')
        if (linux(`${root}-dev/${child}`)) return false
        if (linux(`${root}${child}`)) return false
        if (!linux(inside)) return false
        if (!linux(`${root}//${child}`)) return false
        if (linux(inside.toUpperCase())) return false
        if (createProtectedRootCheck('', 'linux')(inside)) return false

        const mac = createProtectedRootCheck(root, 'darwin')
        if (!mac(inside.toUpperCase())) return false
        if (!mac(inside.normalize('NFD'))) return false
        if (!createProtectedRootCheck(root.normalize('NFD'), 'darwin')(inside)) return false
        if (mac(`${root}-dev/${child}`)) return false

        const winRoot = `C:\\prot\\${name}`
        const win = createProtectedRootCheck(winRoot, 'win32')
        if (!win(`C:/prot/${name}/${child}`)) return false
        if (!win(`c:\\PROT\\${name}\\${child}`)) return false
        if (!win(`\\\\?\\C:\\prot\\${name}\\${child}`)) return false
        if (!win(`//?/C:/prot/${name}/${child}`)) return false
        if (!win(`\\\\.\\C:\\prot\\${name}\\${child}`)) return false
        if (!win(`\\??\\C:\\prot\\${name}\\${child}`)) return false
        if (!win(`/??/C:/prot/${name}/${child}`)) return false
        if (win(`\\\\?\\C:\\prot\\${name}-dev\\${child}`)) return false
        if (win(`\\??\\C:\\prot\\${name}-dev\\${child}`)) return false

        // Unresolved Win32/NT device paths fail closed (true = refused as protected).
        const guid = '12345678-1234-1234-1234-123456789abc'
        if (!win(`\\\\?\\Volume{${guid}}\\prot\\${name}\\${child}`)) return false
        if (!win(`//?/Volume{${guid}}/prot/${name}/${child}`)) return false
        if (!win(`\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\prot\\${name}\\${child}`)) return false
        if (!win(`\\\\.\\GLOBALROOT\\Device\\HarddiskVolume1\\${child}`)) return false
        if (!win(`\\\\?\\GLOBALROOT\\??\\C:\\prot\\${name}\\${child}`)) return false
        if (!win(`\\??\\Volume{${guid}}\\prot\\${name}\\${child}`)) return false
        if (!win(`\\??\\GLOBALROOT\\Device\\HarddiskVolume1\\${child}`)) return false
        if (!win(`\\\\.\\HarddiskVolume1\\${child}`)) return false
        if (!win(`\\\\?\\C:prot\\${name}\\${child}`)) return false

        const unc = createProtectedRootCheck(`\\\\srv\\share\\${name}`, 'win32')
        if (!unc(`\\\\?\\UNC\\srv\\share\\${name}\\${child}`)) return false
        if (!unc(`\\??\\UNC\\srv\\share\\${name}\\${child}`)) return false
        if (unc(`\\\\?\\UNC\\srv\\share\\${name}-dev\\${child}`)) return false
        if (unc(`\\??\\UNC\\srv\\share\\${name}-dev\\${child}`)) return false
        if (!unc('\\\\?\\UNC\\onlyhost')) return false
        return !win(`C:\\prot\\${name}-dev\\${child}`)
      }),
      { numRuns: 1000, seed: SEED }
    )
  })
})
