import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { meetingsFolderIsOneDrive, publishIntelligenceFolderMessage } from './meetings-folder-open'

describe('meetings folder place', () => {
  it('names OneDrive only for a OneDrive path', () => {
    expect(meetingsFolderIsOneDrive('')).toBe(false)
    expect(meetingsFolderIsOneDrive(null)).toBe(false)
    expect(meetingsFolderIsOneDrive('/tmp/asktoto/Métis Meetings')).toBe(false)
    expect(meetingsFolderIsOneDrive('C:\\Users\\a\\OneDrive\\Métis Meetings')).toBe(true)
    expect(meetingsFolderIsOneDrive('/Users/a/Library/CloudStorage/OneDrive-Contoso/Métis Meetings')).toBe(true)
    expect(meetingsFolderIsOneDrive('/Users/a/OneDrive - Contoso/Métis Meetings')).toBe(true)
    expect(meetingsFolderIsOneDrive('C:\\Users\\a\\OneDriveCommercial\\Métis Meetings')).toBe(true)
  })

  it('tells the publish confirm which folder will receive the wiki', () => {
    expect(publishIntelligenceFolderMessage('/tmp/asktoto/Métis Meetings')).toBe(
      'This publishes readable meeting intelligence to your meetings folder.'
    )
    expect(publishIntelligenceFolderMessage('C:\\Users\\a\\OneDrive\\Métis Meetings')).toBe(
      'This publishes readable meeting intelligence to your OneDrive folder.'
    )
    expect(publishIntelligenceFolderMessage(null)).not.toContain('OneDrive')
  })

  it('the publish confirm uses the folder sentence', () => {
    const src = readFileSync(new URL('../main/index.ts', import.meta.url), 'utf8')
    expect(src).toContain('publishIntelligenceFolderMessage(resolveMeetingsFolder(cur))')
    expect(src).not.toContain('to your OneDrive folder.')
  })
})
