import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { runtimeDynamicImportHits } from '../../scripts/check-no-dynamic-import.mjs'
import { readModuleSource } from '../test-helpers/module-source'

const repo = join(__dirname, '..', '..')
const read = (...parts: string[]): string => readFileSync(join(repo, ...parts), 'utf8')
const linesOf = (text: string): number => (text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length)

const THREAD = '19:meeting_fictitious01@thread.v2'
const JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
const REQUEST = '00000000-0000-4000-8000-000000000001'

describe('Teams presence settings (D-TJ-04 ASSUMED on, dormant until configured)', () => {
  it('defaults the join row on and the connection keys empty, and keeps ipc.ts at its line cap', () => {
    expect(DEFAULT_SETTINGS.teamsNoticePresence).toBe(true)
    expect(BaseSettingsSchema.shape.teamsNoticePresence.parse(undefined)).toBe(true)
    expect(DEFAULT_SETTINGS.teamsPresenceUrl).toBe('')
    expect(BaseSettingsSchema.shape.teamsPresenceUrl.parse(undefined)).toBe('')
    expect(DEFAULT_SETTINGS.teamsPresenceScope).toBe('')
    expect(BaseSettingsSchema.shape.teamsPresenceScope.parse(undefined)).toBe('')
    const ipc = readModuleSource(__dirname, './ipc').text
    expect(ipc).toContain('rather than per vendor per user')
    expect(ipc).toContain('embedded-cloudflare-key')
    expect(ipc).toContain('the weights still download in the background')
    const omitted = { ...DEFAULT_SETTINGS } as Record<string, unknown>
    delete omitted.teamsNoticePresence
    expect(BaseSettingsSchema.parse(omitted).teamsNoticePresence).toBe(true)
    expect(linesOf(ipc)).toBe(2059)
  })
})

describe('Teams presence wire contract', () => {
  it('accepts only the plan request, response and leave shapes', async () => {
    const mod = await import('./teams-presence-contract')
    const join = { threadId: THREAD, joinWebUrl: JOIN, requestId: REQUEST }
    expect(mod.PresenceJoinRequestSchema.parse(join)).toEqual(join)
    expect(mod.PresenceJoinRequestSchema.safeParse({ ...join, title: 'stand-up' }).success).toBe(false)
    expect(
      mod.PresenceJoinRequestSchema.safeParse({ ...join, joinWebUrl: 'http://teams.microsoft.com/l/x' }).success
    ).toBe(false)
    expect(
      mod.PresenceJoinRequestSchema.safeParse({
        ...join,
        joinWebUrl: 'https://teams.live.com/l/meetup-join/19:meeting_fictitious01@thread.v2/0'
      }).success
    ).toBe(true)
    expect(mod.PresenceJoinRequestSchema.safeParse({ ...join, threadId: 'chat-1' }).success).toBe(false)
    expect(mod.PresenceJoinRequestSchema.safeParse({ ...join, requestId: 'not-a-uuid' }).success).toBe(false)
    for (const state of ['announced', 'already'] as const) {
      expect(mod.PresenceJoinResponseSchema.parse({ state })).toEqual({ state })
    }
    expect(mod.PresenceJoinResponseSchema.parse({ state: 'joining' })).toEqual({ state: 'joining' })
    expect(mod.PresenceJoinResponseSchema.parse({ state: 'refused', reason: 'not_member' })).toEqual({
      state: 'refused',
      reason: 'not_member'
    })
    expect(mod.PresenceJoinResponseSchema.safeParse({ state: 'refused', reason: 'other' }).success).toBe(false)
    expect(mod.PresenceJoinResponseSchema.safeParse({ state: 'announced', threadId: THREAD }).success).toBe(false)
    expect(mod.PresenceJoinResponseSchema.safeParse({ state: 'elsewhere' }).success).toBe(false)
    expect(mod.PresenceLeaveRequestSchema.parse({ threadId: THREAD, requestId: REQUEST })).toEqual({
      threadId: THREAD,
      requestId: REQUEST
    })
    expect(mod.PresenceLeaveResponseSchema.parse({ state: 'left' })).toEqual({ state: 'left' })
    expect(mod.PresenceLeaveResponseSchema.parse({ state: 'not_joined' })).toEqual({ state: 'not_joined' })
    expect(mod.PRESENCE_STATES).toEqual([
      'announced',
      'already',
      'joining',
      'refused',
      'busy',
      'rate_limited',
      'disabled',
      'unavailable',
      'left',
      'not_joined'
    ])
    expect(mod.PRESENCE_FALLBACK_REASONS).toEqual([
      'disabled',
      'unavailable',
      'not_member',
      'tenant',
      'scope',
      'busy',
      'rate_limited',
      'timeout',
      'network',
      'no_token'
    ])
    expect(mod.MEETING_PHASES).toEqual([
      'idle',
      'installing',
      'announced',
      'creating',
      'joining',
      'in_lobby',
      'in_call',
      'leaving',
      'done',
      'failed'
    ])
    expect(mod.MeetingPhaseSchema.parse('creating')).toBe('creating')
    expect(mod.MeetingPhaseSchema.safeParse('establishing').success).toBe(false)
  })
})

describe('Teams presence notice lines and Settings row', () => {
  it('keeps the card lines and does not announce a joined call on the overlay', async () => {
    const notice = await import('./teams-chat-notice')
    expect(notice).not.toHaveProperty('TEAMS_PRESENCE_LINES')
    const presence = readModuleSource(join(__dirname, '../main'), './teams-meeting-presence').text
    expect(presence).not.toContain('TEAMS_PRESENCE_LINES')
    expect(presence).not.toContain('Métis joined the Teams call')
    expect(notice.TEAMS_NOTICE_LINES.posted).toContain('Told the Teams meeting chat')
  })

  it('puts Join the call as Métis under the notice row, with no helper text and no connection keys', () => {
    const tab = readModuleSource(__dirname, '../renderer/src/features/settings/CalendarTab').text
    const at = tab.indexOf('Join the call as Métis')
    expect(at).toBeGreaterThan(tab.indexOf('Tell the Teams meeting chat'))
    const row = tab.slice(at, tab.indexOf('</Section>', at))
    expect(row).toContain('teamsChatNotice !== true')
    expect(row).toContain("teamsPresenceUrl === ''")
    expect(row).toContain("managedKeys.includes('teamsNoticePresence')")
    expect(row).toContain('patch({ teamsNoticePresence: v })')
    expect(row).not.toContain('desc=')
    expect(row).not.toContain('teamsPresenceScope')
    expect(row).not.toContain('teamsPresenceUrl}')
    expect(tab).not.toMatch(/autoJoin|teamsAutoJoin/)
  })

  it('wires Listen start to presence and keeps index.ts at its line cap', () => {
    const index = readModuleSource(join(__dirname, '../main'), './index').text
    expect(index).toContain('teamsMeetingPresence.onStart(s)')
    expect(index).toContain('teamsMeetingPresence.onStop()')
    expect(index).not.toMatch(/tellTeamsMeetingChat\s*\(/)
    expect(linesOf(index)).toBe(9262)
    const goneAt = index.indexOf("win.webContents.on('render-process-gone', (_e, details) => {")
    const gone = index.slice(goneAt, index.indexOf('reloadBudget.onRenderProcessGone', goneAt))
    expect(gone).toContain('teamsMeetingPresence.onStop()')
    expect(gone).toContain("typeof teamsMeetingPresence !== 'undefined'")
    expect(gone).toContain('setListeningActive(false)')
    const sign = index.slice(index.indexOf('IPC.authSignOut'), index.indexOf("microsoftAuth: 'signedOut'"))
    expect(sign).toContain('leaveTeamsPresenceBefore(authSignOut)')
    expect(sign).toContain("typeof leaveTeamsPresenceBefore === 'function'")
    expect(sign).not.toMatch(/^\s*await authSignOut\(\)/m)
    expect(index).toContain('bindTeamsPresenceQuit(app)')
    const notice = readModuleSource(join(__dirname, '../main'), './teams-meeting-notice').text
    expect(runtimeDynamicImportHits(notice)).toEqual([])
    const presence = readModuleSource(join(__dirname, '../main'), './teams-meeting-presence').text
    expect(presence).toMatch(/await teamsMeetingPresence\.finishExit\(\)[\s\S]{0,80}dropSession\(\)/)
  })
})

describe('Teams presence docs', () => {
  it('documents the presence host, the three fields that are sent, and how to turn it off', () => {
    const egress = read('docs', 'NETWORK-EGRESS.md')
    const row = egress.split('\n').find((line) => line.startsWith('| Presence |'))
    expect(row).toBeTruthy()
    const cells = row!.split('|').slice(1, -1).map((cell) => cell.trim())
    expect(cells).toHaveLength(4)
    const when = cells[2] ?? ''
    expect(when).toMatch(/Listen/)
    expect(when).toBe('Listen start (join) and Listen stop, quit, and sign-out (leave)')
    expect(when).not.toContain('thread id')
    const outside = `${cells[0]} ${cells[1]} ${cells[3]}`
    expect(outside).toContain('thread id')
    expect(outside).toContain('join link')
    expect(outside).toContain('request id')
    expect(row).toContain('teamsPresenceUrl')
    expect(row).toMatch(/empty by default/i)
  })

  it('lists the three managed keys in the example comment', () => {
    const example = read('build', 'managed-config.example.json')
    expect(example).toContain('teamsNoticePresence')
    expect(example).toContain('teamsPresenceUrl')
    expect(example).toContain('teamsPresenceScope')
    expect(JSON.parse(example)).not.toHaveProperty('teamsPresenceUrl')
  })

  it('records D-TJ-01 and that D-18 desktop invariants still hold', () => {
    const decision = read('docs', 'decisions', 'D-19-teams-presence.md')
    expect(decision).toContain('D-TJ-01')
    expect(decision).toContain('D-18')
    expect(decision).toMatch(/ASSUMED/)
    expect(decision).toMatch(/desktop/i)
  })
})
