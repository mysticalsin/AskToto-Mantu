import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from './copy'
import { coachDockFromSettings, coachDockRest, liveCoachSwitchIntent, shownLiveCoachOn } from './coach-dock-rest'

const off = {
  liveCoach: false,
  intensity: 'standard' as const,
  external: true,
  internal: false,
  noAudio: false,
  orgOff: false,
  managed: false
}

describe('the coach dock reads Settings → Coach', () => {
  it('maps a profile the way the Coach tab shows it', () => {
    expect(
      coachDockFromSettings(
        {
          liveCoach: true,
          liveCoachIntensity: 'calm',
          preMeetingRecapExternal: false,
          preMeetingRecapInternal: true
        },
        { noAudio: false, orgOff: false }
      )
    ).toEqual({
      liveCoach: true,
      intensity: 'calm',
      external: false,
      internal: true,
      noAudio: false,
      orgOff: false,
      managed: false
    })
    expect(coachDockFromSettings(null, { noAudio: false, orgOff: false })).toMatchObject({
      liveCoach: false,
      intensity: 'standard',
      external: true,
      internal: false
    })
  })

  it('uses the off sentence and the default recap while the switch is off', () => {
    const rest = coachDockRest(off)
    expect(rest.on).toBe(false)
    expect(rest.status).toBe('Off')
    expect(rest.detail).toBe(LIVE_COACH_COPY.settings.description)
    expect(rest.cadence).toBeNull()
    expect(rest.recap).toBe('Before a meeting. External meetings are on. Internal meetings stay off.')
    expect(rest.showBrief).toBe(true)
  })

  it('uses the on sentence and the selected cadence', () => {
    const standard = coachDockRest({ ...off, liveCoach: true })
    expect(standard.on).toBe(true)
    expect(standard.detail).toBe(LIVE_COACH_COPY.settings.descriptionOn)
    expect(standard.cadence).toBe(LIVE_COACH_COPY.settings.standard)
    expect(coachDockRest({ ...off, liveCoach: true, intensity: 'hard' }).cadence).toBe(LIVE_COACH_COPY.settings.hard)
    expect(coachDockRest({ ...off, liveCoach: true, intensity: 'calm' }).cadence).toBe(LIVE_COACH_COPY.settings.calm)
  })

  it('stays off when nothing can be heard or the organisation turned coaching off', () => {
    const quiet = coachDockRest({ ...off, liveCoach: true, noAudio: true })
    expect(quiet.on).toBe(false)
    expect(quiet.detail).toBe(LIVE_COACH_COPY.settings.noAudio)
    expect(quiet.cadence).toBeNull()
    const org = coachDockRest({ ...off, liveCoach: true, orgOff: true })
    expect(org.on).toBe(false)
    expect(org.detail).toBe(LIVE_COACH_COPY.orgOff)
  })

  it('is the same Live coach switch Settings uses', () => {
    expect(shownLiveCoachOn(true, true)).toBe(false)
    expect(shownLiveCoachOn(true, false)).toBe(true)
    expect(liveCoachSwitchIntent(true, { noAudio: true, asking: false, saved: false })).toBe('stay')
    expect(liveCoachSwitchIntent(true, { noAudio: false, asking: false, saved: false })).toBe('ask')
    expect(liveCoachSwitchIntent(true, { noAudio: false, asking: true, saved: false })).toBe('stay')
    expect(liveCoachSwitchIntent(false, { noAudio: false, asking: false, saved: true })).toBe('off')
    expect(liveCoachSwitchIntent(false, { noAudio: false, asking: true, saved: false })).toBe('off')
  })

  it('hides the pre-call brief when both recap switches are off', () => {
    const rest = coachDockRest({ ...off, external: false, internal: false })
    expect(rest.showBrief).toBe(false)
    expect(rest.recap).toBe('Before a meeting. External meetings and Internal meetings stay off.')
    expect(coachDockRest({ ...off, external: false, internal: true }).recap).toBe(
      'Before a meeting. Internal meetings are on. External meetings stay off.'
    )
  })
})
