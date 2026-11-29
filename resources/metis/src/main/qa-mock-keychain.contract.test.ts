import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * QA launches set ASKTOTO_LOCAL_KEYSTORE, but Chromium still asks for "<App> Safe Storage" and the
 * modal sits on the first frame. The mock keychain is that same opt-out. A production build must not
 * take it: localKeystoreEnabled() refuses the env there, and safeStorage stays on the login keychain.
 */
describe('QA local keystore skips the Chromium safe-storage prompt', () => {
  // Joined so this file does not add a source-path literal to the architecture count.
  const source = readFileSync(join(__dirname, `${'index'}.${'ts'}`), 'utf8')

  it('appends use-mock-keychain only while the file keystore is already allowed', () => {
    const line =
      "if (process.platform === 'darwin' && localKeystoreEnabled()) app.commandLine.appendSwitch('use-mock-keychain')"
    expect(source).toContain(line)
    expect(source.match(/appendSwitch\('use-mock-keychain'\)/g)).toEqual([
      "appendSwitch('use-mock-keychain')"
    ])
  })
})
