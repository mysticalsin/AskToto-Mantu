import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import {
  computeLowResourceProfile,
  listeningAsrThreads,
  MAX_IDLE_INTERVAL_MS,
  marketedRamGB,
  staticScreenHoldMs
} from './device-budget'

describe('computeLowResourceProfile low tiers', () => {
  it('004-US2-AS2: low-end gets the disk and media cache caps and no V8 or renderer cap', () => {
    const low = computeLowResourceProfile(4, 8, 'win32')
    expect(low.tier).toBe('low-end')
    expect(low.chromiumDiskCacheBytes).toBe(64 * 1024 * 1024)
    expect(low.chromiumMediaCacheBytes).toBe(32 * 1024 * 1024)
    expect(low.v8MaxOldSpaceMb).toBeNull()
    expect(low.chromiumRendererProcessLimit).toBeNull()
  })

  it('004-US2-AS2: ultra-low keeps its caps; mid-range and high-end set no Chromium cap', () => {
    const ultra = computeLowResourceProfile(2, 4, 'win32')
    expect(ultra.v8MaxOldSpaceMb).toBe(384)
    expect(ultra.chromiumDiskCacheBytes).toBe(32 * 1024 * 1024)
    expect(ultra.chromiumMediaCacheBytes).toBe(16 * 1024 * 1024)
    expect(ultra.chromiumRendererProcessLimit).toBe(2)
    for (const [cores, ram] of [
      [8, 16],
      [12, 32]
    ]) {
      const p = computeLowResourceProfile(cores, ram, 'win32')
      expect(p.chromiumDiskCacheBytes).toBeNull()
      expect(p.chromiumMediaCacheBytes).toBeNull()
      expect(p.v8MaxOldSpaceMb).toBeNull()
      expect(p.chromiumRendererProcessLimit).toBeNull()
    }
  })

  it('004-US2-AS3 and AS4: low tiers pause OCR on battery and release the OCR helper after two waits', () => {
    for (const [cores, ram] of [
      [2, 4],
      [4, 8]
    ]) {
      const p = computeLowResourceProfile(cores, ram, 'win32')
      expect(p.pauseBackgroundOcrOnBattery).toBe(true)
      expect(p.ocrHelperIdleMs).toBe(2 * MAX_IDLE_INTERVAL_MS)
    }
    for (const [cores, ram] of [
      [8, 16],
      [12, 32]
    ]) {
      const p = computeLowResourceProfile(cores, ram, 'win32')
      expect(p.pauseBackgroundOcrOnBattery).toBe(false)
      expect(p.ocrHelperIdleMs).toBe(120_000)
    }
  })

  it('004-US2-AS2: low-end extras are Windows only; the tier value itself is the same on every platform', () => {
    const win = computeLowResourceProfile(4, 8, 'win32')
    expect(win.chromiumDiskCacheBytes).toBe(64 * 1024 * 1024)
    expect(win.chromiumMediaCacheBytes).toBe(32 * 1024 * 1024)
    expect(win.ocrHelperIdleMs).toBe(2 * MAX_IDLE_INTERVAL_MS)
    expect(win.pauseBackgroundOcrOnBattery).toBe(true)
    for (const platform of ['darwin', 'linux']) {
      const p = computeLowResourceProfile(4, 8, platform)
      expect(p.tier).toBe('low-end')
      expect(p.chromiumDiskCacheBytes).toBeNull()
      expect(p.chromiumMediaCacheBytes).toBeNull()
      expect(p.ocrHelperIdleMs).toBe(120_000)
      expect(p.pauseBackgroundOcrOnBattery).toBe(false)
    }
  })

  it('004-US2-AS2: ultra-low-end behaviour is the same on darwin and win32', () => {
    for (const platform of ['darwin', 'win32']) {
      const p = computeLowResourceProfile(2, 4, platform)
      expect(p.tier).toBe('ultra-low-end')
      expect(p.chromiumDiskCacheBytes).toBe(32 * 1024 * 1024)
      expect(p.chromiumMediaCacheBytes).toBe(16 * 1024 * 1024)
      expect(p.ocrHelperIdleMs).toBe(2 * MAX_IDLE_INTERVAL_MS)
      expect(p.pauseBackgroundOcrOnBattery).toBe(true)
    }
  })
})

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

describe('listeningAsrThreads', () => {
  it('keeps the core formula on a roomy machine and caps an 8 GB machine at 2', () => {
    expect([1, 2, 3, 4, 6, 8, 16].map((cores) => listeningAsrThreads(cores, 32))).toEqual([1, 1, 2, 3, 4, 4, 4])
    expect(listeningAsrThreads(4, 8)).toBe(2)
    expect(listeningAsrThreads(8, 8)).toBe(2)
    expect(listeningAsrThreads(4, 8.1)).toBe(3)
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
    expect(staticScreenHoldMs(0)).toBe(6_000)
    expect(staticScreenHoldMs(1)).toBe(12_000)
    expect(staticScreenHoldMs(2)).toBe(24_000)
    expect(staticScreenHoldMs(3)).toBe(30_000)
    expect(staticScreenHoldMs(4)).toBe(30_000)
    expect(staticScreenHoldMs(5)).toBe(30_000)
    expect(staticScreenHoldMs(9)).toBe(30_000)
    expect(staticScreenHoldMs(-3)).toBe(6_000)
    expect(staticScreenHoldMs(Number.NaN)).toBe(6_000)
    for (const pass of [0, 1, 2, 3, 4, 8, 20]) {
      expect(staticScreenHoldMs(pass)).toBeLessThanOrEqual(30_000)
    }
    const hold = readModuleSource(__dirname, './device-budget').text
    const body = hold.slice(hold.indexOf('function staticScreenHoldMs'))
    expect(body).not.toMatch(/ramGB/)
    expect(body).not.toMatch(/\? 30_000 : 30_000/)
  })
})
