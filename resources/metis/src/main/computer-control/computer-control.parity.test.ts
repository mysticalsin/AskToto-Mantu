import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DENIED_COMPUTER_BUNDLE_IDS, isDeniedComputerApp } from './computer-control'

const helperDir = join(process.cwd(), 'native', 'mac-helper')
const read = (file: string): string => readFileSync(join(helperDir, file), 'utf8').replace(/\r\n/g, '\n')
const swift = read('ComputerControl.swift')
const mainSwift = read('main.swift')

function swiftSet(source: string, name: string): string[] {
  const start = source.indexOf(`let ${name}`)
  expect(start).toBeGreaterThan(-1)
  const open = source.indexOf('[', source.indexOf('=', start))
  const close = source.indexOf(']', open)
  return [...source.slice(open, close).matchAll(/"([^"]+)"/g)].map((m) => m[1] as string)
}

describe('computer control never-drive list: TypeScript and Swift stay in parity (S-02)', () => {
  it('TS list equals the helper deny set plus the shared terminal list', () => {
    const helper = new Set([...swiftSet(swift, 'ccDeniedBundleIds'), ...swiftSet(mainSwift, 'axTerminalBundleIds')])
    expect(new Set(DENIED_COMPUTER_BUNDLE_IDS)).toEqual(helper)
  })

  it('the helper reuses axTerminalBundleIds instead of copying it', () => {
    expect(swift).toMatch(/axTerminalBundleIds\.contains\(bundleId\)/)
  })

  it.each([
    'com.apple.Terminal',
    'com.googlecode.iterm2',
    'com.1password.1password',
    'com.bitwarden.desktop',
    'com.apple.keychainaccess',
    'com.apple.ScriptEditor2',
    'com.apple.Automator',
    'com.apple.ActivityMonitor',
    'org.keepassxc.keepassxc',
    'com.mantu.asktoto.qa'
  ])('refuses %s', (bundleId) => {
    expect(isDeniedComputerApp(bundleId)).toBe(true)
  })

  it('still allows an ordinary app', () => {
    expect(isDeniedComputerApp('com.apple.TextEdit')).toBe(false)
  })
})

describe('computer control helper act and request-line guards (S-03, S-16)', () => {
  it('ccAct refuses not_frontmost unless the bound window is still the frontmost focused window', () => {
    const act = swift.slice(swift.indexOf('func ccAct('))
    expect(act).toContain('ccBoundWindowIsFrontmost(binding, app: appElement)')
    expect(act).toContain('"not_frontmost"')
    const guardBody = swift.slice(swift.indexOf('func ccBoundWindowIsFrontmost'), swift.indexOf('func ccAct('))
    expect(guardBody).toContain('front.processIdentifier == binding.pid')
    expect(guardBody).toContain('CFEqual(current, binding.window)')
  })

  it('reads the request line with a bound, never readLine', () => {
    const serve = swift.slice(swift.indexOf('func runAxControl'))
    expect(serve).toContain('ccReadBoundedLine()')
    expect(serve).not.toContain('readLine(')
  })
})

describe('macOS dictation guards (S-12, S-13)', () => {
  it('strips line breaks and control characters on every target; only the trailing trim is terminal-only', () => {
    expect(mainSwift).toContain('let text = terminalSafe(request.text, trimTrailing: terminal)')
    expect(mainSwift).toContain('if trimTrailing { while let last = out.last, last == " " { out.removeLast() } }')
    expect(mainSwift).not.toContain('terminal ? terminalSafe(')
  })

  it('treats a text field that names itself a password as secure, like Windows', () => {
    const pattern = mainSwift.match(/let axSecretLabelPattern = "([^"\n]+)"/)?.[1] ?? ''
    for (const word of ['pass(word|code|phrase)', 'secret', 'security code', 'card number', 'cvv']) {
      expect(pattern).toContain(word)
    }
    const resolve = mainSwift.slice(mainSwift.indexOf('func resolveFocusedElement'))
    expect(resolve).toMatch(/\|\| namesSecret\n/)
    expect(resolve).toContain('axSecretLabelPattern')
  })
})
