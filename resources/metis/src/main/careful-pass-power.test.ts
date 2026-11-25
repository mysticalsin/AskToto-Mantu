import { describe, expect, it, vi } from 'vitest'
import { createPowerReader, parsePmsetBatt, parsePmsetLowPower } from './careful-pass-power'

describe('careful pass power state', () => {
  it('parses pmset battery output', () => {
    expect(parsePmsetBatt("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t57%; discharging; 3:10 remaining")).toEqual({
      onBattery: true,
      percent: 57
    })
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged")).toEqual({ onBattery: false, percent: 100 })
    expect(parsePmsetBatt("Now drawing from 'AC Power'")).toEqual({ onBattery: false })
  })

  it('reads low power mode', () => {
    expect(parsePmsetLowPower(' lowpowermode         1\n sleep 1')).toBe(true)
    expect(parsePmsetLowPower(' lowpowermode         0')).toBe(false)
    expect(parsePmsetLowPower('')).toBe(false)
  })

  it('on macOS combines battery, low power mode and thermal state, cached for 30 seconds', async () => {
    let t = 0
    const exec = vi.fn(async (_file: string, args: string[]) =>
      args.includes('batt') ? "Now drawing from 'Battery Power'\n 41%; discharging" : ' lowpowermode 1'
    )
    const read = createPowerReader('darwin', { getCurrentThermalState: () => 'serious' }, () => t, exec)
    expect(await read()).toEqual({ onBattery: true, batteryPercent: 41, lowPowerMode: true, thermalPressure: 'serious' })
    await read()
    expect(exec).toHaveBeenCalledTimes(2)
    t = 31_000
    await read()
    expect(exec).toHaveBeenCalledTimes(4)
  })

  it('on Windows reads the charge only on battery, and leaves it unknown when the query fails', async () => {
    const ok = createPowerReader('win32', { isOnBatteryPower: () => true }, () => 0, async () => '63\r\n')
    expect(await ok()).toMatchObject({ onBattery: true, batteryPercent: 63 })
    const fail = createPowerReader('win32', { isOnBatteryPower: () => true }, () => 0, async () => '')
    expect((await fail()).batteryPercent).toBeUndefined()
    const ac = createPowerReader('win32', { isOnBatteryPower: () => false }, () => 0, async () => '5')
    expect(await ac()).toEqual({ onBattery: false, batteryPercent: undefined, thermalPressure: undefined })
  })
})
