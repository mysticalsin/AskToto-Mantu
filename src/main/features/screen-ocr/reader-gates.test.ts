import { describe, expect, it } from 'vitest'
import { createReaderGates } from './reader-gates'

type Event = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume'

function fakePower(
  over: {
    thermal?: string
    idle?: string
    lowPower?: boolean
    onBattery?: boolean
    batteryThrows?: boolean
    onThrows?: boolean
    thermalThrows?: boolean
  } = {}
) {
  const listeners = new Map<Event, () => void>()
  return {
    on(event: Event, listener: () => void) {
      if (over.onThrows) throw new Error('no power events')
      listeners.set(event, listener)
    },
    getCurrentThermalState() {
      if (over.thermalThrows) throw new Error('no thermal')
      return over.thermal ?? 'nominal'
    },
    getSystemIdleState() {
      return over.idle ?? 'active'
    },
    isLowPowerModeEnabled: over.lowPower === undefined ? undefined : () => over.lowPower === true,
    isOnBatteryPower:
      over.onBattery === undefined && !over.batteryThrows
        ? undefined
        : () => {
            if (over.batteryThrows) throw new Error('no battery api')
            return over.onBattery === true
          },
    fire(event: Event) {
      listeners.get(event)?.()
    }
  }
}

describe('createReaderGates', () => {
  it('stays open when the machine is awake and cool', () => {
    const gates = createReaderGates(fakePower())
    expect(gates()).toEqual({
      batterySaver: false,
      listenHeadroomLow: false,
      locked: false,
      displayAsleep: false
    })
  })

  it('pauses for a serious or critical thermal state, and for a low-power flag', () => {
    expect(createReaderGates(fakePower({ thermal: 'serious' }))().batterySaver).toBe(true)
    expect(createReaderGates(fakePower({ thermal: 'critical' }))().batterySaver).toBe(true)
    expect(createReaderGates(fakePower({ lowPower: true }))().batterySaver).toBe(true)
    expect(createReaderGates(fakePower({ thermal: 'fair' }))().batterySaver).toBe(false)
  })

  it('004-US2-AS3: on battery a low tier pauses, with no thermal or low-power signal (Windows)', () => {
    const lowTier = () => true
    expect(createReaderGates(fakePower({ onBattery: true }), () => [], lowTier)().batterySaver).toBe(true)
    expect(createReaderGates(fakePower({ onBattery: false }), () => [], lowTier)().batterySaver).toBe(false)
  })

  it('004-US2-AS3: on battery a mid or high tier does not pause', () => {
    const roomyTier = () => false
    expect(createReaderGates(fakePower({ onBattery: true }), () => [], roomyTier)().batterySaver).toBe(false)
  })

  it('004-US2-AS3: a battery read that throws, or a missing API, counts as mains power', () => {
    const lowTier = () => true
    expect(createReaderGates(fakePower({ batteryThrows: true }), () => [], lowTier)().batterySaver).toBe(false)
    expect(createReaderGates(fakePower(), () => [], lowTier)().batterySaver).toBe(false)
  })

  it('pauses while the screen is locked or the display is asleep, then resumes', () => {
    const power = fakePower()
    const gates = createReaderGates(power)
    gates()
    power.fire('lock-screen')
    expect(gates().locked).toBe(true)
    power.fire('unlock-screen')
    expect(gates().locked).toBe(false)
    power.fire('suspend')
    expect(gates().displayAsleep).toBe(true)
    power.fire('resume')
    expect(gates().displayAsleep).toBe(false)
  })

  it('treats an idle-locked session as locked even without a lock event', () => {
    expect(createReaderGates(fakePower({ idle: 'locked' }))().locked).toBe(true)
  })

  it('pauses when recent listen partials are slower than their budget', () => {
    const slow = createReaderGates(fakePower(), () => [400, 900, 1_400, 1_600])
    expect(slow().listenHeadroomLow).toBe(true)
    const quick = createReaderGates(fakePower(), () => [80, 120, 200])
    expect(quick().listenHeadroomLow).toBe(false)
    const quiet = createReaderGates(fakePower(), () => [])
    expect(quiet().listenHeadroomLow).toBe(false)
  })

  it('on the lowest tier pauses for a whole meeting on a local speech engine, which records no listen partials', () => {
    let meeting = true
    const gates = createReaderGates(
      fakePower(),
      () => [],
      () => false,
      () => meeting,
      () => true
    )
    expect(gates().listenHeadroomLow).toBe(true)
    meeting = false
    expect(gates().listenHeadroomLow).toBe(false)
  })

  it('on every other PC reads on in that meeting: the names in the call window come from these reads', () => {
    const inMeeting = (partials: number[]) =>
      createReaderGates(
        fakePower(),
        () => partials,
        () => true,
        () => true,
        () => false
      )().listenHeadroomLow
    expect(inMeeting([])).toBe(false)
    expect(inMeeting([400, 900, 1_400, 1_600])).toBe(true)
  })

  it('stays open when the power API is missing', () => {
    const gates = createReaderGates(fakePower({ onThrows: true, thermalThrows: true }))
    expect(gates()).toEqual({
      batterySaver: false,
      listenHeadroomLow: false,
      locked: false,
      displayAsleep: false
    })
  })
})
