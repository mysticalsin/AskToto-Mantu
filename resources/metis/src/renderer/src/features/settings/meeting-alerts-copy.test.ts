import { describe, expect, it } from 'vitest'
import { meetingAlertsControl } from './meeting-alerts-copy'

describe('meeting alerts copy', () => {
  it('MEETINGS-AC-22: stays off without Microsoft sign-in and does not call that an organisation lock', () => {
    const held = meetingAlertsControl({ savedOn: true, signedIn: false, osOn: true, managed: false })
    expect(held).toEqual({
      on: false,
      disabled: true,
      managedChip: false,
      writes: false,
      desc: 'This stays off until Microsoft sign-in is set up below.'
    })
    expect(meetingAlertsControl({ savedOn: false, signedIn: false, osOn: false, managed: false }).on).toBe(false)
    expect(meetingAlertsControl({ savedOn: true, signedIn: false, osOn: true, managed: true }).managedChip).toBe(
      true
    )
    expect(held.desc).not.toMatch(/[\u2013\u2014]/)
  })

  it('keeps the OS view while sign-in is unknown or present', () => {
    expect(meetingAlertsControl({ savedOn: true, signedIn: null, osOn: true, managed: false })).toEqual({
      on: true,
      disabled: false,
      managedChip: false,
      writes: true,
      desc: null
    })
    expect(meetingAlertsControl({ savedOn: true, signedIn: true, osOn: false, managed: false })).toEqual({
      on: false,
      disabled: false,
      managedChip: false,
      writes: true,
      desc: null
    })
    expect(meetingAlertsControl({ savedOn: false, signedIn: true, osOn: false, managed: true })).toEqual({
      on: false,
      disabled: true,
      managedChip: true,
      writes: false,
      desc: null
    })
  })
})
