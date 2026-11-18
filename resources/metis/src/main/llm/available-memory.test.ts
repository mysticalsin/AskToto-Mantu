import { describe, expect, it, vi } from 'vitest'
import { parseVmStatAvailableBytes, readAvailableMemoryBytes, type MemoryReadingDeps } from './available-memory'

vi.mock('electron')

const GB = 1024 ** 3
const PAGE = 16_384
const pages = (gb: number): number => Math.round((gb * GB) / PAGE)

/** `vm_stat` on a 32 GB Apple-silicon Mac after a day of use: almost nothing "free", most of the RAM held
 *  as reclaimable inactive/speculative/purgeable cache. Shape copied from the real tool; counts synthetic. */
function vmStat(freeGB: number, inactiveGB: number, speculativeGB: number, purgeableGB: number): string {
  return [
    `Mach Virtual Memory Statistics: (page size of ${PAGE} bytes)`,
    `Pages free:                               ${pages(freeGB)}.`,
    `Pages active:                            ${pages(12)}.`,
    `Pages inactive:                          ${pages(inactiveGB)}.`,
    `Pages speculative:                        ${pages(speculativeGB)}.`,
    'Pages throttled:                                0.',
    `Pages wired down:                        ${pages(4)}.`,
    `Pages purgeable:                          ${pages(purgeableGB)}.`,
    '"Translation faults":                   123456789.',
    'Pages copy-on-write:                     1234567.',
    'Pages zero filled:                     987654321.',
    'Pages reactivated:                       1234567.',
    'Pages purged:                             123456.',
    'File-backed pages:                       654321.',
    'Anonymous pages:                         765432.',
    'Pages stored in compressor:              234567.',
    'Pages occupied by compressor:             98765.',
    'Decompressions:                          345678.',
    'Compressions:                            456789.',
    'Pageins:                                 567890.',
    'Pageouts:                                     0.',
    'Swapins:                                      0.',
    'Swapouts:                                     0.',
    ''
  ].join('\n')
}

const M_SERIES_32GB = vmStat(0.45, 9.5, 0.3, 0.6)
const FREEMEM_0_45GB = pages(0.45) * PAGE

function darwin(output: string): MemoryReadingDeps {
  return { platform: 'darwin', freemem: () => FREEMEM_0_45GB, vmStat: () => output }
}

describe('available memory on macOS counts reclaimable pages, not just free ones (M2-0430)', () => {
  it('sums free + inactive + speculative + purgeable pages at the reported page size', () => {
    const expected = (pages(0.45) + pages(9.5) + pages(0.3) + pages(0.6)) * PAGE
    expect(parseVmStatAvailableBytes(M_SERIES_32GB)).toBe(expected)
  })

  it('reads vm_stat on darwin instead of freemem()', () => {
    const bytes = readAvailableMemoryBytes(darwin(M_SERIES_32GB))
    expect(bytes / GB).toBeGreaterThan(10.5)
    expect(bytes).not.toBe(FREEMEM_0_45GB)
  })

  it('falls back to freemem() when vm_stat fails or its output is not recognized', () => {
    expect(
      readAvailableMemoryBytes({
        ...darwin(''),
        vmStat: () => {
          throw new Error('ENOENT')
        }
      })
    ).toBe(FREEMEM_0_45GB)
    expect(readAvailableMemoryBytes(darwin('Pages free: 12.'))).toBe(FREEMEM_0_45GB)
  })

  it('keeps freemem() on other platforms', () => {
    const vmStatRead = vi.fn(() => M_SERIES_32GB)
    expect(readAvailableMemoryBytes({ platform: 'win32', freemem: () => 7 * GB, vmStat: vmStatRead })).toBe(7 * GB)
    expect(vmStatRead).not.toHaveBeenCalled()
  })
})
