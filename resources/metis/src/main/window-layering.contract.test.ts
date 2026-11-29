import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { NATIVE_WINDOW_MATRIX } from '../shared/window-layering'
import { HUD_ALWAYS_ON_TOP_LEVEL } from './features/dictation-capture/hud-geometry'

/**
 * R038 / G47: the real `new BrowserWindow` creation sites must match the typed layering and capture matrix.
 * A new window, a dropped setContentProtection call or a changed always-on-top level fails here until the matrix
 * (src/shared/window-layering.ts) is updated on purpose. content-protection.contract.test.ts holds the toggle
 * behaviour; this file holds the policy table to the code.
 */
const MAIN = __dirname
const MODULES = [
  'index',
  'intelligence',
  'windows/permission-helper-window',
  'windows/annotation-window',
  'windows/task-browser-window',
  'windows/home-window',
  'windows/connector-confirm-window',
  'windows/coach-window',
  'windows/dictation-hud-window'
] as const
const mod = (name: string): string => readModuleSource(MAIN, `./${name}`).text
const sources = new Map<string, string>(MODULES.map((m) => [m, mod(m)]))
const NEW_WINDOW = /(?:const\s+|let\s+|var\s+)?([A-Za-z_$][\w$]*)\s*=\s*new BrowserWindow\(/g

function optionsBlock(source: string, from: number): string {
  const open = source.indexOf('{', from)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1)
  }
  return source.slice(open)
}

describe('native windows follow the layering and capture matrix (R038)', () => {
  it('the BrowserWindow creation sites are exactly the matrix rows', () => {
    const found: string[] = []
    for (const [file, source] of sources) {
      for (const m of source.matchAll(NEW_WINDOW)) found.push(`${file}: ${m[1]}`)
    }
    const declared = NATIVE_WINDOW_MATRIX.map((w) => `${w.site.module}: ${w.site.variable}`)
    expect(found.sort()).toEqual(declared.sort())
  })

  for (const row of NATIVE_WINDOW_MATRIX) {
    it(`${row.id}: protection, visibility and level match the matrix`, () => {
      const source = sources.get(row.site.module)
      expect(source, row.site.module).toBeDefined()
      const src = source as string
      const site = [...src.matchAll(NEW_WINDOW)].find((m) => m[1] === row.site.variable)
      expect(site).toBeDefined()
      const options = optionsBlock(src, (site?.index ?? 0) + (site?.[0].length ?? 0) - 1)
      const v = row.site.variable
      const protects = new RegExp(`\\b${v}\\??\\.setContentProtection\\(`).test(src)
      // A literal level, or the one named constant the capture HUD takes its level from.
      const level = [
        ...src.matchAll(
          new RegExp(`\\b${v}\\??\\.setAlwaysOnTop\\(\\s*true,\\s*(?:'(\\w[\\w-]*)'|(HUD_ALWAYS_ON_TOP_LEVEL))`, 'g')
        )
      ].map((m) => (m[2] ? HUD_ALWAYS_ON_TOP_LEVEL : m[1]))
      const hasAlwaysOnTopOption = /alwaysOnTop:\s*true/.test(options)

      if (row.composited) {
        expect(protects, 'setContentProtection is called on this window').toBe(true)
      } else {
        expect(options).toMatch(/show:\s*false/)
        expect(protects).toBe(false)
        expect(level).toEqual([])
        expect(hasAlwaysOnTopOption).toBe(false)
      }
      // The permission helper reads its level from the matrix itself; the others set a literal level here.
      if (row.id === 'permission-helper') expect(src).toMatch(/windowPolicy\('permission-helper'\)\.alwaysOnTop/)
      if (row.alwaysOnTop === null) expect(level).toEqual([])
    })
  }

  it('the overlay takes the screen-saver level and the one content-protection decision', () => {
    const index = sources.get('index') as string
    expect(index).toMatch(/w\.setAlwaysOnTop\(true, 'screen-saver', windowPolicy\('overlay'\)\.relativeLevel/)
    expect(index).toMatch(/win\.setAlwaysOnTop\(true, 'screen-saver', windowPolicy\('overlay'\)\.relativeLevel/)
    expect(index).toMatch(/win\.setContentProtection\(contentProtectionOn\(\)\)/)
  })

  it('the annotation window is protected unconditionally and takes the matrix level', () => {
    const src = sources.get('windows/annotation-window') as string
    expect(src).toMatch(/win\.setContentProtection\(true\)/)
    expect(src).toMatch(/win\.setAlwaysOnTop\(true, 'screen-saver', windowPolicy\('annotation'\)\.relativeLevel/)
  })

  it('every always-on-top window passes the matrix relativeLevel (T1131-024)', () => {
    for (const row of NATIVE_WINDOW_MATRIX.filter((item) => item.alwaysOnTop !== null)) {
      const src = sources.get(row.site.module) as string
      expect(src, row.id).toMatch(new RegExp(`windowPolicy\\('${row.id}'\\)\\.relativeLevel`))
      expect(row.relativeLevel, row.id).toEqual(expect.any(Number))
    }
  })

  it('the Intelligence dashboard and the permission helper take the same setting, not a literal', () => {
    expect(sources.get('intelligence')).toMatch(/intelWin\.setContentProtection\(intelCpOn\(\)\)/)
    expect(sources.get('windows/permission-helper-window')).toMatch(
      /win\.setContentProtection\(opts\.contentProtection\)/
    )
    const ipc = mod('ipc/permission-helper-ipc')
    expect(ipc).toMatch(/contentProtection: !devEnv\('ASKTOTO_DISABLE_CP'\) && getSettings\(\)\.contentProtection/)
  })

  it('the coach window is excluded from capture even when Hide from screen capture is off', () => {
    const row = NATIVE_WINDOW_MATRIX.find((w) => w.id === 'coach')
    expect(row).toMatchObject({
      composited: true,
      contentProtection: 'always',
      appearsInCaptureWhenProtected: false,
      appearsInCaptureWhenUnprotected: false
    })
    const ipc = mod('ipc/coach-edge-ipc')
    expect(ipc).toContain("const coachCpOn = (): boolean => !devEnv('ASKTOTO_DISABLE_CP')")
    expect(ipc).not.toContain("coachCpOn = (): boolean => !devEnv('ASKTOTO_DISABLE_CP') && getSettings()")
  })

  it('the dictation capture HUD is protected unconditionally and takes the screen-saver level', () => {
    const src = sources.get('windows/dictation-hud-window') as string
    expect(src).toMatch(/created\.setContentProtection\(true\)/)
    expect(src).toMatch(
      /created\.setAlwaysOnTop\(\s*true,\s*HUD_ALWAYS_ON_TOP_LEVEL,\s*windowPolicy\('dictation-hud'\)\.relativeLevel/
    )
    expect(HUD_ALWAYS_ON_TOP_LEVEL).toBe('screen-saver')
    const row = NATIVE_WINDOW_MATRIX.find((w) => w.id === 'dictation-hud')
    expect(row).toMatchObject({ composited: true, contentProtection: 'always', alwaysOnTop: HUD_ALWAYS_ON_TOP_LEVEL })
    expect(row?.appearsInCaptureWhenUnprotected).toBe(false)
  })
})
