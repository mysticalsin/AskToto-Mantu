import { describe, expect, it } from 'vitest'
import {
  loaderReportedSystemRoot,
  osReportedDrive,
  resolveWindowsSystemRoot,
  resolveWindowsSystemRootForHost,
  WINDOWS_SYSTEM_ROOT_FALLBACK,
  windowsUnderRoot
} from './windows-system-root'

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

describe('resolveWindowsSystemRootForHost (PR633 review: Windows on D: with the profile elsewhere)', () => {
  const dEnv = {
    SystemRoot: 'D:\\Windows',
    windir: 'D:\\Windows',
    SystemDrive: 'D:'
  }

  it('honours D:\\Windows when the OS loader loaded ntdll from D:\\Windows\\System32, even with the profile on C: or a share', () => {
    const loaded = ['C:\\Program Files\\Metis\\Metis.exe', 'D:\\Windows\\SYSTEM32\\ntdll.dll']
    expect(resolveWindowsSystemRootForHost(dEnv, 'C:\\Users\\someone', loaded)).toBe('D:\\Windows')
    expect(resolveWindowsSystemRootForHost(dEnv, '\\\\server\\share\\home', loaded)).toBe('D:\\Windows')
  })

  it('the loader-reported root wins over a planted but self-consistent environment', () => {
    const loaded = ['C:\\Windows\\System32\\ntdll.dll']
    expect(resolveWindowsSystemRootForHost(dEnv, 'D:\\Users\\someone', loaded)).toBe('C:\\Windows')
    expect(resolveWindowsSystemRootForHost({}, undefined, loaded)).toBe('C:\\Windows')
  })

  it('falls back to the environment + home-drive corroboration when the loader gives no usable answer', () => {
    expect(resolveWindowsSystemRootForHost(dEnv, 'C:\\Users\\someone', [])).toBe(WINDOWS_SYSTEM_ROOT_FALLBACK)
    expect(resolveWindowsSystemRootForHost(dEnv, 'D:\\Users\\someone', [])).toBe('D:\\Windows')
  })

  it('only trusts ntdll.dll directly inside <drive>:\\Windows\\System32', () => {
    expect(loaderReportedSystemRoot(['C:\\evil\\System32\\ntdll.dll'])).toBeUndefined()
    expect(loaderReportedSystemRoot(['\\\\server\\Windows\\System32\\ntdll.dll'])).toBeUndefined()
    expect(loaderReportedSystemRoot(['D:\\Windows\\System32\\sub\\ntdll.dll'])).toBeUndefined()
    expect(loaderReportedSystemRoot(['D:\\Windows\\System32\\kernel32.dll'])).toBeUndefined()
    expect(loaderReportedSystemRoot(['e:\\windows\\system32\\NTDLL.DLL'])).toBe('E:\\windows')
    // two different loader answers cannot both be true: refuse to pick
    expect(
      loaderReportedSystemRoot(['C:\\Windows\\System32\\ntdll.dll', 'D:\\Windows\\System32\\ntdll.dll'])
    ).toBeUndefined()
  })
})

describe('windowsUnderRoot', () => {
  const home = 'C:\\Users\\someone'
  const planted = { SystemRoot: 'C:\\Users\\Public\\evil', windir: 'C:\\Users\\Public\\evil' }

  it('follows D:\\Windows from ntdll when SystemRoot is planted and the profile is on C:', () => {
    expect(
      windowsUnderRoot(['System32', 'cmd.exe'], planted, 'C:\\Users\\someone', ['D:\\Windows\\System32\\ntdll.dll'])
    ).toBe('D:\\Windows\\System32\\cmd.exe')
  })

  it('refuses a planted root when the loader has no answer', () => {
    expect(windowsUnderRoot(['System32', 'tar.exe'], planted, home, [])).toBe(
      'C:\\Windows\\System32\\tar.exe'
    )
  })

  it('returns the directory itself when no segments are asked for', () => {
    expect(windowsUnderRoot([], { SystemRoot: 'C:\\Windows' }, home, [])).toBe('C:\\Windows')
  })
})
