/**
 * Live WebSocket STT session (Métis 1.9.1 enterprise-live).
 *
 * Opens the Soniox WS using the adapter start builder + the key from the main-side keystore/env. The direct
 * Cloudflare Nova-3 transport is retired (N1); Nova-3 is reachable only through the licensed broker route. Streams PCM16 frames; normalizes finals and maps
 * them to Listen lines (mic profile / remote diarization clusters).
 *
 * CLOUD_ONLY callers must not fall back to local Whisper/Parakeet when this fails — surface the
 * honest error from start().
 */
import WebSocket from 'ws'
import { buildSonioxStartConfig, normalizeSonioxMessage, type CloudSttScope } from './adapter'
import {
  CLOUD_STT_CREDENTIALS_MISSING,
  legacyDirectSttIdentity,
  resolveCloudSttCredentials,
  type CloudSttResolvedCreds
} from './credentials'
import { float32ToPcm16le } from './pcm'
import { createFirstPartialProbe } from '../infra/observability/responsiveness-recorder'
import {
  mapCloudFinalsToLines,
  type CloudSttLineSpeaker,
  type CloudSttMappedLine
} from '../../shared/cloud-stt-line-map'
import type { CloudSttProviderId } from '../../shared/cloud-stt-provider'
import type { SttResolvedIdentity } from '../../shared/contracts/stt-provider'
import { auditLog, mainLog } from '../logger'
import { hostAllowed, requestHostname } from '../net/egress-policy'

export type CloudSttLiveStartOpts = {
  provider: CloudSttProviderId
  asrLanguage?: string | null
  pinnedLang?: string | null
  /** Mic profile for "you" labels. */
  profile?: { name?: string | null; role?: string | null; title?: string | null } | null
  meetingId?: string
  captureId?: string
  sonioxApiKey?: string | null
  /** Managed host policy; null/undefined preserves the un-managed no-policy behavior. */
  egressAllowlist?: readonly string[] | null
  /** Injected WebSocket ctor for tests (`ws`-compatible). */
  WebSocketImpl?: typeof WebSocket
}

export type CloudSttTrackErrorInfo = { channel: CloudSttLineSpeaker; recovering: boolean }

export type CloudSttLiveHandlers = {
  onFinal: (line: CloudSttMappedLine) => void
  onInterim?: (channel: CloudSttLineSpeaker, text: string) => void
  /**
   * `info.recovering` is true while main is still reconnecting `info.channel` (the text is a progress
   * note, not a final failure) and false once the reconnect budget is spent. Session-wide errors such as
   * the outbound queue overflow carry no `info`.
   */
  onError?: (message: string, info?: CloudSttTrackErrorInfo) => void
  /** A dropped track was reopened; PCM for `channel` flows again. */
  onTrackRecovered?: (channel: CloudSttLineSpeaker) => void
  onStatus?: (status: 'connecting' | 'open' | 'closed') => void
}

type TrackSession = {
  channel: CloudSttLineSpeaker
  ws: WebSocket
  open: boolean
  diarize: boolean
  closeAcknowledged: boolean
  /** The provider confirmed it processed the graceful end-of-stream request. */
  terminalReceived: boolean
  transportFailureReported: boolean
}

export type CloudSttLiveStopResult = { timedOut: boolean }

// Hard per-track queue ceiling: one accepted 30-second PCM16 frame is 960,000 bytes. This bounds queued
// memory; it is not a latency target.
const MAX_OUTBOUND_BUFFERED_PCM_BYTES = 1024 * 1024
// Backoff before each reconnect attempt of a dropped track (Q03/D2-4): 1 s, 3 s, then 9 s.
const TRACK_RECONNECT_DELAYS_MS: readonly number[] = [1_000, 3_000, 9_000]
const OUTBOUND_QUEUE_OVERFLOW_ERROR =
  'Cloud STT transcription stopped because the network send queue exceeded its limit.'

class CloudSttEgressError extends Error {
  constructor() {
    super('Cloud STT connection is blocked by the managed network policy.')
    this.name = 'CloudSttEgressError'
  }
}

/**
 * Dual-track live STT: mic ("you", no diarization) + system ("them", diarize).
 */
export class CloudSttLiveSession {
  private tracks = new Map<CloudSttLineSpeaker, TrackSession>()
  private closed = false
  private closing = false
  private creds: Extract<CloudSttResolvedCreds, { ok: true }> | null = null
  private identity: SttResolvedIdentity | null = null
  private opts: CloudSttLiveStartOpts
  private handlers: CloudSttLiveHandlers
  private Ws: typeof WebSocket
  private msgSeq = 0
  private blockedHosts = new Set<string>()
  private gracefulClose: Promise<CloudSttLiveStopResult> | null = null
  private resolveGracefulClose: ((result: CloudSttLiveStopResult) => void) | null = null
  private gracefulCloseTimer: ReturnType<typeof setTimeout> | null = null
  private closedStatusSent = false
  private outboundQueueOverflow = false
  /** G12: first PCM chunk sent to first text handed on. Counts and a latency only. */
  private firstPartial = createFirstPartialProbe()
  private reconnectWaits = new Map<
    CloudSttLineSpeaker,
    { timer: ReturnType<typeof setTimeout>; resolve: (fired: boolean) => void }
  >()
  /** Hint list last sent on the open tracks. Empty until start() succeeds. */
  private appliedHints = ''
  /** Latest hint list a retarget should apply. Null when none is waiting. */
  private desiredHints: string[] | null = null
  private retargetQueue: Promise<void> = Promise.resolve()

  constructor(opts: CloudSttLiveStartOpts, handlers: CloudSttLiveHandlers) {
    this.opts = opts
    this.handlers = handlers
    this.Ws = opts.WebSocketImpl ?? WebSocket
  }

  /**
   * Resolve credentials and open both track sockets. Returns honest error without throwing when
   * credentials are missing (CLOUD_ONLY must surface this, never boot local ASR).
   */
  /** Who this session runs as; set once credentials resolve, null before and after a refused start. */
  get resolvedIdentity(): SttResolvedIdentity | null {
    return this.identity
  }

  async start(): Promise<{ ok: true } | { ok: false; error: string; code: string }> {
    const resolved = resolveCloudSttCredentials({
      provider: this.opts.provider,
      sonioxApiKey: this.opts.sonioxApiKey
    })
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, code: resolved.code }
    }
    this.creds = resolved
    this.identity = legacyDirectSttIdentity(resolved)
    this.handlers.onStatus?.('connecting')
    try {
      await Promise.all([this.openTrack('you', false), this.openTrack('them', true)])
      this.handlers.onStatus?.('open')
      this.appliedHints = this.languageHintKey(this.currentLanguageHints())
      return { ok: true }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.identity = null
      this.close()
      return {
        ok: false,
        error: msg || CLOUD_STT_CREDENTIALS_MISSING,
        code: e instanceof CloudSttEgressError ? 'EGRESS' : 'CONNECT'
      }
    }
  }

  updateLanguage(asrLanguage: string | null | undefined, pinnedLang: string | null | undefined): void {
    this.opts.asrLanguage = asrLanguage
    this.opts.pinnedLang = pinnedLang
    if (this.closed || this.closing || !this.creds || this.tracks.size === 0) return
    const hints = this.currentLanguageHints()
    if (this.languageHintKey(hints) === this.appliedHints && this.desiredHints === null) return
    this.desiredHints = hints
    this.retargetQueue = this.retargetQueue
      .then(() => this.retargetOpenTracks())
      .catch(() => {
        /* retargetOpenTracks reports its own failure */
      })
  }

  private currentLanguageHints(): string[] {
    return buildSonioxStartConfig({
      asrLanguage: this.opts.asrLanguage,
      pinnedLang: this.opts.pinnedLang,
      enableSpeakerDiarization: false
    }).language_hints
  }

  private languageHintKey(hints: readonly string[]): string {
    return hints.join('\0')
  }

  /**
   * Reopen healthy tracks so a detected switch reaches the provider without stopping Listen.
   * The old socket is marked as replaced first, so its close is not treated as a drop.
   */
  private async retargetOpenTracks(): Promise<void> {
    const hints = this.desiredHints
    this.desiredHints = null
    if (!hints || this.closed || this.closing || !this.creds) return
    const key = this.languageHintKey(hints)
    if (key === this.appliedHints) return
    const plan: Array<[CloudSttLineSpeaker, boolean]> = [
      ['you', false],
      ['them', true]
    ]
    for (const [channel, diarize] of plan) {
      if (this.closed || this.closing) return
      const old = this.tracks.get(channel)
      if (!old) continue
      old.transportFailureReported = true
      this.tracks.delete(channel)
      try {
        old.ws.close()
      } catch {
        /* the replacement socket is the one that matters */
      }
      try {
        await this.openTrack(channel, diarize)
      } catch {
        if (!this.closed && !this.closing) {
          this.handlers.onError?.(`Cloud STT could not switch language (${channel}).`, {
            channel,
            recovering: false
          })
        }
        return
      }
    }
    if (!this.desiredHints && !this.closed) this.appliedHints = key
  }

  pushFloat32(channel: CloudSttLineSpeaker, samples: Float32Array): void {
    if (this.closed || this.closing) return
    const track = this.tracks.get(channel)
    if (!track?.open || track.ws.readyState !== this.Ws.OPEN) return
    if (!samples.length || samples.length > 16_000 * 30) return
    const bufferedAmount = track.ws.bufferedAmount
    const prospectivePcmBytes = samples.byteLength / 2
    if (
      !Number.isFinite(bufferedAmount) ||
      bufferedAmount < 0 ||
      bufferedAmount + prospectivePcmBytes > MAX_OUTBOUND_BUFFERED_PCM_BYTES
    ) {
      this.stopForOutboundQueueOverflow()
      return
    }
    const pcm = float32ToPcm16le(samples)
    try {
      track.ws.send(pcm)
      this.firstPartial.audioSent()
    } catch {
      if (this.closed || this.closing) return
      this.reportTrackTransportFailure(track, `Cloud STT audio could not be sent (${channel}).`)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.closing = false
    this.clearReconnectTimers()
    this.clearGracefulCloseTimer()
    const tracks = [...this.tracks.values()]
    this.tracks.clear()
    for (const track of tracks) {
      try {
        if (track.ws.readyState === this.Ws.OPEN) {
          track.ws.close()
        } else if (track.ws.readyState === this.Ws.CONNECTING) {
          track.ws.terminate?.()
          track.ws.close()
        }
      } catch {
        /* ignore */
      }
    }
    this.finishGracefulClose({ timedOut: true })
    this.signalClosed()
  }

  /**
   * Stop accepting PCM, ask the provider to flush its tail, and only then close sockets.
   * Soniox documents an empty final frame plus `finished:true`; Deepgram/Nova documents
   * `CloseStream` followed by its final response and connection close. A bounded timeout
   * prevents a broken provider connection from keeping capture shutdown alive indefinitely.
   */
  closeGracefully(timeoutMs = 5_000): Promise<CloudSttLiveStopResult> {
    if (this.closed) return Promise.resolve({ timedOut: this.outboundQueueOverflow })
    if (this.gracefulClose) return this.gracefulClose

    this.closing = true
    this.clearReconnectTimers()
    this.gracefulClose = new Promise<CloudSttLiveStopResult>((resolve) => {
      this.resolveGracefulClose = resolve
    })

    const tracks = [...this.tracks.values()]
    if (tracks.length === 0) {
      this.completeGracefulClose(false)
      return this.gracefulClose
    }

    // Install the deadline before asking a provider to flush. Some implementations can synchronously
    // deliver the terminal result from send(); completeGracefulClose() must be able to clear this timer
    // instead of leaving a live handle behind after an already-complete stop.
    this.gracefulCloseTimer = setTimeout(
      () => {
        if (!this.closing || this.closed) return
        this.completeGracefulClose(true)
      },
      Math.max(1, Math.min(timeoutMs, 15_000))
    )

    for (const track of tracks) {
      if (track.ws.readyState === this.Ws.OPEN) {
        try {
          track.ws.send('')
        } catch {
          // Sending the protocol end-frame failed, so a bare transport close cannot honestly certify
          // that the final provider transcript was delivered.
          this.acknowledgeTrackClose(track, false)
        }
      } else if (track.ws.readyState !== this.Ws.CLOSING) {
        try {
          track.ws.terminate?.()
          track.ws.close()
        } catch {
          /* ignore */
        }
        this.acknowledgeTrackClose(track, false)
      }
    }
    return this.gracefulClose
  }

  private scope(channel: CloudSttLineSpeaker): CloudSttScope {
    return {
      meetingId: this.opts.meetingId,
      captureId: this.opts.captureId,
      track: channel,
      epoch: String(this.msgSeq)
    }
  }

  private async openTrack(channel: CloudSttLineSpeaker, diarize: boolean): Promise<void> {
    const creds = this.creds
    if (!creds) throw new Error(CLOUD_STT_CREDENTIALS_MISSING)

    this.assertEgressAllowed(creds.wsUrl)
    const ws = new this.Ws(creds.wsUrl)
    await this.attachWs(channel, ws, diarize, 'soniox')
    const start = buildSonioxStartConfig({
      asrLanguage: this.opts.asrLanguage,
      pinnedLang: this.opts.pinnedLang,
      enableSpeakerDiarization: diarize
    })
    ws.send(
      JSON.stringify({
        api_key: creds.apiKey,
        audio_format: 'pcm_s16le',
        sample_rate: 16000,
        num_channels: 1,
        language_hints: start.language_hints,
        enable_speaker_diarization: start.enable_speaker_diarization
      })
    )
  }

  private assertEgressAllowed(url: string): void {
    const host = requestHostname(url)
    if (host !== null && hostAllowed(host, this.opts.egressAllowlist ?? null)) return
    if (host !== null && !this.blockedHosts.has(host)) {
      this.blockedHosts.add(host)
      mainLog.warn(`[cloud-stt] egress blocked by policy: ${host}`)
      auditLog('net.egress.blocked', { host, via: 'cloud-stt-ws' })
    }
    throw new CloudSttEgressError()
  }

  private attachWs(channel: CloudSttLineSpeaker, ws: WebSocket, diarize: boolean, kind: 'soniox'): Promise<void> {
    return new Promise((resolve, reject) => {
      const track: TrackSession = {
        channel,
        ws,
        open: false,
        diarize,
        closeAcknowledged: false,
        terminalReceived: false,
        transportFailureReported: false
      }
      this.tracks.set(channel, track)
      let settled = false
      let opened = false

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`Cloud STT ${kind} WebSocket connect timed out`))
        try {
          ws.terminate?.()
          ws.close()
        } catch {
          /* ignore */
        }
      }, 12_000)

      ws.once('open', () => {
        opened = true
        track.open = true
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve()
        }
      })

      ws.on('message', (data: WebSocket.RawData) => {
        void this.onMessage(channel, kind, data)
      })

      ws.once('error', (err: Error) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error(`Cloud STT ${kind} WebSocket error: ${err?.message || 'unknown'}`))
        } else if (this.closed) {
          return
        } else if (this.closing) {
          this.acknowledgeTrackClose(track, track.terminalReceived)
        } else {
          this.reportTrackTransportFailure(track, `Cloud STT ${kind} WebSocket error (${channel})`)
        }
      })

      ws.once('close', () => {
        track.open = false
        if (this.closing) this.acknowledgeTrackClose(track, track.terminalReceived)
        else if (!this.closed && opened) {
          this.reportTrackTransportFailure(track, `Cloud STT provider connection closed unexpectedly (${channel}).`)
        }
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error(`Cloud STT ${kind} WebSocket closed before open`))
        }
      })
    })
  }

  private reportTrackTransportFailure(track: TrackSession, message: string): void {
    // A failed track must stop accepting PCM before notifying the renderer. The surviving track and
    // already-delivered finals remain usable; this track is reopened below within a bounded budget.
    track.open = false
    if (track.transportFailureReported) return
    track.transportFailureReported = true
    const reconnect = !this.closed && !this.closing && this.creds !== null && this.tracks.get(track.channel) === track
    this.handlers.onError?.(message, { channel: track.channel, recovering: reconnect })
    if (reconnect) void this.reconnectTrack(track)
  }

  /**
   * Reopen one dropped track with the CURRENT options (so a language change applies), 3 attempts at
   * 1 s, 3 s and 9 s. Never resurrects a track once the session is closing or closed; close() resolves
   * every pending wait with false. A managed egress block is a policy decision, so it ends the budget.
   */
  private async reconnectTrack(failed: TrackSession): Promise<void> {
    const channel = failed.channel
    for (const delayMs of TRACK_RECONNECT_DELAYS_MS) {
      if (!(await this.waitForReconnect(channel, delayMs)) || this.closed || this.closing) return
      try {
        failed.ws.terminate?.()
      } catch {
        /* the old socket is already dead */
      }
      try {
        await this.openTrack(channel, failed.diarize)
        if (!this.closed && !this.closing) this.handlers.onTrackRecovered?.(channel)
        return
      } catch (error) {
        if (this.closed || this.closing) return
        if (error instanceof CloudSttEgressError) break
      }
    }
    this.handlers.onError?.(`Cloud STT could not reconnect (${channel}).`, { channel, recovering: false })
  }

  private waitForReconnect(channel: CloudSttLineSpeaker, delayMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.reconnectWaits.delete(channel)
        resolve(true)
      }, delayMs)
      this.reconnectWaits.set(channel, { timer, resolve })
    })
  }

  private clearReconnectTimers(): void {
    const waits = [...this.reconnectWaits.values()]
    this.reconnectWaits.clear()
    for (const wait of waits) {
      clearTimeout(wait.timer)
      wait.resolve(false)
    }
  }

  private onMessage(channel: CloudSttLineSpeaker, kind: 'soniox', data: WebSocket.RawData): void {
    if (this.closed) return
    const text =
      typeof data === 'string'
        ? data
        : Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Array.isArray(data)
            ? Buffer.concat(data).toString('utf8')
            : Buffer.from(data).toString('utf8')

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }

    const seq = ++this.msgSeq
    const scope = this.scope(channel)
    try {
      const norm = normalizeSonioxMessage(parsed as Parameters<typeof normalizeSonioxMessage>[0], {
        scope,
        messageSequence: seq
      })
      if (norm.interimText || norm.finals.length) this.firstPartial.textSeen()
      if (norm.interimText) this.handlers.onInterim?.(channel, norm.interimText)
      for (const line of mapCloudFinalsToLines(norm.finals, channel, {
        profile: this.opts.profile
      })) {
        this.handlers.onFinal(line)
      }
      if (this.closing && norm.finished) {
        const track = this.tracks.get(channel)
        if (track) {
          track.terminalReceived = true
          try {
            track.ws.close()
          } catch {
            /* ignore */
          }
        }
      }
    } catch (e) {
      mainLog.warn('[cloud-stt] normalize skipped', e instanceof Error ? e.message : e)
      // A provider error frame during the end-of-stream handshake is not a clean terminal response.
      // Finish promptly and truthfully rather than letting a later bare close erase the incomplete state.
      if (this.closing) {
        const track = this.tracks.get(channel)
        if (track) this.acknowledgeTrackClose(track, false)
      }
    }
  }

  private acknowledgeTrackClose(track: TrackSession, terminalEvidence: boolean): void {
    if (!this.closing || track.closeAcknowledged) return
    track.closeAcknowledged = true
    if (terminalEvidence) track.terminalReceived = true
    if ([...this.tracks.values()].every((candidate) => candidate.closeAcknowledged)) {
      this.completeGracefulClose(![...this.tracks.values()].every((candidate) => candidate.terminalReceived))
    }
  }

  private completeGracefulClose(timedOut: boolean): void {
    if (this.closed) return
    this.closed = true
    this.closing = false
    this.clearReconnectTimers()
    this.clearGracefulCloseTimer()
    const tracks = [...this.tracks.values()]
    this.tracks.clear()
    for (const track of tracks) {
      try {
        if (track.ws.readyState === this.Ws.OPEN || track.ws.readyState === this.Ws.CLOSING) track.ws.close()
        else if (track.ws.readyState === this.Ws.CONNECTING) track.ws.terminate?.()
      } catch {
        /* ignore */
      }
    }
    this.finishGracefulClose({ timedOut })
    this.signalClosed()
  }

  private stopForOutboundQueueOverflow(): void {
    if (this.closed) return
    this.closed = true
    this.closing = false
    this.outboundQueueOverflow = true
    this.clearReconnectTimers()
    this.clearGracefulCloseTimer()
    const tracks = [...this.tracks.values()]
    this.tracks.clear()
    for (const track of tracks) {
      try {
        track.ws.terminate()
      } catch {
        try {
          track.ws.close()
        } catch {
          /* ignore */
        }
      }
    }
    this.finishGracefulClose({ timedOut: true })
    this.signalClosed()
    this.handlers.onError?.(OUTBOUND_QUEUE_OVERFLOW_ERROR)
  }

  private finishGracefulClose(result: CloudSttLiveStopResult): void {
    const resolve = this.resolveGracefulClose
    this.resolveGracefulClose = null
    resolve?.(result)
  }

  private clearGracefulCloseTimer(): void {
    if (!this.gracefulCloseTimer) return
    clearTimeout(this.gracefulCloseTimer)
    this.gracefulCloseTimer = null
  }

  private signalClosed(): void {
    if (this.closedStatusSent) return
    this.closedStatusSent = true
    this.handlers.onStatus?.('closed')
  }
}

let active: CloudSttLiveSession | null = null
// `start()` opens the mic and remote tracks concurrently. Keep a cancellable reference before that
// await completes: otherwise a Stop during a partial open sees no active session and leaves the already
// authenticated socket alive until the other track's connect timeout.
let pending: CloudSttLiveSession | null = null
let activeGeneration = 0

export function getActiveCloudSttSession(): CloudSttLiveSession | null {
  return active
}

export async function startCloudSttLive(
  opts: CloudSttLiveStartOpts,
  handlers: CloudSttLiveHandlers
): Promise<{ ok: true; identity?: SttResolvedIdentity } | { ok: false; error: string; code: string }> {
  const generation = ++activeGeneration
  if (active) {
    const prior = active
    prior.close()
    if (active === prior) active = null
  }
  if (pending) {
    const prior = pending
    prior.close()
    if (pending === prior) pending = null
  }
  const session = new CloudSttLiveSession(opts, handlers)
  pending = session
  const result = await session.start()
  if (pending === session) pending = null
  if (!result.ok || generation !== activeGeneration) {
    session.close()
    return result.ok ? { ok: false, error: 'Cloud STT session was replaced.', code: 'STALE' } : result
  }
  active = session
  return session.resolvedIdentity ? { ok: true, identity: session.resolvedIdentity } : result
}

export async function stopCloudSttLive(opts?: {
  graceful?: boolean
  timeoutMs?: number
}): Promise<CloudSttLiveStopResult> {
  activeGeneration += 1
  const pendingSession = pending
  if (pendingSession) {
    pendingSession.close()
    if (pending === pendingSession) pending = null
  }
  const session = active
  if (!session) return { timedOut: false }
  if (!opts?.graceful) {
    session.close()
    if (active === session) active = null
    return { timedOut: false }
  }
  const result = await session.closeGracefully(opts.timeoutMs)
  if (active === session) active = null
  return result
}

export function pushCloudSttPcm(channel: CloudSttLineSpeaker, samples: Float32Array): void {
  active?.pushFloat32(channel, samples)
}

export function updateCloudSttLiveLanguage(
  asrLanguage: string | null | undefined,
  pinnedLang: string | null | undefined
): void {
  active?.updateLanguage(asrLanguage, pinnedLang)
}
