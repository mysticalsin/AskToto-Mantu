import { describe, expect, it } from 'vitest'
import { LONG_PROFILE_THRESHOLD, chromiumProfilePath } from './profile-path'

const long = (base: string) => `${base}\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`

describe('chromiumProfilePath (WIN-LONGPATH)', () => {
  it('leaves short paths and non-Windows platforms untouched', () => {
    expect(chromiumProfilePath('C:\\Users\\a\\AppData\\Roaming\\Metis', 'win32')).toBe(
      'C:\\Users\\a\\AppData\\Roaming\\Metis'
    )
    expect(chromiumProfilePath(long('/home/a'), 'linux')).toBe(long('/home/a'))
    expect(chromiumProfilePath(long('/Users/a'), 'darwin')).toBe(long('/Users/a'))
  })

  it('gives a long drive path the verbatim prefix so Chromium can create its lock file past MAX_PATH', () => {
    expect(chromiumProfilePath(long('C:\\acc-lp\\mode0'), 'win32')).toBe(`\\\\?\\${long('C:\\acc-lp\\mode0')}`)
  })

  it('normalises forward slashes and a trailing separator before prefixing', () => {
    const forward = `C:/acc/${'d'.repeat(LONG_PROFILE_THRESHOLD)}/`
    expect(chromiumProfilePath(forward, 'win32')).toBe(`\\\\?\\C:\\acc\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`)
  })

  it('maps a long UNC path to the verbatim UNC form', () => {
    const unc = `\\\\server\\share\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(chromiumProfilePath(unc, 'win32')).toBe(`\\\\?\\UNC\\server\\share\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`)
  })

  it('never double-prefixes and leaves relative paths and device paths alone', () => {
    const prefixed = `\\\\?\\${long('C:\\x')}`
    expect(chromiumProfilePath(prefixed, 'win32')).toBe(prefixed)
    const device = `\\\\.\\${long('C:\\x')}`
    expect(chromiumProfilePath(device, 'win32')).toBe(device)
    const relative = 'd'.repeat(LONG_PROFILE_THRESHOLD + 5)
    expect(chromiumProfilePath(relative, 'win32')).toBe(relative)
  })
})
