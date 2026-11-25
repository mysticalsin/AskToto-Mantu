import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'

vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => 'tok') }))
vi.mock('./logger', () => ({ auditLog: vi.fn(), mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { tellTeamsMeetingChat, type TeamsNoticeDeps } from './teams-meeting-notice'

// Owner rule: never auto-send. A message posted as the user needs the user's explicit opt-in.
const read = (...parts: string[]): string => readFileSync(join(__dirname, ...parts), 'utf8')

describe('Teams chat notice is opt-in (default off)', () => {
  it('is off for a new profile and in the schema default', () => {
    expect(DEFAULT_SETTINGS.teamsChatNotice).toBe(false)
    expect(BaseSettingsSchema.shape.teamsChatNotice.parse(undefined)).toBe(false)
  })

  it.each([false, undefined, null, 'true', 1] as unknown[])('posts nothing and asks for no token when the setting is %j', async (value) => {
    const deps: TeamsNoticeDeps = {
      now: () => Date.now(),
      getToken: vi.fn(async () => 'tok'),
      fetch: vi.fn() as unknown as typeof fetch,
      log: vi.fn()
    }
    expect(await tellTeamsMeetingChat(value as boolean, deps)).toBe('off')
    expect(deps.getToken).not.toHaveBeenCalled()
    expect(deps.fetch).not.toHaveBeenCalled()
  })

  it('Listen start passes the saved setting, never a literal', () => {
    const index = read('index.ts')
    const calls = index.match(/tellTeamsMeetingChat\([^)]*\)/g) ?? []
    expect(calls).toEqual(['tellTeamsMeetingChat(s.teamsChatNotice)'])
  })

  it('Settings shows the exact line that is posted, says it is off by default, and writes only the toggle', () => {
    const tab = read('..', 'renderer', 'src', 'features', 'settings', 'CalendarTab.tsx')
    expect(tab).toContain("from '@shared/teams-chat-notice'")
    expect(tab).toContain('${TEAMS_NOTICE_TEXT}')
    expect(tab).toContain('Off by default.')
    expect(tab).toContain('patch({ teamsChatNotice: v })')
    expect(TEAMS_NOTICE_TEXT).toMatch(/take notes in this meeting/)
  })
})
