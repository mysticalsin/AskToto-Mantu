import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PICKER_CANCELLED_NOTICE, PICKER_OPEN_NOTICE } from './import-queue'
import { ImportQueue } from './ImportQueue'
import { meetingsFolderOutcome } from '../features/settings/meetings-folder'

const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')

describe('gap 7: Import meetings always ends in a visible state', () => {
  it('says plainly that the file window is open, and that nothing was chosen when it closes empty', () => {
    expect(PICKER_OPEN_NOTICE).toMatch(/file window/i)
    expect(PICKER_CANCELLED_NOTICE).toBe('No recordings were chosen.')
    for (const t of [PICKER_OPEN_NOTICE, PICKER_CANCELLED_NOTICE]) expect(t).not.toMatch(/[—–]/)
  })

  it('shows the notice even with no jobs, as a status line and not as an error', () => {
    const html = renderToStaticMarkup(
      <ImportQueue
        jobs={[]}
        assets={null}
        dragOver={false}
        error={null}
        notice={PICKER_OPEN_NOTICE}
        onCancel={() => {}}
        onResume={() => {}}
        onDismiss={() => {}}
        onOpenMeeting={() => {}}
      />
    )
    expect(html).toContain(PICKER_OPEN_NOTICE)
    expect(html).toContain('role="status"')
    expect(html).not.toContain('--color-danger')
  })

  it('the hook sets the notice before the picker, replaces it on cancel and clears it once files are picked', () => {
    const src = read('useImportQueue.ts')
    const fn = src.slice(src.indexOf('const importAudio = useCallback'))
    expect(fn.indexOf('setNotice(PICKER_OPEN_NOTICE)')).toBeGreaterThan(-1)
    expect(fn.indexOf('setNotice(PICKER_OPEN_NOTICE)')).toBeLessThan(fn.indexOf('importAudioPick()'))
    expect(fn).toMatch(/if \(picked\.cancelled\) \{\s*setNotice\(PICKER_CANCELLED_NOTICE\)/)
    expect(read('RecallView.tsx')).toMatch(/notice=\{importNotice\}/)
  })

  it('keeps the button busy until the picked files are looked at, and says that they are', () => {
    // A cloud file is downloaded while it is looked at, after the file window has closed.
    expect(PICKER_OPEN_NOTICE).toContain('checks each one')
    const fn = read('useImportQueue.ts').slice(read('useImportQueue.ts').indexOf('const importAudio = useCallback'))
    expect(fn).toMatch(/if \(picking\.current\) return/)
    expect(read('RecallView.tsx')).toMatch(/disabled=\{importPolicyBlocked \|\| importBusy\}/)
  })
})

describe('gap 8: Open meetings folder always ends in a visible state', () => {
  it('names the outcome: opened, or the one plain reason it did not', () => {
    expect(meetingsFolderOutcome('')).toEqual({ ok: true, text: 'Opened the meetings folder.' })
    expect(meetingsFolderOutcome('The folder was moved.')).toEqual({ ok: false, text: 'The folder was moved.' })
    expect(meetingsFolderOutcome(undefined as unknown as string).ok).toBe(true)
  })

  it('Settings > Meetings shows the outcome next to the button', () => {
    const src = read('../features/settings/MeetingsTab.tsx')
    expect(src).toMatch(/await window\.toto\.openMeetingsFolder\(\)(?:\.catch\([^)]*\))?/)
    expect(src).toMatch(/setFolderOpen\(meetingsFolderOutcome\(/)
    expect(src).toMatch(/role="status"/)
  })
})

describe('gap 12: the last demo step names the button it means', () => {
  it('says Next, not Continue', () => {
    const src = read('OnboardingDemoScene.tsx')
    expect(src).not.toMatch(/Continue when you/)
    expect(src).toMatch(/That’s the full pass\. Press Next when you’re ready\./)
  })
})
