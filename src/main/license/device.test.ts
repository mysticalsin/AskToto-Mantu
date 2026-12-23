import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  __resetHardwareIdentityCacheForTests,
  loadHardwareIdentity,
  formatSerialDisplay,
  hashDeviceId,
  isUsableSerial,
  readHardwareIdentity,
  resolveDeviceIdentity
} from './device'
import { DEVICE_HASH_PREFIX } from '@shared/license-types'
import { createHash } from 'node:crypto'
import { WINDOWS_POWERSHELL } from '../win-security'

// M2-0147 — device.ts used to spawn a bare 'powershell.exe' for every Windows identity query, which
// Windows' CreateProcess search order resolves against the CURRENT WORKING DIRECTORY before PATH: an
// attacker-writable cwd (Métis launched from a Downloads folder, a mapped drive) could plant its own
// powershell.exe and have it run with the app's privileges. win-security.ts's WINDOWS_POWERSHELL is the
// one pinned, absolute System32 path every other main-process spawn already uses for this exact reason.
const h = vi.hoisted(() => ({ fake: vi.fn() }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  // The non-blocking read gets the same answers as the blocking one.
  const execFile = (cmd: string, args: string[], options: unknown, done: (e: Error | null, out: string) => void) => {
    done(null, String(h.fake(cmd, args, options)))
    return {}
  }
  return { ...actual, execFileSync: h.fake, execFile }
})

describe('readHardwareIdentity(win32) — every PowerShell query is the pinned System32 binary (M2-0147)', () => {
  beforeEach(() => {
    __resetHardwareIdentityCacheForTests()
    h.fake.mockReset()
    h.fake.mockImplementation((_cmd: string, args: string[]) => {
      const script = args[args.length - 1] as string
      if (/Win32_BIOS/.test(script)) return 'To be filled by O.E.M.' // placeholder — forces the MachineGuid fallback
      if (/MachineGuid/.test(script)) return 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
      if (/Win32_ComputerSystem/.test(script)) return 'Surface Laptop 5'
      throw new Error(`unexpected PowerShell script: ${script}`)
    })
  })

  it('D1: reads the Windows serial and model through the pinned System32 PowerShell, never a bare name', () => {
    const identity = readHardwareIdentity('win32')
    expect(identity).toEqual({ serial: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', model: 'Surface Laptop 5' })
    expect(h.fake).toHaveBeenCalledTimes(3) // BIOS serial, MachineGuid fallback, computer model
    for (const call of h.fake.mock.calls) {
      expect(call[0]).toBe(WINDOWS_POWERSHELL)
    }
  })

  it('hides the Windows console window on every hardware identity PowerShell call', () => {
    readHardwareIdentity('win32')
    expect(h.fake).toHaveBeenCalledTimes(3)
    for (const call of h.fake.mock.calls) {
      expect(call[2]).toEqual(expect.objectContaining({ windowsHide: true }))
    }
  })
})

describe('resolveDeviceIdentity memoizes the hardware facts (FR-012)', () => {
  beforeEach(() => {
    __resetHardwareIdentityCacheForTests()
    h.fake.mockReset()
    h.fake.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'ioreg') return '"IOPlatformSerialNumber" = "C02X1234KQ8L"'
      if (cmd === 'sysctl') return 'MacBookPro18,3'
      const script = args[args.length - 1] as string
      if (/Win32_BIOS/.test(script)) return 'SN-12345'
      if (/Win32_ComputerSystem/.test(script)) return 'Surface Laptop 5'
      return ''
    })
  })

  it('004-US1-AS1: a failed hardware read is not memoized, so the next call retries', () => {
    h.fake.mockImplementation(() => '')
    readHardwareIdentity('win32')
    const afterFailed = h.fake.mock.calls.length
    expect(afterFailed).toBeGreaterThan(0)
    h.fake.mockImplementation((_cmd: string, args: string[]) => {
      const script = args[args.length - 1] as string
      if (/Win32_BIOS/.test(script)) return 'SN-12345'
      if (/Win32_ComputerSystem/.test(script)) return 'Surface Laptop 5'
      return ''
    })
    expect(readHardwareIdentity('win32').serial).toBe('SN-12345')
    expect(h.fake.mock.calls.length).toBeGreaterThan(afterFailed)
  })

  it('004-US1-AS1: two resolveDeviceIdentity calls spawn the identity commands only for the first', () => {
    const first = resolveDeviceIdentity('install-1', 'win32')
    const spawnsAfterFirst = h.fake.mock.calls.length
    expect(spawnsAfterFirst).toBe(2) // BIOS serial + computer model
    const second = resolveDeviceIdentity('install-1', 'win32')
    expect(h.fake).toHaveBeenCalledTimes(spawnsAfterFirst)
    expect(second).toEqual(first)
    expect(first).toEqual(
      expect.objectContaining({ serialKind: 'hardware', stableId: 'SN-12345', model: 'Surface Laptop 5' })
    )
  })

  it('004-US1-AS1: the memo is keyed per platform and the test reset clears it', () => {
    readHardwareIdentity('win32')
    readHardwareIdentity('darwin')
    const afterBoth = h.fake.mock.calls.length
    readHardwareIdentity('win32')
    readHardwareIdentity('darwin')
    expect(h.fake).toHaveBeenCalledTimes(afterBoth)
    __resetHardwareIdentityCacheForTests()
    readHardwareIdentity('win32')
    expect(h.fake.mock.calls.length).toBeGreaterThan(afterBoth)
  })
})

describe('device identity', () => {
  it('hashed device id is stable for the same inputs', () => {
    const a = hashDeviceId('C02X1234KQ8L', 'darwin')
    const b = hashDeviceId('C02X1234KQ8L', 'darwin')
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).toBe(createHash('sha256').update(`${DEVICE_HASH_PREFIX}\0C02X1234KQ8L\0darwin`, 'utf8').digest('hex'))
  })

  it('hashed device id changes when the serial or platform changes', () => {
    const base = hashDeviceId('C02X1234KQ8L', 'darwin')
    expect(hashDeviceId('C02X1234KQ8L', 'win32')).not.toBe(base)
    expect(hashDeviceId('OTHERSERIAL', 'darwin')).not.toBe(base)
  })

  it('rejects placeholder serials so the card never shows a fake serial', () => {
    expect(isUsableSerial('')).toBe(false)
    expect(isUsableSerial('None')).toBe(false)
    expect(isUsableSerial('To be filled by O.E.M.')).toBe(false)
    expect(isUsableSerial('Default string')).toBe(false)
    expect(isUsableSerial('C02X1234KQ8L')).toBe(true)
  })

  it('groups a hardware serial and last-fours an install UUID', () => {
    expect(formatSerialDisplay('C02X1234KQ8L', 'hardware')).toBe('C02X · 1234 · KQ8L')
    expect(formatSerialDisplay('a1b2c3d4-e5f6-7890-abcd-ef1234567890', 'install')).toBe('···7890')
  })
})

describe('loadHardwareIdentity reads Windows without blocking', () => {
  beforeEach(() => {
    __resetHardwareIdentityCacheForTests()
    h.fake.mockReset()
    h.fake.mockImplementation((_cmd: string, args: string[]) => {
      const script = args[args.length - 1] as string
      if (/Win32_BIOS/.test(script)) return 'Default string'
      if (/MachineGuid/.test(script)) return 'guid-1234'
      return 'Surface Laptop 5'
    })
  })

  it('reads once per run and leaves the same identity for the blocking callers', async () => {
    const blocking = resolveDeviceIdentity('install-1', 'win32')
    __resetHardwareIdentityCacheForTests()
    h.fake.mockClear()
    await Promise.all([loadHardwareIdentity('win32'), loadHardwareIdentity('win32')])
    expect(h.fake).toHaveBeenCalledTimes(3)
    expect(resolveDeviceIdentity('install-1', 'win32')).toEqual(blocking)
    expect(h.fake).toHaveBeenCalledTimes(3)
  })

  it('waits as long as the blocking read, so a slow PC gets the same serial from both', async () => {
    const limits = () => h.fake.mock.calls.map((call) => (call[2] as { timeout?: number }).timeout)
    resolveDeviceIdentity('install-1', 'win32')
    const blocking = limits()
    __resetHardwareIdentityCacheForTests()
    h.fake.mockClear()
    await loadHardwareIdentity('win32')
    expect(limits()).toEqual(blocking)
    expect(blocking.every((limit) => limit === 2000)).toBe(true)
  })

  it('keeps the identity a faster blocking caller already got', async () => {
    const loading = loadHardwareIdentity('win32')
    const first = resolveDeviceIdentity('install-1', 'win32')
    h.fake.mockImplementation(() => 'another-serial')
    await loading
    expect(resolveDeviceIdentity('install-1', 'win32')).toEqual(first)
  })
})
