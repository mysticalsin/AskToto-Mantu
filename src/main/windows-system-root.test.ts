import { describe, expect, it } from 'vitest'
import { resolveWindowsSystemRoot, WINDOWS_SYSTEM_ROOT_FALLBACK } from './windows-system-root'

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
    expect(resolveWindowsSystemRoot({ SystemRoot: 'D:\\Windows', SystemDrive: 'C:' })).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
  })

  it('a planted windir cannot win over a valid SystemRoot', () => {
    expect(resolveWindowsSystemRoot({ SystemRoot: 'C:\\Windows', windir: 'C:\\evil' })).toBe(
      WINDOWS_SYSTEM_ROOT_FALLBACK
    )
  })
})
