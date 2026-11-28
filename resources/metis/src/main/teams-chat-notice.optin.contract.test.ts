import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => 'tok') }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { tellTeamsMeetingChat, type TeamsNoticeDeps } from './teams-meeting-notice'

// Owner 2026-11-26: a new profile posts the notice. An explicit false stays off.
const read = (...parts: string[]): string => readFileSync(join(__dirname, ...parts), 'utf8')

describe('Teams chat notice is on for a new profile', () => {
  it('is on for a new profile and in the schema default', () => {
    expect(DEFAULT_SETTINGS.teamsChatNotice).toBe(true)
    expect(BaseSettingsSchema.shape.teamsChatNotice.parse(undefined)).toBe(true)
  })

  it('turns on only when the saved key is absent, and keeps an explicit false', () => {
    const { teamsChatNotice: _absent, ...saved } = DEFAULT_SETTINGS
    expect(SettingsSchema.parse(saved).teamsChatNotice).toBe(true)
    expect(BaseSettingsSchema.parse(saved).teamsChatNotice).toBe(true)
    const storedOff = { ...DEFAULT_SETTINGS, teamsChatNotice: false }
    expect(SettingsSchema.parse(storedOff).teamsChatNotice).toBe(false)
    expect(SettingsSchema.parse({ ...saved, teamsChatNotice: false }).teamsChatNotice).toBe(false)
  })

  it.each([false, undefined, null, 'true', 1] as unknown[])(
    'posts nothing and asks for no token when the setting is %j',
    async (value) => {
      const deps: TeamsNoticeDeps = {
        now: () => Date.now(),
        getToken: vi.fn(async () => 'tok'),
        fetch: vi.fn() as unknown as typeof fetch,
        log: vi.fn()
      }
      expect(await tellTeamsMeetingChat(value as boolean, deps)).toBe('off')
      expect(deps.getToken).not.toHaveBeenCalled()
      expect(deps.fetch).not.toHaveBeenCalled()
    }
  )

  it('Listen start passes the saved setting, never a literal', () => {
    const index = read('index.ts')
    const calls = index.match(/tellTeamsMeetingChat\([^)]*\)/g) ?? []
    expect(calls).toEqual(['tellTeamsMeetingChat(s.teamsChatNotice)'])
  })

  it('Settings shows the exact line that is posted, says it is on by default, and writes only the toggle', () => {
    const tab = read('..', 'renderer', 'src', 'features', 'settings', 'CalendarTab.tsx')
    const copy = read('..', 'renderer', 'src', 'features', 'settings', 'teams-notice-copy.ts')
    expect(copy).toContain("from '@shared/teams-chat-notice'")
    expect(copy).toContain('${TEAMS_NOTICE_TEXT}')
    expect(copy).toContain('On by default.')
    expect(tab).toContain('teamsChatNoticeDesc(')
    expect(tab + copy).not.toContain('Off by default.')
    expect(tab).toContain('patch({ teamsChatNotice: v })')
    expect(TEAMS_NOTICE_TEXT).toContain('quality assurance')
    expect(TEAMS_NOTICE_TEXT).toContain('consent')
    expect(tab + copy).not.toContain('take notes in this meeting')
  })
})
