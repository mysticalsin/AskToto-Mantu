import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { asrThreadsForCpu, listeningAsrThreads, marketedRamGB, staticScreenHoldMs } from './device-budget'

describe('marketedRamGB', () => {
  it('rounds an 8 GB class machine up and rejects a reading that is not a byte count', () => {
    expect(marketedRamGB(8 * 1000 ** 3)).toBe(8)
    expect(marketedRamGB(7.6 * 1024 ** 3)).toBe(8)
    expect(marketedRamGB(16 * 1024 ** 3)).toBe(16)
    expect(marketedRamGB(0)).toBe(0)
    expect(marketedRamGB(-1)).toBe(0)
    expect(marketedRamGB(Number.NaN)).toBe(0)
    expect(marketedRamGB(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('asrThreadsForCpu', () => {
  it('stops at two threads', () => {
    expect([1, 2, 3, 4, 8, 16].map(asrThreadsForCpu)).toEqual([1, 1, 2, 2, 2, 2])
  })
})

describe('listeningAsrThreads', () => {
  it('stops at 2 threads on every machine', () => {
    expect([1, 2, 3, 4, 6, 8, 16].map((cores) => listeningAsrThreads(cores, 32))).toEqual([
      1, 1, 2, 2, 2, 2, 2
    ])
    expect(listeningAsrThreads(4, 8)).toBe(2)
    expect(listeningAsrThreads(8, 8)).toBe(2)
    expect(listeningAsrThreads(4, 8.1)).toBe(2)
    expect(listeningAsrThreads(Number.NaN, 32)).toBe(1)
    expect(listeningAsrThreads(4, Number.NaN)).toBe(2)
    expect(listeningAsrThreads(-4, 32)).toBe(1)
  })

  it('is what the Parakeet host asks for', () => {
    const host = readModuleSource(__dirname, '../main/parakeet-asr-host').text
    expect(host).toMatch(/listeningAsrThreads\(/)
    expect(host).toMatch(/marketedRamGB\(totalmem\(\)\)/)
  })
})

describe('staticScreenHoldMs', () => {
  it('doubles the wait while a screen is unchanged and never holds longer than 30s', () => {
    expect(staticScreenHoldMs(0, 16)).toBe(6_000)
    expect(staticScreenHoldMs(1, 16)).toBe(12_000)
    expect(staticScreenHoldMs(2, 32)).toBe(24_000)
    expect(staticScreenHoldMs(3, 16)).toBe(30_000)
    expect(staticScreenHoldMs(4, 16)).toBe(30_000)
    expect(staticScreenHoldMs(5, 16)).toBe(30_000)
    expect(staticScreenHoldMs(4, 8)).toBe(30_000)
    expect(staticScreenHoldMs(5, 8)).toBe(30_000)
    expect(staticScreenHoldMs(9, 8)).toBe(30_000)
    expect(staticScreenHoldMs(-3, 16)).toBe(6_000)
    expect(staticScreenHoldMs(Number.NaN, 16)).toBe(6_000)
    expect(staticScreenHoldMs(4, Number.NaN)).toBe(30_000)
    for (const ram of [0, 8, 8.1, 16, Number.NaN]) {
      for (const pass of [0, 1, 2, 3, 4, 8, 20]) {
        expect(staticScreenHoldMs(pass, ram)).toBeLessThanOrEqual(30_000)
      }
    }
  })
})
