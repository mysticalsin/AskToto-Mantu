import { describe, expect, it } from 'vitest'
import { LONG_PROFILE_THRESHOLD, chromiumProfilePath, withoutVerbatimPrefix } from './profile-path'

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

  it('prefixes a drive path at 160 characters and leaves 159 unprefixed', () => {
    const drive = (length: number) => `C:\\${'a'.repeat(length - 3)}`
    const under = drive(LONG_PROFILE_THRESHOLD - 1)
    const exact = drive(LONG_PROFILE_THRESHOLD)
    expect(under).toHaveLength(159)
    expect(exact).toHaveLength(160)
    expect(chromiumProfilePath(under, 'win32')).toBe(under)
    expect(chromiumProfilePath(exact, 'win32')).toBe(`\\\\?\\${exact}`)
    expect(chromiumProfilePath(exact, 'darwin')).toBe(exact)
    expect(chromiumProfilePath(exact, 'linux')).toBe(exact)
  })

  it('prefixes a UNC path at 160 characters with the verbatim UNC form', () => {
    const head = '\\\\server\\share\\'
    const unc = `${head}${'u'.repeat(LONG_PROFILE_THRESHOLD - head.length)}`
    expect(unc).toHaveLength(160)
    expect(chromiumProfilePath(unc, 'win32')).toBe(`\\\\?\\UNC\\${unc.slice(2)}`)
  })

  it('leaves an empty path, a 160-character relative path, and a 160-character device path alone', () => {
    expect(chromiumProfilePath('', 'win32')).toBe('')
    const relative = 'r'.repeat(LONG_PROFILE_THRESHOLD)
    expect(chromiumProfilePath(relative, 'win32')).toBe(relative)
    const device = `\\\\.\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(device.length).toBeGreaterThanOrEqual(LONG_PROFILE_THRESHOLD)
    expect(chromiumProfilePath(device, 'win32')).toBe(device)
    const already = `\\\\?\\C:\\${'a'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(chromiumProfilePath(already, 'win32')).toBe(already)
  })

  it('strips a verbatim prefix for shell and comparisons, and leaves device paths unchanged', () => {
    expect(withoutVerbatimPrefix('\\\\?\\C:\\acc\\x')).toBe('C:\\acc\\x')
    expect(withoutVerbatimPrefix('\\\\?\\UNC\\server\\share\\x')).toBe('\\\\server\\share\\x')
    expect(withoutVerbatimPrefix('\\\\.\\C:\\x')).toBe('\\\\.\\C:\\x')
    expect(withoutVerbatimPrefix('C:\\short')).toBe('C:\\short')
    expect(withoutVerbatimPrefix('')).toBe('')
  })

  it('resolves dot segments before prefixing a long drive path', () => {
    const messy = `C:\\acc\\sub\\..\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(chromiumProfilePath(messy, 'win32')).toBe(`\\\\?\\C:\\acc\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`)
  })
})
