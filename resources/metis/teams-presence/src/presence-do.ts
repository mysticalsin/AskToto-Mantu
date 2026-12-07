import { callBinding } from './allowlist'
import { audit, joinerMark, meetingKey } from './audit'
import { TEAMS_GLOBAL_SERVICE_URL, postMemo } from './bot'
import {
  blank,
  bufferCreatingNotice,
  outcome,
  readNotices,
  safeOrigin,
  sameMark,
  usableCallId,
  type MeetingNotice,
  type MeetingRecord
} from './call-buffer'
import {
  HANGUP_RETRY_MS,
  HARD_CAP_MS,
  JOIN_LIMIT,
  JOIN_WINDOW_MS,
  LOBBY_WAIT_MS,
  TERMINAL_HOLD_MS,
  isGuid,
  type MeetingPhase
} from './contract'
import type { Env } from './env'
import { deviceClaim } from './entra-jwt'
import {
  createServiceCall,
  deleteServiceCall,
  graphAppToken,
  installMeetingApp,
  lookupOnlineMeeting,
  muteServiceCall,
  proveMembership,
  uninstallMeetingApp,
  userToken,
  botToken,
  type GraphApp
} from './graph'

export const MEETING_RECORD_KEY = 'meeting'

const LOCK_MS = 2 * 60 * 1000
const HELD = new Set<MeetingPhase>([
  'announced',
  'creating',
  'joining',
  'in_lobby',
  'in_call',
  'leaving',
  'done',
  'failed'
])

export interface PresenceStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  deleteAll(): Promise<void>
  setAlarm(time: number): Promise<void>
  getAlarm(): Promise<number | null>
  deleteAlarm(): Promise<void>
}

interface JoinInput {
  threadId: string
  joinWebUrl: string
  oid: string
  tid: string
  userToken: string
  origin: string
  deviceId?: string
}

export class MeetingPresence {
  constructor(
    private readonly ctx: { storage: PresenceStorage },
    private readonly env: Env
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path === '/rate') return this.onRate(request)
    if (path === '/join') return this.onJoin(request)
    if (path === '/leave') return this.onLeave(request)
    if (path === '/callback') return this.onCallback(request)
    if (path === '/service-url') return this.onServiceUrl(request)
    return outcome(404, { error: 'not_found' })
  }

  async alarm(): Promise<void> {
    const now = Date.now()
    const slot = await this.load()
    if (!slot) return
    const hadUnknown = usableCallId(slot.strayCallId) || usableCallId(slot.extraCallId)
    if (usableCallId(slot.strayCallId)) await this.deleteUnknown(slot, slot.strayCallId)
    if (!slot.strayCallId && usableCallId(slot.extraCallId)) {
      const extra = slot.extraCallId
      slot.extraCallId = null
      await this.deleteUnknown(slot, extra)
    }
    if (hadUnknown && !slot.strayCallId) await this.schedule(slot, now)
    if (this.disabled() && this.live(slot) && slot.callId && !slot.hungUp) {
      await this.hangup(slot, 'disabled')
      return
    }
    if (slot.phase === 'leaving' && slot.callId && !slot.hungUp) {
      await this.hangup(slot, 'leave')
      return
    }
    if (this.muteDue(slot, now)) {
      await this.hangup(slot, 'mute')
      return
    }
    const waiting = slot.phase === 'joining' || slot.phase === 'in_lobby'
    if (waiting && slot.lobbyAlarmAt !== null && now >= slot.lobbyAlarmAt) {
      await this.hangup(slot, 'lobby')
      return
    }
    if (this.live(slot) && slot.hardCapAt !== null && now >= slot.hardCapAt && slot.callId && !slot.hungUp) {
      await this.hangup(slot, 'hard_cap')
      return
    }
    if (!slot.callId && !slot.hungUp && slot.hardCapAt !== null && now >= slot.hardCapAt) {
      const extra = usableCallId(slot.extraCallId) ? slot.extraCallId : null
      if (usableCallId(slot.pendingCallId)) {
        slot.callId = slot.pendingCallId
        slot.pendingCallId = null
      }
      slot.extraCallId = null
      await this.hangup(slot, 'hard_cap')
      if (extra && extra !== slot.callId) await this.deleteUnknown(slot, extra)
      return
    }
    if (slot.phase === 'idle' && !slot.callId && slot.terminalAt !== null && now >= slot.terminalAt) {
      audit('expire', 'done', 0, slot.mk)
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
      return
    }
    const terminal = slot.phase === 'done' || slot.phase === 'announced' || slot.phase === 'failed'
    if (terminal && slot.terminalAt !== null && now >= slot.terminalAt) {
      if (this.needsUninstall(slot)) await this.removeApp(slot)
      audit('expire', 'done', 0, slot.mk)
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
      return
    }
    if (terminal && this.needsUninstall(slot)) {
      await this.removeApp(slot)
      await this.save(slot)
      if (this.needsUninstall(slot)) {
        await this.armUninstallRetry(slot, now)
        return
      }
      await this.schedule(slot, now)
    }
  }

  private async onJoin(request: Request): Promise<Response> {
    const input = (await request.json()) as JoinInput
    const key = await meetingKey(input.threadId)
    const now = Date.now()
    const current = await this.load()
    if (current && HELD.has(current.phase)) {
      audit('join', 'already', 200, current.mk || key.mk)
      return outcome(200, { state: 'already' })
    }
    if (current && current.phase === 'installing' && current.lockAt !== null && now - current.lockAt < LOCK_MS) {
      audit('join', 'busy', 409, current.mk || key.mk)
      return outcome(409, { state: 'busy' })
    }
    if (current && this.needsUninstall(current)) await this.removeApp(current)
    const slot = blank(key.mk, current)
    slot.phase = 'installing'
    slot.lockAt = now
    slot.threadId = input.threadId
    slot.tenantId = input.tid
    slot.joinWebUrl = input.joinWebUrl
    slot.joiner = await joinerMark(input.oid, deviceClaim(input.deviceId))
    await this.save(slot, false)
    try {
      return await this.performJoin(slot, input, key.full, now)
    } catch {
      return this.recoverJoin(slot)
    }
  }

  private async performJoin(slot: MeetingRecord, input: JoinInput, full: string, now: number): Promise<Response> {
    if (!(await this.consumeRate(input.oid, now))) {
      await this.idle(slot)
      audit('join', 'rate_limited', 429, slot.mk)
      return outcome(429, { state: 'rate_limited' })
    }
    const rated = await this.abandon(slot)
    if (rated) return rated
    const app = this.app(input.tid)
    if (!app) return this.fail(slot)
    const delegated = await userToken(app, input.userToken)
    const afterUser = await this.abandon(slot)
    if (afterUser) return afterUser
    if (!delegated) return this.fail(slot)
    const member = await proveMembership(delegated, input.threadId)
    if (member === 'not_member') {
      await this.idle(slot)
      audit('join', 'refused', 403, slot.mk)
      return outcome(403, { state: 'refused', reason: 'not_member' })
    }
    const afterMember = await this.abandon(slot)
    if (afterMember) return afterMember
    if (member !== 'member') return this.fail(slot)
    const catalog = this.catalog()
    const application = await graphAppToken(app)
    const afterApp = await this.abandon(slot)
    if (afterApp) return afterApp
    if (!catalog || !application) return this.fail(slot)
    const installed = await installMeetingApp(application, input.threadId, catalog)
    if (!installed.ok) return this.fail(slot)
    slot.installId = installed.installId
    const afterInstall = await this.abandon(slot)
    if (afterInstall) return afterInstall
    const memoToken = await botToken(app)
    const afterBot = await this.abandon(slot)
    if (afterBot) return afterBot
    if (!memoToken) return this.fail(slot)
    const serviceUrl = slot.serviceUrl ?? TEAMS_GLOBAL_SERVICE_URL
    const trusted = slot.serviceUrl ? [slot.serviceUrl] : []
    const posted = await postMemo({
      token: memoToken,
      serviceUrl,
      threadId: input.threadId,
      trustedServiceUrls: trusted
    })
    if (posted) slot.memoPosted = true
    const afterMemo = await this.abandon(slot)
    if (afterMemo) return afterMemo
    if (!posted) return this.fail(slot)
    slot.phase = 'announced'
    const meeting = await lookupOnlineMeeting(delegated, input.joinWebUrl)
    const afterLookup = await this.abandon(slot)
    if (afterLookup) return afterLookup
    if (!meeting || meeting.threadId !== input.threadId || !isGuid(meeting.organizerId)) return this.announce(slot)
    const tenantId = meeting.organizerTid && isGuid(meeting.organizerTid) ? meeting.organizerTid : input.tid
    if (!this.tenantAllowed(tenantId)) return this.announce(slot)
    const origin = safeOrigin(input.origin)
    if (!origin) return this.announce(slot)
    slot.phase = 'creating'
    slot.hardCapAt = now + HARD_CAP_MS
    slot.startedAt = now
    slot.lockAt = null
    slot.pendingCallId = null
    slot.pendingState = null
    slot.pendingCode = 0
    slot.extraCallId = null
    slot.strayCallId = null
    await this.save(slot)
    await this.ctx.storage.setAlarm(now + HARD_CAP_MS)
    const afterArm = await this.abandon(slot)
    if (afterArm) return afterArm
    let callId: string | null = null
    try {
      callId = await createServiceCall({
        token: application,
        callbackUri: `${origin}/v1/presence/callback?k=${full}`,
        threadId: meeting.threadId,
        messageId: meeting.messageId,
        organizerId: meeting.organizerId,
        tenantId
      })
    } catch {
      return this.finishLostCreate(slot)
    }
    return this.finishCreate(slot, callId, now)
  }

  private async onLeave(request: Request): Promise<Response> {
    const body = (await request.json()) as { threadId?: unknown; oid?: unknown; deviceId?: unknown }
    const threadId = typeof body.threadId === 'string' ? body.threadId : ''
    const key = await meetingKey(threadId)
    const slot = await this.load()
    if (!slot) {
      audit('leave', 'not_joined', 200, key.mk)
      return outcome(200, { state: 'not_joined' })
    }
    const oid = typeof body.oid === 'string' ? body.oid : ''
    const mark = await joinerMark(oid, deviceClaim(body.deviceId))
    const latest = (await this.load()) ?? slot
    const callUp = Boolean(latest.callId) && !latest.hungUp && this.live(latest)
    if (!callUp) {
      const open = latest.phase === 'installing' || latest.phase === 'announced' || latest.phase === 'creating'
      if (open && !latest.callId && latest.joiner && sameMark(latest.joiner, mark)) {
        latest.leaveRequested = true
        await this.save(latest)
      }
      audit('leave', 'not_joined', 200, latest.mk)
      return outcome(200, { state: 'not_joined' })
    }
    if (!latest.joiner || !sameMark(latest.joiner, mark)) {
      audit('leave', 'refused', 403, latest.mk)
      return outcome(403, { state: 'refused', reason: 'not_member' })
    }
    const left = await this.hangup(latest, 'leave')
    if (!left) return outcome(503, { state: 'unavailable' })
    return outcome(200, { state: 'left' })
  }

  private async onCallback(request: Request): Promise<Response> {
    const slot = await this.load()
    if (!slot) return outcome(200, { ok: true })
    const notices = readNotices(await request.json())
    for (const notice of notices) {
      if (slot.phase === 'creating') {
        await this.noteCreating(slot, notice)
        continue
      }
      const lostCall = !slot.callId && usableCallId(notice.callId)
      const recoverable = slot.phase === 'announced' || slot.phase === 'done'
      if (lostCall && recoverable) {
        slot.hungUp = false
        slot.callId = notice.callId
        await this.hangup(slot, 'orphan')
        continue
      }
      if (slot.hungUp) continue
      if (!slot.callId) continue
      if (notice.callId && notice.callId !== slot.callId) continue
      if (slot.phase === 'leaving') {
        if (notice.state === 'terminated') await this.terminated(slot, notice.code)
        else if (!slot.hungUp) await this.hangup(slot, 'leave')
        continue
      }
      if (this.disabled() && this.live(slot) && slot.callId && !slot.hungUp) {
        await this.hangup(slot, 'disabled')
        break
      }
      if (notice.state === 'established') await this.established(slot)
      else if (notice.state === 'establishing') await this.lobby(slot)
      else if (notice.state === 'terminated') await this.terminated(slot, notice.code)
    }
    return outcome(200, { ok: true })
  }

  private async onServiceUrl(request: Request): Promise<Response> {
    const body = (await request.json()) as { serviceUrl?: unknown; threadId?: unknown }
    if (typeof body.serviceUrl !== 'string' || typeof body.threadId !== 'string') return outcome(200, { ok: true })
    const key = await meetingKey(body.threadId)
    const slot = (await this.load()) ?? blank(key.mk, null)
    slot.serviceUrl = body.serviceUrl
    slot.threadId = body.threadId
    slot.mk = key.mk
    const armHold = slot.phase === 'idle' && slot.terminalAt === null
    if (armHold) slot.terminalAt = Date.now() + TERMINAL_HOLD_MS
    await this.save(slot)
    if (armHold) await this.schedule(slot, Date.now())
    return outcome(200, { ok: true })
  }

  private async onRate(request: Request): Promise<Response> {
    const body = (await request.json()) as { oid?: unknown; now?: unknown }
    const oid = typeof body.oid === 'string' ? body.oid.toLowerCase() : ''
    const now = typeof body.now === 'number' ? body.now : Date.now()
    if (!isGuid(oid)) return outcome(200, { allowed: false })
    const stored = await this.ctx.storage.get<{ start?: number; count?: number }>('bucket')
    let bucket = { start: now, count: 0 }
    if (
      stored &&
      typeof stored.start === 'number' &&
      typeof stored.count === 'number' &&
      now - stored.start < JOIN_WINDOW_MS
    ) {
      bucket = { start: stored.start, count: stored.count }
    }
    if (bucket.count >= JOIN_LIMIT) return outcome(200, { allowed: false })
    bucket = { start: bucket.start, count: bucket.count + 1 }
    await this.ctx.storage.put('bucket', bucket)
    return outcome(200, { allowed: true })
  }

  private async established(slot: MeetingRecord): Promise<void> {
    if (!slot.muted && slot.callId) {
      const app = this.app(slot.tenantId)
      const token = app ? await graphAppToken(app) : null
      if (token && (await muteServiceCall(token, slot.callId))) slot.muted = true
    }
    if (!slot.muted) {
      if (slot.callId && !slot.hungUp && typeof slot.muteRetryAt !== 'number') {
        slot.muteRetryAt = Date.now() + HANGUP_RETRY_MS
        await this.save(slot)
        await this.schedule(slot, Date.now())
      }
      return
    }
    slot.muteRetryAt = null
    slot.phase = 'in_call'
    slot.lobbyAlarmAt = null
    await this.save(slot)
    await this.schedule(slot, Date.now())
    audit('callback', 'in_call', 0, slot.mk)
  }

  private async lobby(slot: MeetingRecord): Promise<void> {
    if (slot.phase !== 'joining' && slot.phase !== 'in_lobby') return
    slot.phase = 'in_lobby'
    await this.save(slot)
    await this.schedule(slot, Date.now())
  }

  private async terminated(slot: MeetingRecord, code: number): Promise<void> {
    slot.hungUp = true
    slot.phase = 'done'
    slot.joinWebUrl = null
    slot.lobbyAlarmAt = null
    slot.hardCapAt = null
    slot.terminalAt = Date.now() + TERMINAL_HOLD_MS
    await this.removeApp(slot)
    await this.save(slot)
    const now = Date.now()
    await this.schedule(slot, now)
    await this.armUninstallRetry(slot, now)
    audit('callback', 'done', code, slot.mk)
  }

  private async hangup(slot: MeetingRecord, evt: string): Promise<boolean> {
    if (slot.callId && !slot.hungUp) {
      const app = this.app(slot.tenantId)
      const token = app ? await graphAppToken(app) : null
      let deleted = false
      if (token) {
        try {
          deleted = await deleteServiceCall(token, slot.callId)
        } catch {
          deleted = false
        }
      }
      if (!deleted) {
        slot.phase = 'leaving'
        await this.save(slot)
        await this.ctx.storage.setAlarm(Date.now() + HANGUP_RETRY_MS)
        audit(evt, 'leaving', 0, slot.mk)
        return false
      }
      slot.hungUp = true
    } else {
      slot.hungUp = true
    }
    await this.removeApp(slot)
    slot.phase = 'done'
    slot.joinWebUrl = null
    slot.lobbyAlarmAt = null
    slot.hardCapAt = null
    slot.lockAt = null
    slot.terminalAt = Date.now() + TERMINAL_HOLD_MS
    await this.save(slot)
    const now = Date.now()
    await this.schedule(slot, now)
    await this.armUninstallRetry(slot, now)
    audit(evt, 'done', 0, slot.mk)
    return true
  }

  private async removeApp(slot: MeetingRecord): Promise<void> {
    if (this.env.PRESENCE_UNINSTALL === 'off' || slot.uninstalled) return
    if (!slot.installId || !slot.threadId) return
    const app = this.app(slot.tenantId)
    const token = app ? await graphAppToken(app) : null
    if (!token) return
    if (await uninstallMeetingApp(token, slot.threadId, slot.installId)) slot.uninstalled = true
  }

  private async consumeRate(oid: string, now: number): Promise<boolean> {
    const namespace = this.env.MEETING_PRESENCE
    if (!namespace || !isGuid(oid)) return false
    const stub = namespace.get(namespace.idFromName(`rate:${oid.toLowerCase()}`))
    const response = await callBinding(
      stub,
      new Request('https://presence.internal/rate', {
        method: 'POST',
        body: JSON.stringify({ oid, now })
      })
    )
    if (!response.ok) return false
    const body = (await response.json()) as { allowed?: unknown }
    return body.allowed === true
  }

  private async finishCreate(slot: MeetingRecord, callId: string | null, now: number): Promise<Response> {
    const fresh = (await this.load()) ?? slot
    if (slot.leaveRequested) fresh.leaveRequested = true
    const pendingId = usableCallId(fresh.pendingCallId) ? fresh.pendingCallId : null
    const pendingState = fresh.pendingState
    const pendingCode = fresh.pendingCode
    const extra = usableCallId(fresh.extraCallId) ? fresh.extraCallId : null
    fresh.pendingCallId = null
    fresh.pendingState = null
    fresh.pendingCode = 0
    fresh.extraCallId = null
    if (fresh.leaveRequested && callId) return this.cancelCreated(fresh, callId, pendingId, extra)
    if (!callId) {
      const orphanId = pendingId ?? extra
      if (orphanId) {
        fresh.callId = orphanId
        await this.hangup(fresh, 'orphan')
        const other = orphanId === pendingId ? extra : pendingId
        if (other && other !== orphanId) await this.deleteUnknown(fresh, other)
        return outcome(200, { state: 'announced' })
      }
      fresh.hardCapAt = null
      fresh.startedAt = null
      return this.announce(fresh)
    }
    fresh.callId = callId
    fresh.startedAt = now
    fresh.lobbyAlarmAt = now + LOBBY_WAIT_MS
    fresh.hardCapAt = now + HARD_CAP_MS
    fresh.lockAt = null
    fresh.terminalAt = null
    if (!fresh.leaveRequested) fresh.hungUp = false
    if (this.disabled()) {
      if (pendingId && pendingId !== callId) await this.deleteUnknown(fresh, pendingId)
      if (extra && extra !== callId) await this.deleteUnknown(fresh, extra)
      await this.hangup(fresh, 'disabled')
      return outcome(503, { state: 'disabled' })
    }
    fresh.phase = 'joining'
    await this.save(fresh)
    await this.adoptLeave(fresh)
    if (fresh.leaveRequested) return this.cancelCreated(fresh, callId, pendingId, extra)
    if (pendingId && pendingId !== callId) await this.deleteUnknown(fresh, pendingId)
    if (extra && extra !== callId) await this.deleteUnknown(fresh, extra)
    await this.schedule(fresh, now)
    await this.adoptLeave(fresh)
    if (fresh.leaveRequested) return this.cancelCreated(fresh, callId, null, null)
    if (pendingId === callId) await this.applyBuffered(fresh, pendingState, pendingCode)
    if (fresh.hungUp) return outcome(200, { state: 'announced' })
    audit('join', 'joining', 202, fresh.mk)
    return outcome(202, { state: 'joining' })
  }

  private async cancelCreated(
    slot: MeetingRecord,
    callId: string,
    pendingId: string | null,
    extra: string | null
  ): Promise<Response> {
    slot.callId = callId
    slot.leaveRequested = true
    const left = await this.hangup(slot, 'leave')
    if (pendingId && pendingId !== callId) await this.deleteUnknown(slot, pendingId)
    if (extra && extra !== callId && extra !== pendingId) await this.deleteUnknown(slot, extra)
    if (!left) return outcome(503, { state: 'unavailable' })
    return outcome(200, { state: 'announced' })
  }

  private async finishLostCreate(slot: MeetingRecord): Promise<Response> {
    const fresh = (await this.load()) ?? slot
    if (!fresh.hungUp && usableCallId(fresh.pendingCallId)) {
      const extra = usableCallId(fresh.extraCallId) ? fresh.extraCallId : null
      fresh.callId = fresh.pendingCallId
      fresh.pendingCallId = null
      fresh.pendingState = null
      fresh.extraCallId = null
      await this.hangup(fresh, 'orphan')
      if (extra && extra !== fresh.callId) await this.deleteUnknown(fresh, extra)
      return outcome(200, { state: 'announced' })
    }
    if (fresh.memoPosted || slot.memoPosted) return this.announce(fresh.memoPosted ? fresh : slot)
    return this.fail(fresh.memoPosted ? fresh : slot)
  }

  private async recoverJoin(slot: MeetingRecord): Promise<Response> {
    const fresh = (await this.load()) ?? slot
    if (!fresh.hungUp && !fresh.callId && usableCallId(fresh.pendingCallId)) {
      const extra = usableCallId(fresh.extraCallId) ? fresh.extraCallId : null
      fresh.callId = fresh.pendingCallId
      fresh.pendingCallId = null
      fresh.pendingState = null
      fresh.extraCallId = null
      await this.hangup(fresh, 'orphan')
      if (extra && extra !== fresh.callId) await this.deleteUnknown(fresh, extra)
      return outcome(200, { state: 'announced' })
    }
    if (fresh.callId && !fresh.hungUp && fresh.phase !== 'done') {
      const extra = usableCallId(fresh.extraCallId) ? fresh.extraCallId : null
      fresh.extraCallId = null
      await this.hangup(fresh, 'orphan')
      if (extra && extra !== fresh.callId) await this.deleteUnknown(fresh, extra)
      return outcome(200, { state: 'announced' })
    }
    if (fresh.hungUp || fresh.phase === 'done') return outcome(200, { state: 'announced' })
    if (fresh.memoPosted || slot.memoPosted) return this.announce(fresh.memoPosted ? fresh : slot)
    return this.fail(slot.memoPosted ? slot : fresh)
  }

  private async noteCreating(slot: MeetingRecord, notice: MeetingNotice): Promise<void> {
    if (!usableCallId(notice.callId)) return
    bufferCreatingNotice(slot, notice)
    await this.save(slot)
  }

  private async applyBuffered(slot: MeetingRecord, state: string | null, code: number): Promise<void> {
    if (state === 'established') await this.established(slot)
    else if (state === 'establishing') await this.lobby(slot)
    else if (state === 'terminated') await this.terminated(slot, code)
  }

  private async deleteUnknown(slot: MeetingRecord, callId: string): Promise<void> {
    if (!usableCallId(callId) || callId === slot.callId) return
    const app = this.app(slot.tenantId)
    const token = app ? await graphAppToken(app) : null
    let deleted = false
    if (token) {
      try {
        deleted = await deleteServiceCall(token, callId)
      } catch {
        deleted = false
      }
    }
    if (deleted) {
      if (slot.strayCallId === callId) slot.strayCallId = null
      if (slot.extraCallId === callId) slot.extraCallId = null
      await this.save(slot)
      audit('orphan', slot.phase, 0, slot.mk)
      return
    }
    if (slot.strayCallId && slot.strayCallId !== callId) {
      if (!slot.extraCallId) slot.extraCallId = callId
    } else {
      slot.strayCallId = callId
    }
    await this.save(slot)
    const soon = Date.now() + HANGUP_RETRY_MS
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current <= Date.now() || soon < current) {
      await this.ctx.storage.setAlarm(soon)
    }
  }

  private async announce(slot: MeetingRecord): Promise<Response> {
    await this.removeApp(slot)
    slot.phase = 'announced'
    slot.lockAt = null
    slot.terminalAt = Date.now() + TERMINAL_HOLD_MS
    const now = Date.now()
    await this.save(slot)
    await this.schedule(slot, now)
    await this.armUninstallRetry(slot, now)
    audit('join', 'announced', 200, slot.mk)
    return outcome(200, { state: 'announced' })
  }

  private async fail(slot: MeetingRecord): Promise<Response> {
    await this.removeApp(slot)
    await this.idle(slot)
    audit('join', 'unavailable', 503, slot.mk)
    return outcome(503, { state: 'unavailable' })
  }

  private async idle(slot: MeetingRecord): Promise<void> {
    slot.phase = 'idle'
    slot.lockAt = null
    slot.memoPosted = false
    slot.callId = null
    slot.joinWebUrl = null
    slot.hardCapAt = null
    if (slot.serviceUrl && slot.terminalAt === null) slot.terminalAt = Date.now() + TERMINAL_HOLD_MS
    await this.save(slot)
    if (slot.terminalAt !== null) await this.schedule(slot, Date.now())
  }

  private async schedule(slot: MeetingRecord, now: number): Promise<void> {
    const times: number[] = []
    if (this.muteArmed(slot, now)) times.push(slot.muteRetryAt as number)
    const waiting = slot.phase === 'joining' || slot.phase === 'in_lobby'
    if (waiting && slot.lobbyAlarmAt !== null && slot.lobbyAlarmAt >= now) times.push(slot.lobbyAlarmAt)
    const capped = waiting || slot.phase === 'in_call'
    if (capped && slot.hardCapAt !== null && slot.hardCapAt >= now && slot.callId && !slot.hungUp) {
      times.push(slot.hardCapAt)
    }
    const unconfirmed = slot.phase === 'announced' || slot.phase === 'installing' || slot.phase === 'creating'
    if (unconfirmed && !slot.callId && !slot.hungUp && slot.hardCapAt !== null && slot.hardCapAt >= now) {
      times.push(slot.hardCapAt)
    }
    const terminal = slot.phase === 'done' || slot.phase === 'announced' || slot.phase === 'failed'
    if (terminal && slot.terminalAt !== null) times.push(slot.terminalAt)
    if (slot.phase === 'idle' && slot.terminalAt !== null) times.push(slot.terminalAt)
    if (slot.strayCallId) times.push(now + HANGUP_RETRY_MS)
    if (times.length === 0) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    await this.ctx.storage.setAlarm(Math.min(...times))
  }

  private app(tenantId: string | null): GraphApp | null {
    const appId = this.env.PRESENCE_APP_ID ?? ''
    const secret = this.env.PRESENCE_CLIENT_SECRET ?? ''
    if (!tenantId || !isGuid(appId) || !isGuid(tenantId) || secret.length === 0) return null
    return { appId, secret, tenantId }
  }

  private catalog(): string | null {
    const id = this.env.TEAMS_APP_CATALOG_ID ?? ''
    return isGuid(id) ? id : null
  }

  private needsUninstall(slot: MeetingRecord): boolean {
    if (this.env.PRESENCE_UNINSTALL === 'off' || slot.uninstalled) return false
    return Boolean(slot.installId) && Boolean(slot.threadId)
  }

  private async armUninstallRetry(slot: MeetingRecord, now: number): Promise<void> {
    if (!this.needsUninstall(slot) || slot.terminalAt === null) return
    const retryAt = now + HANGUP_RETRY_MS
    if (retryAt < slot.terminalAt) await this.ctx.storage.setAlarm(retryAt)
  }

  private tenantAllowed(tenantId: string): boolean {
    const allowed = (this.env.ALLOWED_TENANTS ?? '')
      .split(',')
      .map(item => item.trim().toLowerCase())
    return allowed.includes(tenantId.toLowerCase())
  }

  private disabled(): boolean {
    return this.env.PRESENCE_ENABLED !== 'on'
  }

  private live(slot: MeetingRecord): boolean {
    return slot.phase === 'joining' || slot.phase === 'in_lobby' || slot.phase === 'in_call' || slot.phase === 'leaving'
  }

  private async load(): Promise<MeetingRecord | null> {
    const value = await this.ctx.storage.get<MeetingRecord>(MEETING_RECORD_KEY)
    if (!value || typeof value.phase !== 'string' || typeof value.mk !== 'string') return null
    return value
  }

  private async save(slot: MeetingRecord, adopt = true): Promise<void> {
    if (adopt) await this.adoptLeave(slot)
    await this.ctx.storage.put(MEETING_RECORD_KEY, slot)
  }

  private async adoptLeave(slot: MeetingRecord): Promise<void> {
    const stored = await this.load()
    if (stored?.leaveRequested) slot.leaveRequested = true
  }

  private async abandon(slot: MeetingRecord): Promise<Response | null> {
    await this.adoptLeave(slot)
    if (!slot.leaveRequested) return null
    if (!slot.memoPosted) return this.fail(slot)
    slot.hardCapAt = null
    slot.startedAt = null
    return this.announce(slot)
  }

  private muteDue(slot: MeetingRecord, now: number): boolean {
    return (
      typeof slot.muteRetryAt === 'number' &&
      now >= slot.muteRetryAt &&
      Boolean(slot.callId) &&
      !slot.hungUp &&
      !slot.muted
    )
  }

  private muteArmed(slot: MeetingRecord, now: number): boolean {
    return (
      typeof slot.muteRetryAt === 'number' &&
      slot.muteRetryAt >= now &&
      Boolean(slot.callId) &&
      !slot.hungUp &&
      !slot.muted
    )
  }
}
