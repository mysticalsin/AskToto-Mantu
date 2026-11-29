/** Synthetic Home snapshots for the G51 tests. No real names, turns or ids. */
import type { HomeSnapshotOk } from '../../../../shared/home'

export const CONV_A = `c_${'a'.repeat(32)}`
export const CONV_B = `c_${'b'.repeat(32)}`
export const CONV_C = `c_${'c'.repeat(32)}`
export const TURN_1 = `t_${'1'.repeat(32)}`
export const TURN_2 = `t_${'2'.repeat(32)}`
export const USER_ASSISTANT = `a_${'d'.repeat(32)}`

const conversation = (id: string, assistantId: string, updatedAt: number, status: 'live' | 'dead' = 'live') => ({
  id,
  assistantId,
  status,
  deadReason: status === 'dead' ? ('assistant-archived' as const) : null,
  linkedFrom: null,
  supersededBy: null,
  updatedAt,
  turnCount: 4
})

export function syntheticSnapshot(over: Partial<HomeSnapshotOk> = {}): HomeSnapshotOk {
  return {
    ok: true,
    workspace: {
      ok: true,
      rev: 1,
      selectedConversationId: null,
      counts: { unreadConversations: 1, readConversations: 1, archivedConversations: 1 },
      items: [
        {
          conversation: conversation(CONV_A, 'sys-sales', 300),
          unread: true,
          unreadTurns: 2,
          pinned: false,
          archived: false
        },
        {
          conversation: conversation(CONV_B, USER_ASSISTANT, 200),
          unread: false,
          unreadTurns: 0,
          pinned: true,
          archived: false
        },
        {
          conversation: conversation(CONV_C, 'sys-sales', 100, 'dead'),
          unread: true,
          unreadTurns: 1,
          pinned: false,
          archived: true
        }
      ],
      pinnedAssistantIds: [USER_ASSISTANT]
    },
    assistantsAvailable: true,
    assistants: [
      { assistantId: 'sys-sales', name: 'Sales', base: 'sales', system: true, archived: false },
      { assistantId: USER_ASSISTANT, name: 'Synthetic Analyst', base: 'general', system: false, archived: false }
    ],
    cues: {
      role: { assistantId: 'sys-sales', name: 'Sales' },
      meeting: 'idle',
      quiet: { mode: 'off', active: false, share: 'unknown' }
    },
    ...over
  }
}
