import { describe, expect, it } from 'vitest'
import { osReportedDrive, resolveWindowsSystemRoot, WINDOWS_SYSTEM_ROOT_FALLBACK } from './windows-system-root'

/** W4: the Windows system directory never comes from a planted SystemRoot/windir alone. */
describe('resolveWindowsSystemRoot', () => {
  it('uses the fixed fallback when no environment value exists', () => {
    expect(resolveWindowsSystemRoot({})).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
    expect(WINDOWS_SYSTEM_ROOT_FALLBACK).toBe('C:\\Windows')
  })

  it('accepts the standard <drive>:\\Windows folder when SystemRoot, windir and SystemDrive agree', () => {
    expect(resolveWindowsSystemRoot({ SystemRoot: 'D:\\Windows', windir: 'D:\\WINDOWS', SystemDrive: 'D:' })).toBe(
      'D:\\Windows'
    )
    expect(resolveWindowsSystemRoot({ SystemRoot: 'C:\\Windows\\' })).toBe('C:\\Windows')
  })

  it('looks environment names up case-insensitively (Windows)', () => {
    expect(resolveWindowsSystemRoot({ SYSTEMROOT: 'E:\\Windows', WinDir: 'E:\\Windows' })).toBe('E:\\Windows')
  })

  it.each([
    ['an attacker folder', { SystemRoot: 'C:\\Users\\Public\\evil' }],
    ['a UNC share', { SystemRoot: '\\\\attacker\\share\\Windows' }],
    ['a relative path', { SystemRoot: 'Windows' }],
    ['a traversal', { SystemRoot: 'C:\\Windows\\..\\evil' }],
    ['a nested Windows folder', { SystemRoot: 'C:\\evil\\Windows' }],
    ['a device path', { SystemRoot: '\\\\?\\C:\\Windows' }],
    ['a NUL byte', { SystemRoot: 'C:\\Windows\0evil' }],
    ['an empty value', { SystemRoot: '' }]
  ])('refuses %s and falls back to C:\\Windows', (_name, env) => {
    expect(resolveWindowsSystemRoot(env)).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
  })

  it('refuses a disagreement between SystemRoot, windir and SystemDrive', () => {
    expect(resolveWindowsSystemRoot({ SystemRoot: 'D:\\Windows', windir: 'C:\\Windows' })).toBe(
      WINDOWS_SYSTEM_ROOT_FALLBACK
    )
    expect(resolveWindowsSystemRoot({ SystemRoot: 'D:\\Windows', SystemDrive: 'C:' })).toBe(
      WINDOWS_SYSTEM_ROOT_FALLBACK
    )
  })

  it('AUDIT3-N8: a non-C: root must be corroborated by a drive the OS (not the environment) reports', () => {
    const env = { SystemRoot: 'D:\\Windows', windir: 'D:\\Windows', SystemDrive: 'D:' }
    // the OS says the profile lives on C:, so a consistent environment-only D:\Windows is a planted value
    expect(resolveWindowsSystemRoot(env, 'C:')).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
    // the OS agrees with D:, so the genuine relocated layout is still honoured (any case)
    expect(resolveWindowsSystemRoot(env, 'd:')).toBe('D:\\Windows')
    // C:\Windows never needs corroboration
    expect(resolveWindowsSystemRoot({ SystemRoot: 'C:\\Windows' }, 'D:')).toBe('C:\\Windows')
    // an unusable OS value is treated as "cannot corroborate"
    expect(resolveWindowsSystemRoot(env, 'not-a-drive')).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
    expect(osReportedDrive('C:\\Users\\someone')).toBe('C:')
    expect(osReportedDrive('\\\\server\\share\\home')).toBeUndefined()
    expect(osReportedDrive(undefined)).toBeUndefined()
  })

  it('a planted windir cannot win over a valid SystemRoot', () => {
    expect(resolveWindowsSystemRoot({ SystemRoot: 'C:\\Windows', windir: 'C:\\evil' })).toBe(
      WINDOWS_SYSTEM_ROOT_FALLBACK
    )
  })
})
