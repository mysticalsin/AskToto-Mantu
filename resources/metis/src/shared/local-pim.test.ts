import { describe, expect, it } from 'vitest'
import { findSetting } from './settings-registry'
import {
  LOCAL_PIM_COPY,
  LOCAL_PIM_FIELDS,
  LOCAL_PIM_SECTION_COPY,
  LOCAL_PIM_SETTINGS_COPY,
  LOCAL_PIM_STATES,
  localPimMessage,
  localPimSnapshot
} from './local-pim'

describe('local PIM privacy catalog', () => {
  it('reads only the minimised agenda and task fields', () => {
    expect(LOCAL_PIM_FIELDS.agenda).toEqual([
      'title',
      'start',
      'end',
      'allDay',
      'calendar',
      'sourceKind',
      'location'
    ])
    expect(LOCAL_PIM_FIELDS.tasks).toEqual(['title', 'due', 'list', 'sourceKind'])
    expect(LOCAL_PIM_FIELDS.notRead).toEqual(
      expect.arrayContaining(['notes', 'body', 'attendees', 'email', 'steps', 'token'])
    )
  })

  it('has one static message per state, with no address and no item text', () => {
    expect(localPimMessage('off')).toBe(LOCAL_PIM_COPY.off)
    expect(localPimMessage('ready')).toBe(
      'On this computer only. Not sent anywhere, and not signed in to Microsoft.'
    )
    expect(localPimMessage('empty')).toBe(
      'Nothing on the agenda, and no open to-dos, for the accounts this computer can see.'
    )
    expect(localPimMessage('permission-denied')).toContain('System Settings')
    expect(localPimMessage('permission-denied')).toContain('will not grant access')
    expect(localPimMessage('app-missing')).toContain('Microsoft To Do')
    expect(localPimMessage('app-missing')).toContain('new Outlook')
    expect(localPimMessage('app-not-running')).toContain('will not launch')
    expect(localPimMessage('new-outlook')).toContain('will not sign in')
    expect(localPimMessage('timeout')).toContain('Nothing was saved')
    for (const state of LOCAL_PIM_STATES) {
      const message = localPimMessage(state)
      expect(message).not.toContain('@')
      expect(message.length).toBeGreaterThan(10)
      expect(message.length).toBeLessThan(400)
      expect(localPimSnapshot(state).message).toBe(message)
      expect(localPimSnapshot(state).agenda).toEqual([])
      expect(localPimSnapshot(state).tasks).toEqual([])
    }
  })

  it('names the section and settings copy', () => {
    expect(LOCAL_PIM_SECTION_COPY.agendaTitle).toBe('Agenda')
    expect(LOCAL_PIM_SECTION_COPY.tasksTitle).toBe('To-dos')
    expect(LOCAL_PIM_SECTION_COPY.agendaEmpty).toBe('No events in this window.')
    expect(LOCAL_PIM_SECTION_COPY.tasksEmpty).toBe('No open to-dos.')
    expect(LOCAL_PIM_SECTION_COPY.allow).toBe('Allow access')
    expect(LOCAL_PIM_SETTINGS_COPY.label).toBe('Local agenda and to-dos')
    expect(LOCAL_PIM_SETTINGS_COPY.desc).toContain('Off until you turn it on')
    expect(LOCAL_PIM_SETTINGS_COPY.desc).toContain('does not sign in to Microsoft')
  })

  it('registers the consent toggle off by default', () => {
    expect(findSetting('localPimEnabled')).toMatchObject({
      kind: 'boolean',
      default: false,
      owner: 'local-pim',
      mainOnly: false
    })
  })
})
