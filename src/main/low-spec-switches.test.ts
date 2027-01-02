import { describe, expect, it } from 'vitest'
import { applyLowSpecChromiumSwitches } from './low-spec-switches'

function switchesFor(cores: number, ramGB: number, platform: string): Array<[string, string | undefined]> {
  const out: Array<[string, string | undefined]> = []
  applyLowSpecChromiumSwitches(
    { appendSwitch: (k, v) => out.push([k, v]) },
    cores,
    ramGB * 1024 ** 3,
    platform as never
  )
  return out
}

describe('applyLowSpecChromiumSwitches per field', () => {
  it('004-US2-AS2: low-end gets the two cache switches and nothing else', () => {
    expect(switchesFor(4, 8, 'win32')).toEqual([
      ['disk-cache-size', String(64 * 1024 * 1024)],
      ['media-cache-size', String(32 * 1024 * 1024)]
    ])
  })

  it('004-US2-AS2: low-end on darwin and linux appends nothing', () => {
    expect(switchesFor(4, 8, 'darwin')).toEqual([])
    expect(switchesFor(4, 8, 'linux')).toEqual([])
  })

  it('004-US2-AS2: ultra-low-end output is unchanged', () => {
    expect(switchesFor(2, 4, 'win32')).toEqual([
      ['js-flags', '--max-old-space-size=384 --single-threaded-gc'],
      ['disk-cache-size', String(32 * 1024 * 1024)],
      ['media-cache-size', String(16 * 1024 * 1024)],
      ['renderer-process-limit', '2']
    ])
  })

  it('tidies memory without helper threads on every PC with fewer than four processors, and only there', () => {
    const tidiesAlone = (cores: number, ramGB: number): boolean =>
      switchesFor(cores, ramGB, 'win32').some(
        ([name, value]) => name === 'js-flags' && value?.split(' ').includes('--single-threaded-gc')
      )
    for (const ramGB of [4, 8, 16]) {
      expect([1, 2, 3].map((cores) => tidiesAlone(cores, ramGB))).toEqual([true, true, true])
      expect([4, 6, 12].map((cores) => tidiesAlone(cores, ramGB))).toEqual([false, false, false])
    }
  })

  it('004-US2-AS2: mid-range and high-end append nothing', () => {
    expect(switchesFor(8, 16, 'win32')).toEqual([])
    expect(switchesFor(12, 32, 'darwin')).toEqual([])
  })
})
