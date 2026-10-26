// Test support for the multi-user scenarios: ONE shared fake meeting that several bots can join, a process gate that can
// freeze a bot (a crashed or partitioned process), an in-process dispatcher driven by the REAL schedulerTick, and a
// desktop that polls status() like the product will.
import type { D1DatabaseLike } from '../../../../operator/src/d1'
import { SCHEDULER_TICK_MS, schedulerTick, status, topLiveClaim, type MeetingStatus } from '../../../../operator/src/meeting-claims'
import { meetingKeyFromJoinUrl } from '../../../../src/shared/meeting-participant/meeting-key'
import { POLICY, enrol, meetingKit, sk, type Kit } from '../../../../operator/src/meeting-claims-test-kit'
import { BotRunner } from '../../core/bot-runner'
import type { BotOutcome } from '../../core/bot-runner'
import type { Cancel, Clock, LeaseClient, Participant, Scheduler, TranscriptChunk } from '../../core/types'
import { FAKE_JOIN_URL, FakeMeetingProvider } from '../../fake/fake-meeting'
import type { FakeMeetingOptions } from '../../fake/fake-meeting'
import { FakeSummarizer, FakeTranscriber } from '../../fake/fake-transcriber'
import { VirtualClock } from '../../fake/virtual-clock'
import { channelsFor } from '../../../../operator/src/meeting-delivery'
import type { DeliveryPreference } from '../../../../operator/src/meeting-claims'
import { exportMarkdown } from '../../pipeline/markdown'
import type { MeetingGap } from '../../pipeline/markdown'
import { computeMetrics } from '../../pipeline/metrics'
import { buildNotes } from '../../pipeline/notes'
import { AuditCollector, SCRIPT } from '../scenario-kit'
import { ClaimsLeaseClient, testSealer } from './claims-lease-client'

// ---- the shared meeting ---------------------------------------------------------------------------------------------

type Op = (p: FakeMeetingProvider) => void

/**
 * One virtual meeting, many bot sessions. Every scripted event is applied to each session and replayed to a session
 * created later (events already in the past fire at once, so a late bot sees who is in the call and who is speaking).
 */
export class SharedFakeMeeting {
  readonly providers: FakeMeetingProvider[] = []
  private readonly ops: Op[] = []

  constructor(
    private readonly clock: VirtualClock,
    private readonly options: Omit<FakeMeetingOptions, 'clock'> & {
      /** Whether the provider marks other sessions' bots `isBot` in the roster. Default false: the adversarial case. */
      flagPeerBots?: boolean
    } = {}
  ) {}

  private apply(op: Op): void {
    this.ops.push(op)
    for (const p of this.providers) op(p)
  }

  participantJoins(atMs: number, p: { id: string; name: string; isHost?: boolean }): void {
    this.apply((x) => x.participantJoins(atMs, p))
  }
  speak(id: string, fromMs: number, toMs: number, hz: number): void {
    this.apply((x) => x.speak(id, fromMs, toMs, hz))
  }
  chat(atMs: number, fromId: string, text: string): void {
    this.apply((x) => x.chat(atMs, fromId, text))
  }
  removeBot(atMs: number): void {
    this.apply((x) => x.removeBot(atMs))
  }
  endMeeting(atMs: number): void {
    this.apply((x) => x.endMeeting(atMs))
  }

  /**
   * A fresh session for one bot. Like a real call, it sees every other bot that is in the meeting (in the roster, flagged
   * `isBot` only when `flagPeerBots` is set) and receives the chat they post.
   */
  newProvider(): FakeMeetingProvider {
    const { flagPeerBots, ...rest } = this.options
    const p = new FakeMeetingProvider({ ...rest, botId: `bot-${this.providers.length + 1}`, clock: this.clock })
    const peerEntry = (q: FakeMeetingProvider) => ({
      id: q.botId,
      name: q.botName ?? '',
      isHost: false,
      isBot: flagPeerBots ?? false
    })
    p.relayChat = (fromId, text) => {
      for (const q of this.providers) if (q !== p) q.receiveChat(fromId, text)
    }
    p.onAdmitted = () => {
      for (const q of this.providers) {
        if (q === p || q.admittedAtMs === null || q.leftAtMs !== null) continue
        q.peerEnters({ ...peerEntry(p), name: p.botName ?? '' })
        p.peerEnters(peerEntry(q))
      }
    }
    p.onDeparted = () => {
      for (const q of this.providers) if (q !== p) q.peerLeaves(p.botId)
    }
    this.providers.push(p)
    for (const op of this.ops) op(p)
    return p
  }

  /** Bots that were admitted and have not left: what a human would see as "Métis notes for ..." in the roster. */
  botsInMeeting(): FakeMeetingProvider[] {
    return this.providers.filter((p) => p.admittedAtMs !== null && p.leftAtMs === null)
  }

  /** Every human who was ever in the call (bots excluded), de-duplicated by id. */
  humans(): Participant[] {
    const seen = new Map<string, Participant>()
    for (const p of this.providers) for (const h of p.rosterSnapshot()) if (!h.isBot) seen.set(h.id, h)
    return [...seen.values()]
  }
}

// ---- crash / freeze -------------------------------------------------------------------------------------------------

/**
 * Freezes one bot process. While frozen its timers do not fire and its Operator calls wait; on thaw the missed timers
 * fire once and the waiting calls go out late, which is exactly what a paused or partitioned worker looks like.
 */
export class ProcessGate {
  private isFrozen = false
  private readonly waiters: (() => void)[] = []
  private readonly deferred = new Set<() => void>()

  get frozen(): boolean {
    return this.isFrozen
  }
  freeze(): void {
    this.isFrozen = true
  }
  thaw(): void {
    this.isFrozen = false
    const late = [...this.deferred]
    this.deferred.clear()
    for (const w of this.waiters.splice(0)) w()
    for (const f of late) f()
  }

  private passed(): Promise<void> {
    return this.isFrozen ? new Promise((r) => this.waiters.push(r)) : Promise.resolve()
  }

  scheduler(inner: Scheduler): Scheduler {
    const wrap = (fn: () => void, flag: { off: boolean }) => {
      const task = (): void => {
        if (!flag.off) fn()
      }
      return () => (this.isFrozen ? void this.deferred.add(task) : task())
    }
    const cancelOf = (flag: { off: boolean }, c: Cancel): Cancel => () => {
      flag.off = true
      c()
    }
    return {
      setTimeout: (fn, ms) => {
        const flag = { off: false }
        return cancelOf(flag, inner.setTimeout(wrap(fn, flag), ms))
      },
      setInterval: (fn, ms) => {
        const flag = { off: false }
        return cancelOf(flag, inner.setInterval(wrap(fn, flag), ms))
      }
    }
  }

  lease(inner: LeaseClient): LeaseClient {
    return {
      acquire: async (r) => (await this.passed(), inner.acquire(r)),
      heartbeat: async (f) => (await this.passed(), inner.heartbeat(f)),
      appendChunk: async (f, c) => (await this.passed(), inner.appendChunk(f, c)),
      objection: async (f, k) => (await this.passed(), inner.objection(f, k)),
      leave: async (f, r) => (await this.passed(), inner.leave(f, r)),
      closeGap: async (f, at) => (await this.passed(), inner.closeGap(f, at))
    }
  }
}

// ---- dispatcher -----------------------------------------------------------------------------------------------------

export interface LaunchedBot {
  claimId: string
  userName: string
  runner: BotRunner
  provider: FakeMeetingProvider
  gate: ProcessGate
  audit: AuditCollector
  transcriber: FakeTranscriber
  launchedAt: number
  settled: boolean
  outcome: Promise<BotOutcome>
  result: BotOutcome | null
}

/**
 * Stand-in for the worker pool. The REAL `schedulerTick` decides who to dispatch; this starts a BotRunner for that
 * claim in its own fake session of the shared meeting. A claim that already has a running bot is not started twice.
 */
export class BotDispatcher {
  readonly bots: LaunchedBot[] = []
  readonly dispatchLog: { at: number; meetingKey: string; claimId: string }[] = []
  private cancelTick: Cancel | null = null

  constructor(
    private readonly deps: {
      db: D1DatabaseLike
      clock: VirtualClock
      lease: ClaimsLeaseClient
      room: SharedFakeMeeting
      joinUrl: string
      lang?: string
    }
  ) {}

  startTicking(): void {
    this.cancelTick = this.deps.clock.setInterval(() => void this.tick(), SCHEDULER_TICK_MS)
  }
  stopTicking(): void {
    this.cancelTick?.()
  }

  /** One scheduler tick (killSwitch from the lease client's flags, as the Operator would read its env). */
  async tick(): Promise<void> {
    const { db, clock, lease } = this.deps
    let res
    try {
      res = await schedulerTick(db, { now: clock.now(), killSwitch: lease.flags.killSwitch })
    } catch {
      return
    }
    for (const d of res.dispatch) await this.launch(d.meetingKey, d.claimId)
  }

  /** First join at the scheduled start: the top-ranked live claim, same rule the tick uses afterwards. */
  async dispatchInitial(meetingKey: string): Promise<LaunchedBot | null> {
    const { db, clock, lease } = this.deps
    if (lease.flags.killSwitch) return null
    const top = await topLiveClaim(db, meetingKey, clock.now())
    return top ? this.launch(meetingKey, top.claim_id) : null
  }

  running(claimId: string): LaunchedBot | undefined {
    return this.bots.find((b) => b.claimId === claimId && !b.settled)
  }
  byClaim(claimId: string): LaunchedBot[] {
    return this.bots.filter((b) => b.claimId === claimId)
  }

  private async launch(meetingKey: string, claimId: string): Promise<LaunchedBot | null> {
    if (this.running(claimId)) return null
    const { db, clock, lease, room, joinUrl, lang } = this.deps
    const row = await db
      .prepare('SELECT display_name FROM meeting_claims WHERE claim_id = ?')
      .bind(claimId)
      .first<{ display_name: string }>()
    if (!row) return null
    this.dispatchLog.push({ at: clock.now(), meetingKey, claimId })
    const gate = new ProcessGate()
    const provider = room.newProvider()
    const audit = new AuditCollector()
    const transcriber = new FakeTranscriber(SCRIPT)
    const runner = new BotRunner({
      clock,
      scheduler: gate.scheduler(clock),
      lease: gate.lease(lease),
      adapter: provider,
      transcriber,
      audit,
      config: { meetingKey, claimId, joinUrl, hostName: row.display_name, lang: lang ?? 'en' }
    })
    const bot: LaunchedBot = {
      claimId,
      userName: row.display_name,
      runner,
      provider,
      gate,
      audit,
      transcriber,
      launchedAt: clock.now(),
      settled: false,
      result: null,
      outcome: runner.run()
    }
    void bot.outcome.then((o) => {
      bot.settled = true
      bot.result = o
    })
    this.bots.push(bot)
    return bot
  }
}

// ---- desktop --------------------------------------------------------------------------------------------------------

/** One user's Métis desktop: polls its own claim every 10 s, which is also its liveness signal. */
export class Desktop {
  last: MeetingStatus | null = null
  private cancel: Cancel | null = null

  constructor(
    private readonly db: D1DatabaseLike,
    private readonly clock: Clock & Scheduler,
    readonly userId: string,
    readonly claimId: string
  ) {}

  async poll(): Promise<MeetingStatus> {
    this.last = await status(this.db, { now: this.clock.now(), claimId: this.claimId })
    return this.last
  }
  startPolling(everyMs = 10_000): void {
    this.cancel = this.clock.setInterval(() => void this.poll(), everyMs)
  }
  stopPolling(): void {
    this.cancel?.()
  }
}

// ---- reading the outcome back from D1 -------------------------------------------------------------------------------

export interface StoredChunk extends TranscriptChunk {
  epoch: number
}

export async function storedChunks(db: D1DatabaseLike, meetingKey: string): Promise<StoredChunk[]> {
  const r = await db
    .prepare(
      'SELECT lease_epoch, seq, speaker, start_ms, end_ms, text_sealed FROM meeting_transcript_chunks WHERE meeting_key = ? ORDER BY lease_epoch, seq'
    )
    .bind(meetingKey)
    .all<{
      lease_epoch: number
      seq: number
      speaker: string | null
      start_ms: number
      end_ms: number
      text_sealed: Uint8Array
    }>()
  return (r.results ?? []).map((c) => ({
    epoch: c.lease_epoch,
    seq: c.seq,
    speaker: c.speaker,
    startMs: c.start_ms,
    endMs: c.end_ms,
    text: testSealer.open(c.text_sealed)
  }))
}

export async function storedGaps(db: D1DatabaseLike, meetingKey: string): Promise<MeetingGap[]> {
  const r = await db
    .prepare('SELECT from_at, to_at, reason FROM meeting_gaps WHERE meeting_key = ? ORDER BY from_at')
    .bind(meetingKey)
    .all<{ from_at: number; to_at: number | null; reason: string }>()
  return (r.results ?? []).map((g) => ({ fromAt: g.from_at, toAt: g.to_at, reason: g.reason }))
}

export interface Enrolled {
  userId: string
  claimId: string
  email?: string
  delivery: DeliveryPreference
}

/** What the summary worker does once the session is `ended`: notes from the stored chunks, packages for the enrolled. */
export async function summarizeFromStore(
  db: D1DatabaseLike,
  room: SharedFakeMeeting,
  meetingKey: string,
  enrolled: Enrolled[]
) {
  const chunks = await storedChunks(db, meetingKey)
  const gaps = await storedGaps(db, meetingKey)
  const roster = room.humans()
  const notes = await buildNotes(new FakeSummarizer(), chunks, roster)
  const metrics = computeMetrics(chunks)
  const markdown = exportMarkdown({ title: 'Launch sync', startedAt: 0, notes, segments: chunks, gaps, metrics })
  // Routing is the Operator's (`channelsFor`, the authoritative delivery module): who receives what, and the vault
  // fallback for an email preference without a verified address. This builds no package of its own.
  const packages = enrolled.flatMap((e) =>
    channelsFor(e.delivery, Boolean(e.email)).channels.map((channel) => ({
      userId: e.userId,
      channel,
      to: channel === 'email' ? e.email : undefined,
      body: { notes, markdown }
    }))
  )
  return { chunks, gaps, roster, notes, metrics, markdown, packages }
}

// ---- the whole world ------------------------------------------------------------------------------------------------

export const ADA = { id: 'p-ada', name: 'Ada Example', isHost: true }
export const BEN = { id: 'p-ben', name: 'Ben Sample', isHost: false }
export const CLEO = { id: 'p-cleo', name: 'Cleo Demo', isHost: false }

/** Two spellings of one Meet link: the key must come out the same. */
export const MEET_URL_A = 'https://meet.google.com/abc-defg-hij'
export const MEET_URL_B = 'https://MEET.google.com/abc-defg-hij?authuser=2&hs=122'

export interface ClaimsWorld {
  clock: VirtualClock
  kit: Kit
  lease: ClaimsLeaseClient
  room: SharedFakeMeeting
  dispatcher: BotDispatcher
  desktops: Desktop[]
  enrolled: Enrolled[]
  enrolUser(u: {
    userId: string
    name: string
    url?: string
    isOrganizer?: boolean
    delivery?: DeliveryPreference
    email?: string
    /** The organisation the person belongs to; default is the kit's POLICY org. One bot runs per (meeting, org). */
    orgId?: string
  }): Promise<{ meetingKey: string; claimId: string; desktop: Desktop }>
  /** Ada, Ben and Cleo in the call; Ada and Ben talk in turn for about 100 s; the meeting ends at `endAtMs`. */
  scriptMeeting(endAtMs?: number): void
}

export function buildClaimsWorld(options: ConstructorParameters<typeof SharedFakeMeeting>[1] = {}): ClaimsWorld {
  const clock = new VirtualClock(0)
  const kit = meetingKit()
  const lease = new ClaimsLeaseClient(kit.db, clock)
  const room = new SharedFakeMeeting(clock, options)
  const dispatcher = new BotDispatcher({ db: kit.db, clock, lease, room, joinUrl: FAKE_JOIN_URL })
  const desktops: Desktop[] = []
  const enrolled: Enrolled[] = []
  return {
    clock,
    kit,
    lease,
    room,
    dispatcher,
    desktops,
    enrolled,
    async enrolUser(u) {
      const key = await meetingKeyFromJoinUrl(u.url ?? MEET_URL_A)
      if (!key.ok) throw new Error(`no key: ${key.reason}`)
      const claimId = await enrol(kit.db, {
        userId: u.userId,
        now: clock.now(),
        meetingKey: key.meetingKey,
        displayName: u.name,
        isOrganizer: u.isOrganizer ?? false,
        delivery: u.delivery ?? 'vault',
        ...(u.orgId ? { policy: { ...POLICY, orgId: u.orgId } } : {})
      })
      const desktop = new Desktop(kit.db, clock, u.userId, claimId)
      desktop.startPolling()
      desktops.push(desktop)
      enrolled.push({ userId: u.userId, claimId, email: u.email, delivery: u.delivery ?? 'vault' })
      // The stored session key (`<meeting key>@<org id>`): scenarios address sessions, chunks and gaps by it.
      return { meetingKey: sk(key.meetingKey, u.orgId ?? POLICY.orgId), claimId, desktop }
    },
    scriptMeeting(endAtMs) {
      room.participantJoins(0, ADA)
      room.participantJoins(0, BEN)
      room.participantJoins(0, CLEO)
      room.speak(ADA.id, 4_000, 24_000, 300)
      room.speak(BEN.id, 25_000, 45_000, 500)
      room.speak(ADA.id, 46_000, 66_000, 300)
      room.speak(BEN.id, 67_000, 87_000, 500)
      room.speak(ADA.id, 88_000, 108_000, 300)
      room.speak(BEN.id, 109_000, 129_000, 500)
      if (endAtMs !== undefined) room.endMeeting(endAtMs)
    }
  }
}
