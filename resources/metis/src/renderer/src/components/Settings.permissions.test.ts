import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { screenRecordingJustGranted } from './Settings'
import { screenCheckNote } from '../features/settings/PermissionsSection'
import { nextScreenCheckPass } from '@shared/screen-capture-check'

const settingsSrc = readFileSync(join(__dirname, '..', 'features', 'settings', 'PermissionsSection.tsx'), 'utf8')

describe('screenRecordingJustGranted — the Restart Métis trigger', () => {
  it('is false on the first observation since mount, even if already granted', () => {
    expect(screenRecordingJustGranted(null, 'granted', false)).toBe(false)
  })

  it('is true when a not-yet-granted status flips to granted while mounted', () => {
    expect(screenRecordingJustGranted('unknown', 'granted', false)).toBe(true)
    expect(screenRecordingJustGranted('denied', 'granted', false)).toBe(true)
  })

  it('is false when the status was already granted and stays granted', () => {
    expect(screenRecordingJustGranted('granted', 'granted', false)).toBe(false)
  })

  it('is false when the status is not granted', () => {
    expect(screenRecordingJustGranted('unknown', 'denied', false)).toBe(false)
    expect(screenRecordingJustGranted('unknown', 'unknown', false)).toBe(false)
  })

  it('is false on Windows, which has no relaunch-to-apply quirk', () => {
    expect(screenRecordingJustGranted('unknown', 'granted', true)).toBe(false)
  })
})

describe('PermissionsSection — screen capture self-check looks at permission', () => {
  it('the button checks permission and does not send a picture to an AI', () => {
    expect(nextScreenCheckPass(null)).toBe('probe')
    expect(settingsSrc).toMatch(/screenCaptureCheck\('probe'\)/)
    expect(settingsSrc).toMatch(/Check screen capture/)
    expect(settingsSrc).not.toMatch(/Check again with AI/)
    expect(settingsSrc).not.toMatch(/frame goes to the AI/)
    expect(settingsSrc).not.toMatch(/ask an AI to read one frame/)
    expect(screenCheckNote(true)).toBe(
      'The screen reader is not on this computer. This check only looks at permission.'
    )
    expect(screenCheckNote(false)).not.toMatch(/AI/)
  })

  it('never turns the self-check into an overlay ask or a teammate send', () => {
    const start = settingsSrc.indexOf('const runScreenCheck =')
    expect(start).toBeGreaterThan(-1)
    const block = settingsSrc.slice(start, start + 1800)
    expect(block).toMatch(/screenCaptureCheck\('probe'\)/)
    expect(block).not.toMatch(/window\.toto\.ask\(/)
    expect(block).not.toMatch(/mcpPush|outlookCreate|timeSavedRecord/)
  })
})
