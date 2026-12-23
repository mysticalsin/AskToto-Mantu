import type { InputPurpose, InputSessionResult, InputSessionStopReason } from '@shared/input-session'
import type { InputSessionContext, InputSessionLease, InputSessionRevoked, MeetingMicCaptureRevoked } from '@shared/ipc'
import { rememberMicLabel } from './mic-label'

type Cleanup = (reason?: InputSessionStopReason) => void
type SessionRecord = {
  readonly lease: InputSessionLease
  readonly context: InputSessionContext
  readonly cleanups: Set<Cleanup>
  revoked: boolean
  reason?: InputSessionStopReason
}

const sessions = new Map<string, SessionRecord>()
const leaseEndListeners = new Set<(reason?: InputSessionStopReason) => void>()
type MeetingRecord = { readonly startedAt: number; readonly cleanups: Set<Cleanup>; revoked: boolean }
const meetingCaptures = new Map<string, MeetingRecord>()
let unsubscribe: (() => void) | null = null
let meetingUnsubscribe: (() => void) | null = null

function noteLeaseEnded(reason?: InputSessionStopReason): void {
  for (const listener of [...leaseEndListeners]) {
    try {
      listener(reason)
    } catch {
      /* one listener failing must not hide the end from the others */
    }
  }
}

function receiveRevocation(event: InputSessionRevoked): void {
  const record = sessions.get(event.sessionId)
  if (!record || record.lease.revision !== event.revision) {
    // A standalone hold's slot is not one of this renderer's sessions. Its release is the signal the meter
    // waits on after a busy refusal. Any other unknown revocation (a lock, a hide, a sign-out) stays final.
    if (!record && event.reason === 'arbitration-preempted') noteLeaseEnded(event.reason)
    return
  }
  record.revoked = true
  record.reason = event.reason
  for (const cleanup of [...record.cleanups]) {
    try {
      cleanup(event.reason)
    } catch {
      /* continue releasing the rest of this exact session */
    }
  }
  sessions.delete(event.sessionId)
  noteLeaseEnded(event.reason)
}

function ensureRevocationListener(): void {
  if (!unsubscribe) unsubscribe = window.toto.onInputSessionRevoked(receiveRevocation)
}

function receiveMeetingRevocation(event: MeetingMicCaptureRevoked): void {
  if (!event.captureId) return
  const record = meetingCaptures.get(event.captureId)
  if (!record || record.startedAt !== event.startedAt) return
  record.revoked = true
  for (const cleanup of [...record.cleanups]) {
    try {
      cleanup()
    } catch {
      /* release remaining resources for this exact meeting capture */
    }
  }
  meetingCaptures.delete(event.captureId)
}

export interface InputMicAdmission {
  readonly sessionId: string
  readonly revoked: boolean
  onRevoke(cleanup: Cleanup): () => void
  release(): Promise<void>
}

export interface AdmittedMicrophone {
  readonly stream: MediaStream
  readonly admission: InputMicAdmission
  /** Stop only this stream's physical tracks; the Main lease remains active. */
  stopMedia(): void
}

export interface InteractiveMicOptions {
  /** Main-issued authority for one conversation window; never used by command or dictation. */
  conversationCaptureToken?: string
  /**
   * Who decides what a device change means. By default a device change releases the lease and stops the stream.
   * A caller that must not lose audio it already accepted (the command capture, G18) passes this instead: the
   * lease and the stream stay until the caller releases them, and the caller is told.
   */
  onDeviceChange?: () => void
}

type ConversationAdmissionBridge = {
  conversation: { startCapture(token: string, context: InputSessionContext): Promise<InputSessionResult> }
}

/** Obtain main-process authority before opening the renderer microphone. */
export async function acquireInteractiveMic(
  constraints: MediaStreamConstraints,
  purpose: InputPurpose,
  source: 'deliberate-talk' | 'push-to-talk' | 'application-probe' = 'deliberate-talk',
  signal?: AbortSignal,
  options: InteractiveMicOptions = {}
): Promise<AdmittedMicrophone> {
  if (signal?.aborted) throw new DOMException('Microphone admission was cancelled.', 'AbortError')
  ensureRevocationListener()
  const context = await window.toto.getInputSessionContext()
  if (signal?.aborted) throw new DOMException('Microphone admission was cancelled.', 'AbortError')
  if (!context) throw new Error(ADMISSION_UNAVAILABLE)
  const activation = source === 'application-probe' ? 'ambient' : 'explicit'
  const result = options.conversationCaptureToken
    ? purpose === 'conversation' && source === 'push-to-talk'
      ? await (window.toto as typeof window.toto & ConversationAdmissionBridge).conversation.startCapture(
          options.conversationCaptureToken,
          context
        )
      : { ok: false as const, reason: 'invalid_request' as const }
    : await window.toto.startInputSession({ source, purpose, activation }, context)
  if (!result.ok) throw new Error(`${ADMISSION_DENIED_PREFIX}${result.reason}`)
  if (
    options.conversationCaptureToken &&
    (result.lease.source !== 'push-to-talk' ||
      result.lease.purpose !== 'conversation' ||
      result.lease.activation !== 'explicit' ||
      result.lease.actionAuthority)
  ) {
    await window.toto.stopInputSession({ sessionId: result.lease.sessionId }, context).catch(() => undefined)
    throw new Error(`${ADMISSION_DENIED_PREFIX}unauthorized`)
  }
  if (signal?.aborted) {
    await window.toto.stopInputSession({ sessionId: result.lease.sessionId }, context).catch(() => undefined)
    throw new DOMException('Microphone admission was cancelled.', 'AbortError')
  }
  const record: SessionRecord = { lease: result.lease, context, cleanups: new Set(), revoked: false }
  sessions.set(result.lease.sessionId, record)
  let released = false
  const onAbort = (): void => {
    void admission.release()
  }
  const onDeviceChange = (): void => {
    if (options.onDeviceChange) options.onDeviceChange()
    else void admission.release()
  }
  const detachListeners = (): void => {
    signal?.removeEventListener('abort', onAbort)
    navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange)
  }
  const admission: InputMicAdmission = {
    sessionId: result.lease.sessionId,
    get revoked() {
      return record.revoked
    },
    onRevoke(cleanup) {
      if (record.revoked) {
        cleanup(record.reason)
        return () => {}
      }
      record.cleanups.add(cleanup)
      return () => record.cleanups.delete(cleanup)
    },
    async release() {
      if (released) return
      released = true
      for (const cleanup of [...record.cleanups]) {
        try {
          cleanup()
        } catch {
          /* best-effort teardown of associated renderer resources */
        }
      }
      record.cleanups.clear()
      sessions.delete(record.lease.sessionId)
      if (!record.revoked) {
        await window.toto.stopInputSession({ sessionId: record.lease.sessionId }, record.context).catch(() => undefined)
        noteLeaseEnded()
      }
    }
  }
  record.cleanups.add(detachListeners)
  try {
    signal?.addEventListener('abort', onAbort, { once: true })
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange)
    if (signal?.aborted) {
      await admission.release()
      throw new DOMException('Microphone admission was cancelled.', 'AbortError')
    }
    const stream = await navigator.mediaDevices.getUserMedia(constraints)
    let mediaStopped = false
    const stopMedia = (): void => {
      if (mediaStopped) return
      mediaStopped = true
      try {
        for (const track of stream.getTracks()) {
          try {
            track.stop()
          } catch {
            /* continue stopping the rest of this owned stream */
          }
        }
      } catch {
        /* best-effort cleanup if stream track discovery itself fails */
      }
    }
    record.cleanups.add(stopMedia)
    if (released || record.revoked) {
      stopMedia()
      await admission.release()
      throw new Error(LEASE_ENDED_DURING_STARTUP, { cause: record.reason })
    }
    const confirmed = await window.toto.confirmInputSession(record.lease.sessionId, context).catch(() => false)
    if (released || record.revoked || !confirmed) {
      await admission.release()
      throw new Error(CAPTURE_UNCONFIRMED, { cause: record.reason })
    }
    void rememberMicLabel()
    return { stream, admission, stopMedia }
  } catch (error) {
    await admission.release()
    throw error
  }
}

const LEASE_ENDED_DURING_STARTUP = 'Microphone admission ended during capture startup.'
const ADMISSION_DENIED_PREFIX = 'Microphone admission denied: '
const ADMISSION_UNAVAILABLE = 'Microphone admission is unavailable for this window.'
const CAPTURE_UNCONFIRMED = 'Microphone capture could not be confirmed by main.'

/**
 * A refusal that ends on its own: this lease ended while its stream was still starting, for a reason a
 * probe may follow (isTransientLeaseEnd). A busy refusal and a preempted confirmation wait for the other
 * lease instead (isHeldByAnotherLease); an unconfirmed capture with any other cause is final. The admission
 * is the only writer of `cause` on this error.
 */
export function isTransientAdmissionFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === LEASE_ENDED_DURING_STARTUP &&
    isTransientLeaseEnd(error.cause as InputSessionStopReason | undefined)
  )
}

/**
 * Whether a probe may ask for the microphone again after its lease ended this way. No reason means this
 * renderer ended the lease itself (a device change, a release); a preemption is a voice turn that ends on
 * its own. Every reason main sends for a hard stop (a locked screen, a suspend, a hidden window, a sign-out,
 * a cancel, a shutdown) is final: the user did not ask for the microphone back.
 */
export function isTransientLeaseEnd(reason: InputSessionStopReason | undefined): boolean {
  return reason === undefined || reason === 'arbitration-preempted'
}

/**
 * Main, or this admission on its behalf, refused or ended the lease: the microphone itself was never the
 * problem. A cancellation and every getUserMedia failure are not refusals.
 */
export function isAdmissionRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith(ADMISSION_DENIED_PREFIX) ||
      error.message === ADMISSION_UNAVAILABLE ||
      error.message === LEASE_ENDED_DURING_STARTUP ||
      error.message === CAPTURE_UNCONFIRMED)
  )
}

/**
 * Another lease of this renderer holds the microphone right now and will announce its end: main answered
 * busy, or a voice turn preempted this lease while its capture was being confirmed. A probe refused this way
 * may wait for that end. Every other refusal is final for a probe, including an unconfirmed capture with no
 * cause (main also refuses confirmation for a hidden window, with no revocation) and any end main hard-stopped.
 */
export function isHeldByAnotherLease(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === `${ADMISSION_DENIED_PREFIX}busy` ||
      (error.message === CAPTURE_UNCONFIRMED && error.cause === 'arbitration-preempted'))
  )
}

/**
 * Called once per interactive lease when it leaves this renderer, with main's reason, or none when this
 * renderer ended it. A probe that was refused while another lease held the microphone waits on this.
 */
export function onInteractiveLeaseEnded(listener: (reason?: InputSessionStopReason) => void): () => void {
  leaseEndListeners.add(listener)
  return () => {
    leaseEndListeners.delete(listener)
  }
}

/** Meeting capture is admitted by the exact accepted live-meeting reservation in main. */
export async function acquireMeetingMic(
  constraints: MediaStreamConstraints,
  startedAt: number,
  signal?: AbortSignal
): Promise<{
  stream: MediaStream
  captureId: string
  revoked: boolean
  onRevoke(cleanup: Cleanup): () => void
  release(): Promise<void>
}> {
  if (signal?.aborted) throw new DOMException('Meeting microphone admission was cancelled.', 'AbortError')
  if (!meetingUnsubscribe) meetingUnsubscribe = window.toto.onMeetingMicCaptureRevoked(receiveMeetingRevocation)
  const grant = await window.toto.meetingMicAdmission(startedAt)
  if (!grant) throw new Error('Meeting microphone admission is unavailable.')
  if (signal?.aborted) {
    await window.toto.releaseMeetingMicCapture(grant.captureId).catch(() => false)
    throw new DOMException('Meeting microphone admission was cancelled.', 'AbortError')
  }
  const record: MeetingRecord = { startedAt, cleanups: new Set(), revoked: false }
  meetingCaptures.set(grant.captureId, record)
  let stream: MediaStream | null = null
  let released = false
  const onAbort = (): void => {
    void admission.release()
  }
  const detachListeners = (): void => signal?.removeEventListener('abort', onAbort)
  const admission = {
    captureId: grant.captureId,
    get revoked() {
      return record.revoked
    },
    onRevoke(cleanup: Cleanup) {
      if (record.revoked) {
        cleanup()
        return () => {}
      }
      record.cleanups.add(cleanup)
      return () => record.cleanups.delete(cleanup)
    },
    async release() {
      if (released) return
      released = true
      for (const cleanup of [...record.cleanups]) {
        try {
          cleanup()
        } catch {
          /* best-effort renderer teardown */
        }
      }
      record.cleanups.clear()
      meetingCaptures.delete(grant.captureId)
      if (!record.revoked) await window.toto.releaseMeetingMicCapture(grant.captureId).catch(() => false)
    }
  }
  record.cleanups.add(detachListeners)
  const onDeviceChange = (): void => {
    void admission.release()
  }
  const detachDeviceChange = (): void => navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange)
  record.cleanups.add(detachDeviceChange)
  try {
    signal?.addEventListener('abort', onAbort, { once: true })
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange)
    if (signal?.aborted) {
      await admission.release()
      throw new DOMException('Meeting microphone admission was cancelled.', 'AbortError')
    }
    stream = await navigator.mediaDevices.getUserMedia(constraints)
    if (released || record.revoked) {
      stream.getTracks().forEach((track) => track.stop())
      await admission.release()
      throw new Error('Meeting microphone admission ended during capture startup.')
    }
    const ownedStream = stream
    record.cleanups.add(() => ownedStream.getTracks().forEach((track) => track.stop()))
    const confirmed = await window.toto.confirmMeetingMicCapture(grant.captureId, startedAt).catch(() => false)
    if (released || record.revoked || !confirmed) {
      await admission.release()
      throw new Error('Meeting microphone capture could not be confirmed by main.')
    }
    // Device changes revoke a grant while capture is starting; an established meeting stream
    // keeps its existing device until the meeting owner explicitly releases it.
    detachDeviceChange()
    record.cleanups.delete(detachDeviceChange)
    void rememberMicLabel()
    return {
      stream,
      captureId: grant.captureId,
      get revoked() {
        return record.revoked
      },
      onRevoke: admission.onRevoke,
      release: admission.release
    }
  } catch (error) {
    await admission.release()
    throw error
  }
}
