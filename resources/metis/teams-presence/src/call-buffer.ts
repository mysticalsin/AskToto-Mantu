import type { MeetingPhase } from './contract'
import { isGraphResourceId } from './graph'

export interface MeetingNotice {
  state: string
  callId: string | null
  code: number
}

interface NoticeSlot {
  pendingCallId: string | null
  pendingState: string | null
  pendingCode: number
  extraCallId: string | null
}

export function usableCallId(value: string | null): value is string {
  return typeof value === 'string' && isGraphResourceId(value)
}

export function readNotices(body: unknown): MeetingNotice[] {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { value?: unknown }).value)) return []
  const notices: MeetingNotice[] = []
  for (const item of (body as { value: unknown[] }).value) {
    if (!item || typeof item !== 'object') continue
    const data = (item as { resourceData?: unknown }).resourceData
    const resource = (item as { resource?: unknown }).resource
    const state = data && typeof data === 'object' && typeof (data as { state?: unknown }).state === 'string'
      ? (data as { state: string }).state.toLowerCase()
      : ''
    const fromData = data && typeof data === 'object' && typeof (data as { id?: unknown }).id === 'string'
      ? (data as { id: string }).id
      : null
    const fromResource = typeof resource === 'string' ? resource.split('/').filter(Boolean).pop() ?? null : null
    const info = data && typeof data === 'object' ? (data as { resultInfo?: { code?: unknown } }).resultInfo : null
    const codeValue = info?.code
    const code = typeof codeValue === 'number' && Number.isFinite(codeValue) ? codeValue : 0
    notices.push({ state, callId: fromData ?? fromResource, code })
  }
  return notices
}

export function bufferCreatingNotice(slot: NoticeSlot, notice: MeetingNotice): void {
  if (!usableCallId(notice.callId)) return
  if (!slot.pendingCallId) slot.pendingCallId = notice.callId
  else if (notice.callId !== slot.pendingCallId && notice.callId !== slot.extraCallId && !slot.extraCallId) {
    slot.extraCallId = notice.callId
  }
  if (notice.callId === slot.pendingCallId && noticeRank(notice.state) >= noticeRank(slot.pendingState)) {
    slot.pendingState = notice.state
    slot.pendingCode = notice.code
  }
}

function noticeRank(state: string | null): number {
  if (state === 'terminated') return 3
  if (state === 'established') return 2
  if (state === 'establishing') return 1
  return 0
}

export interface MeetingRecord {
  phase: MeetingPhase
  memoPosted: boolean
  callId: string | null
  installId: string | null
  serviceUrl: string | null
  joinWebUrl: string | null
  threadId: string | null
  hungUp: boolean
  uninstalled: boolean
  muted: boolean
  startedAt: number | null
  lobbyAlarmAt: number | null
  hardCapAt: number | null
  terminalAt: number | null
  lockAt: number | null
  tenantId: string | null
  joiner: string | null
  leaveRequested: boolean
  muteRetryAt: number | null
  pendingCallId: string | null
  pendingState: string | null
  pendingCode: number
  extraCallId: string | null
  strayCallId: string | null
  mk: string
}

export function blank(mk: string, previous: MeetingRecord | null): MeetingRecord {
  return {
    phase: 'idle',
    memoPosted: false,
    callId: null,
    installId: null,
    serviceUrl: previous?.serviceUrl ?? null,
    joinWebUrl: null,
    threadId: previous?.threadId ?? null,
    hungUp: false,
    uninstalled: false,
    muted: false,
    startedAt: null,
    lobbyAlarmAt: null,
    hardCapAt: null,
    terminalAt: previous?.phase === 'idle' ? previous.terminalAt : null,
    lockAt: null,
    tenantId: null,
    joiner: null,
    leaveRequested: false,
    muteRetryAt: null,
    pendingCallId: null,
    pendingState: null,
    pendingCode: 0,
    extraCallId: null,
    strayCallId: null,
    mk
  }
}

export function outcome(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

export function safeOrigin(origin: string): string | null {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
    return url.origin
  } catch {
    return null
  }
}

export function sameMark(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return diff === 0
}
