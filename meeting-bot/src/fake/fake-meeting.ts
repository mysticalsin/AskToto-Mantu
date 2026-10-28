import type {
  AudioFrame,
  ChatMessage,
  JoinAdapter,
  JoinRequest,
  MeetingSession,
  Participant,
  SessionEnd
} from '../core/types'
import { JoinDeniedError } from '../core/types'
import type { VirtualClock } from './virtual-clock'

export type LobbyMode = 'admit' | 'deny' | 'timeout'
export interface FakeMeetingOptions {
  clock: VirtualClock
  joinUrl?: string
  /** 'admit' lets the bot in after delayMs; 'deny' refuses after delayMs; 'timeout' never answers. */
  lobby?: { mode: LobbyMode; delayMs: number }
  /** Per-participant audio streams (Zoom-SDK style) when true, one mixed stream (browser style) when false. */
  perSpeakerStreams?: boolean
  frameMs?: number
  /** Latency of sendChat on the virtual clock. */
  chatLatencyMs?: number
  /** Misbehaving adapter: reports the camera/mic still on after join. */
  cameraStaysOn?: boolean
  micStaysOn?: boolean
  /** Roster id this session's bot gets. Several bots in one meeting need distinct ids (see SharedFakeMeeting). */
  botId?: string
}

export const FAKE_JOIN_URL = 'https://meet.example.test/abc-defg-hij'
export const BOT_ID = 'bot'
const SAMPLE_RATE = 16_000 as const

class FrameQueue implements AsyncIterable<AudioFrame> {
  private readonly items: AudioFrame[] = []
  private waiter: ((r: IteratorResult<AudioFrame>) => void) | null = null
  private done = false

  push(f: AudioFrame): void {
    if (this.done) return
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w({ value: f, done: false })
    } else this.items.push(f)
  }
  end(): void {
    this.done = true
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w({ value: undefined, done: true })
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<AudioFrame> {
    return {
      next: () => {
        const v = this.items.shift()
        if (v) return Promise.resolve({ value: v, done: false })
        if (this.done) return Promise.resolve({ value: undefined, done: true })
        return new Promise((res) => {
          this.waiter = res
        })
      }
    }
  }
}

/** Scripted virtual meeting. All times are absolute virtual-clock ms. Synthetic names and tones only. */
export class FakeMeetingProvider implements JoinAdapter {
  readonly provider = 'meet' as const
  readonly sentChat: { atMs: number; text: string }[] = []
  leaveReason: string | null = null
  leftAtMs: number | null = null
  admittedAtMs: number | null = null

  private readonly clock: VirtualClock
  /** Wired by a shared room: called with (botId, text) when this session's bot posts to the chat. */
  relayChat: ((fromId: string, text: string) => void) | null = null
  /** Wired by a shared room: called once this session's bot is in the roster / when it has left it. */
  onAdmitted: (() => void) | null = null
  onDeparted: (() => void) | null = null

  private readonly opts: Required<Omit<FakeMeetingOptions, 'clock'>>
  private readonly roster: Participant[] = []
  private readonly everSeen: Participant[] = []
  private readonly speaking = new Map<string, { hz: number; phase: number }>()
  private readonly rosterCbs = new Set<(r: Participant[]) => void>()
  private readonly chatCbs = new Set<(m: ChatMessage) => void>()
  private readonly speakerCbs = new Set<(id: string | null, at: number) => void>()
  private queue = new FrameQueue()
  private live = false
  private cancelFrames: (() => void) | null = null
  private resolveEnded: (e: SessionEnd) => void = () => {}
  private readonly endedPromise: Promise<SessionEnd>
  private currentSpeaker: string | null = null

  constructor(options: FakeMeetingOptions) {
    this.clock = options.clock
    this.opts = {
      joinUrl: options.joinUrl ?? FAKE_JOIN_URL,
      lobby: options.lobby ?? { mode: 'admit', delayMs: 1_000 },
      perSpeakerStreams: options.perSpeakerStreams ?? false,
      frameMs: options.frameMs ?? 500,
      chatLatencyMs: options.chatLatencyMs ?? 200,
      cameraStaysOn: options.cameraStaysOn ?? false,
      micStaysOn: options.micStaysOn ?? false,
      botId: options.botId ?? BOT_ID
    }
    this.endedPromise = new Promise((r) => {
      this.resolveEnded = r
    })
  }

  matches(joinUrl: string): boolean {
    return joinUrl.startsWith('https://meet.example.test/')
  }

  /** Roster as the bot last saw it (test inspection; includes the bot while it is in the meeting). */
  rosterSnapshot(): Participant[] {
    return this.everSeen.map((p) => ({ ...p }))
  }

  /** This session's own bot as it appears in the roster. */
  get botId(): string {
    return this.opts.botId
  }
  get botName(): string | null {
    return this.roster.find((p) => p.id === this.opts.botId)?.name ?? null
  }

  /** Another participant (typically another bot) that the room reports to this session. Not part of `rosterSnapshot`. */
  peerEnters(p: Participant): void {
    if (this.roster.some((x) => x.id === p.id)) return
    this.roster.push({ ...p })
    if (this.live) this.emitRoster()
  }
  peerLeaves(id: string): void {
    const i = this.roster.findIndex((p) => p.id === id)
    if (i < 0) return
    this.roster.splice(i, 1)
    if (this.live) this.emitRoster()
  }
  /** A chat message from someone outside this session (another session's bot), delivered like any other. */
  receiveChat(fromId: string, text: string): void {
    if (!this.live) return
    for (const cb of [...this.chatCbs]) cb({ atMs: this.clock.now(), fromId, text })
  }

  get joinUrl(): string {
    return this.opts.joinUrl
  }

  // ---- scripting --------------------------------------------------------------------------------------

  private at(atMs: number, fn: () => void): void {
    this.clock.setTimeout(fn, Math.max(0, atMs - this.clock.now()))
  }

  participantJoins(atMs: number, p: { id: string; name: string; isHost?: boolean }): void {
    this.at(atMs, () => {
      const joined = { id: p.id, name: p.name, isHost: p.isHost ?? false, isBot: false }
      this.roster.push(joined)
      this.everSeen.push(joined)
      this.emitRoster()
    })
  }
  participantLeaves(atMs: number, id: string): void {
    this.at(atMs, () => {
      const i = this.roster.findIndex((p) => p.id === id)
      if (i >= 0) this.roster.splice(i, 1)
      this.speaking.delete(id)
      this.emitRoster()
      this.refreshSpeaker()
    })
  }
  /** Participant `id` talks (a synthetic sine at `hz`) from fromMs to toMs. */
  speak(id: string, fromMs: number, toMs: number, hz: number): void {
    this.at(fromMs, () => {
      this.speaking.set(id, { hz, phase: 0 })
      this.refreshSpeaker()
    })
    this.at(toMs, () => {
      this.speaking.delete(id)
      this.refreshSpeaker()
    })
  }
  chat(atMs: number, fromId: string, text: string): void {
    this.at(atMs, () => {
      if (!this.live) return
      for (const cb of [...this.chatCbs]) cb({ atMs: this.clock.now(), fromId, text })
    })
  }
  removeBot(atMs: number): void {
    this.at(atMs, () => this.finish({ kind: 'removed_by_host' }))
  }
  endMeeting(atMs: number): void {
    this.at(atMs, () => this.finish({ kind: 'ended' }))
  }

  // ---- adapter ----------------------------------------------------------------------------------------

  async join(req: JoinRequest): Promise<MeetingSession> {
    const { mode, delayMs } = this.opts.lobby
    await new Promise<void>((resolve, reject) => {
      const abort = (): void => {
        cancel()
        reject(new Error('join aborted'))
      }
      const cancel =
        mode === 'timeout'
          ? () => {}
          : this.clock.setTimeout(() => {
              req.signal.removeEventListener('abort', abort)
              if (mode === 'deny') reject(new JoinDeniedError())
              else resolve()
            }, delayMs)
      if (req.signal.aborted) return abort()
      req.signal.addEventListener('abort', abort, { once: true })
    })
    this.admittedAtMs = this.clock.now()
    const bot = { id: this.opts.botId, name: req.displayName, isHost: false, isBot: true }
    this.roster.push(bot)
    this.everSeen.push(bot)
    this.live = true
    this.onAdmitted?.()
    this.emitRoster()
    this.cancelFrames = this.clock.setInterval(() => this.tick(), this.opts.frameMs)
    return this.session()
  }

  // ---- internals --------------------------------------------------------------------------------------

  private emitRoster(): void {
    const snap = this.roster.map((p) => ({ ...p }))
    for (const cb of [...this.rosterCbs]) cb(snap)
  }

  private refreshSpeaker(): void {
    const first = [...this.speaking.keys()][0] ?? null
    if (first === this.currentSpeaker) return
    this.currentSpeaker = first
    for (const cb of [...this.speakerCbs]) cb(first, this.clock.now())
  }

  private tone(slot: { hz: number; phase: number }, samples: number): Int16Array {
    const out = new Int16Array(samples)
    for (let i = 0; i < samples; i++) {
      out[i] = Math.round(8000 * Math.sin(2 * Math.PI * slot.hz * (slot.phase + i) / SAMPLE_RATE))
    }
    slot.phase += samples
    return out
  }

  private tick(): void {
    if (!this.live || this.speaking.size === 0) return
    const samples = Math.round((this.opts.frameMs / 1000) * SAMPLE_RATE)
    const atMs = this.clock.now() - this.opts.frameMs
    if (this.opts.perSpeakerStreams) {
      for (const [id, slot] of this.speaking) {
        this.queue.push({ atMs, speakerId: id, pcm16: this.tone(slot, samples), sampleRate: SAMPLE_RATE })
      }
      return
    }
    const mix = new Int16Array(samples)
    for (const slot of this.speaking.values()) {
      const t = this.tone(slot, samples)
      for (let i = 0; i < samples; i++) mix[i] = Math.max(-32768, Math.min(32767, mix[i] + t[i]))
    }
    this.queue.push({ atMs, speakerId: null, pcm16: mix, sampleRate: SAMPLE_RATE })
  }

  private finish(end: SessionEnd): void {
    if (!this.live) return
    this.live = false
    this.cancelFrames?.()
    this.queue.end()
    this.resolveEnded(end)
  }

  private session(): MeetingSession {
    return {
      roster: () => this.roster.map((p) => ({ ...p })),
      onRoster: (cb) => {
        this.rosterCbs.add(cb)
        return () => this.rosterCbs.delete(cb)
      },
      onChat: (cb) => {
        this.chatCbs.add(cb)
        return () => this.chatCbs.delete(cb)
      },
      onActiveSpeaker: (cb) => {
        this.speakerCbs.add(cb)
        return () => this.speakerCbs.delete(cb)
      },
      audio: () => this.queue,
      sendChat: async (text) => {
        if (!this.live) throw new Error('not in meeting')
        await new Promise<void>((r) => this.clock.setTimeout(r, this.opts.chatLatencyMs))
        this.sentChat.push({ atMs: this.clock.now(), text })
        this.relayChat?.(this.opts.botId, text)
      },
      mediaState: () => ({ cameraOn: this.opts.cameraStaysOn, micOn: this.opts.micStaysOn }),
      ended: () => this.endedPromise,
      leave: async (reason) => {
        if (this.leaveReason === null) {
          this.leaveReason = reason
          this.leftAtMs = this.clock.now()
        }
        const i = this.roster.findIndex((p) => p.id === this.opts.botId)
        if (i >= 0) this.roster.splice(i, 1)
        this.onDeparted?.()
        this.finish({ kind: 'ended' })
      }
    }
  }
}
