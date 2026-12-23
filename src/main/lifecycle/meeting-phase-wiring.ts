import type { InputSessionStopReason } from '@shared/input-session'
import { meetingPace } from '../speech-behind'
import type { MeetingPhaseSnapshot, MeetingPhaseTransitionRequest } from '@shared/meeting-phase'
import { isMeetingActivePhase } from '@shared/meeting-phase'
import type { InputSessionAuthority } from '../input-session-authority'

export interface MeetingPhaseTransitionDeps {
  isClosing(): boolean
  powerHooksReady(): boolean
  hasMeetingReservation(): boolean
  meetingStartedAt(): number | null
  reserveMeeting(startedAt: number | null): boolean
  releaseMeeting(startedAt: number | null, options?: { reason?: InputSessionStopReason; hardStop?: boolean }): boolean
  hardStopMeetingCapture(reason: InputSessionStopReason): void
  bumpContextRevision(): void
  setCaptureOwnerWebContentsId(id: number | null): void
  currentWebContentsId(): number | null
  revokeMeetingStartGrants(): void
  revokeMeetingMicGrants(startedAt: number | null, reason: InputSessionStopReason): void
  closeLiveSpeakerReceipt(startedAt: number): void
  cleanupExpiredLiveSpeakerReceipts(): void
  admitLiveSpeaker(startedAt: number): void
  highWater(): number
  setHighWater(startedAt: number): void
}

export interface MeetingPhaseSideEffects {
  reconcileSpeech(startedAt: number): void
  stopSpeech(): void
  noteRecordingOff(): void
  revokeScreen(): void
  bumpSpeechPack(): void
  refreshSpeechPack(): void
  setTrayRecording(on: boolean): void
  setRecordingPowerSaveBlock(on: boolean): void
  rebuildTrayMenu(): void
  pushPhase(snapshot: MeetingPhaseSnapshot): void
}

type PhaseAuthority = Pick<
  InputSessionAuthority,
  | 'meetingPhase'
  | 'markMeetingCapturing'
  | 'pauseMeeting'
  | 'resumeMeeting'
  | 'beginMeetingStop'
  | 'resetDrainedMeeting'
>

function runEffect(effect: () => void): void {
  try {
    effect()
  } catch {
    // One publisher must not skip the tray, the power block, or the renderer snapshot.
  }
}

/** Release first. A refused release leaves grants and the reservation in place (A2-5). */
function releaseAcceptedMeeting(deps: MeetingPhaseTransitionDeps, startedAt: number | null): boolean {
  if (!deps.releaseMeeting(startedAt)) return false
  deps.revokeMeetingStartGrants()
  deps.revokeMeetingMicGrants(startedAt, 'user-stop')
  if (startedAt !== null) deps.closeLiveSpeakerReceipt(startedAt)
  deps.bumpContextRevision()
  deps.setCaptureOwnerWebContentsId(null)
  return true
}

export function acceptLiveSpeakerTransition(
  deps: MeetingPhaseTransitionDeps,
  change: { on: boolean; startedAt?: number },
  authorizeStart: () => boolean = () => true
): boolean {
  deps.cleanupExpiredLiveSpeakerReceipts()
  // Quit has closed admission to new capture sessions, but an exact current meeting may still stop/flush.
  if (change.on && (deps.isClosing() || !deps.powerHooksReady())) return false
  const startedAt = change.startedAt

  if (startedAt === undefined) {
    if (deps.meetingStartedAt() !== null) return false
    const legacyOn = deps.hasMeetingReservation() && deps.meetingStartedAt() === null
    if (change.on === legacyOn) return false
    if (change.on) {
      if (!authorizeStart()) return false
      if (deps.hasMeetingReservation()) deps.hardStopMeetingCapture('owner-replaced')
      if (!deps.reserveMeeting(null)) return false
      deps.bumpContextRevision()
      deps.setCaptureOwnerWebContentsId(deps.currentWebContentsId())
      return true
    }
    return releaseAcceptedMeeting(deps, null)
  }

  if (change.on) {
    if (startedAt <= deps.highWater()) return false
    if (!authorizeStart()) return false
    const previous = deps.meetingStartedAt()
    if (deps.hasMeetingReservation()) deps.hardStopMeetingCapture('owner-replaced')
    if (!deps.reserveMeeting(startedAt)) return false
    deps.bumpContextRevision()
    deps.setCaptureOwnerWebContentsId(deps.currentWebContentsId())
    if (previous !== null) deps.closeLiveSpeakerReceipt(previous)
    deps.setHighWater(startedAt)
    deps.admitLiveSpeaker(startedAt)
    return true
  }

  if (!deps.hasMeetingReservation() || deps.meetingStartedAt() !== startedAt) return false
  return releaseAcceptedMeeting(deps, startedAt)
}

export function syncMeetingPhaseSideEffects(
  next: MeetingPhaseSnapshot,
  prev: MeetingPhaseSnapshot,
  effects: MeetingPhaseSideEffects
): void {
  const wasActive = isMeetingActivePhase(prev.phase)
  const isActive = isMeetingActivePhase(next.phase)
  const entered = (!wasActive && isActive) || (wasActive && isActive && prev.startedAt !== next.startedAt)
  if (entered) {
    if (next.startedAt !== null) runEffect(() => effects.reconcileSpeech(next.startedAt as number))
    runEffect(() => effects.bumpSpeechPack())
    runEffect(() => effects.refreshSpeechPack())
    runEffect(() => effects.setTrayRecording(true))
    runEffect(() => effects.setRecordingPowerSaveBlock(true))
    runEffect(() => effects.rebuildTrayMenu())
    runEffect(() => effects.pushPhase(next))
    return
  }
  if (wasActive && !isActive) {
    runEffect(() => effects.stopSpeech())
    runEffect(() => effects.noteRecordingOff())
    runEffect(() => effects.revokeScreen())
    runEffect(() => effects.bumpSpeechPack())
    runEffect(() => effects.refreshSpeechPack())
    runEffect(() => effects.setTrayRecording(false))
    runEffect(() => effects.setRecordingPowerSaveBlock(false))
    runEffect(() => effects.rebuildTrayMenu())
    runEffect(() => effects.pushPhase(next))
    return
  }
  if (prev.phase !== next.phase || prev.startedAt !== next.startedAt) runEffect(() => effects.pushPhase(next))
}

interface MeetingSpeechWindow {
  isDestroyed(): boolean
  webContents: {
    mainFrame: object
    send(channel: string, payload: MeetingPhaseSnapshot): void
  }
}

interface MeetingSpeechDesktop {
  runtime: {
    invalidateCurrent(): void
    closeInput(): void
  }
}

interface MeetingListenContext {
  webContents: object
  frame: object
  navigationEpoch: number
  listenStartedAt: number
}

export interface MeetingPhaseRuntime {
  grants: {
    setOnAudioGranted(listener: (startedAt: number) => void): void
    getAcceptedListenContext(): MeetingListenContext | null
    reconcileListenContext(context: MeetingListenContext): boolean
    normalStop(context: MeetingListenContext): boolean
  }
  markCapturing(startedAt: number): void
  bindObserver(observer: (next: MeetingPhaseSnapshot, prev: MeetingPhaseSnapshot) => void): void
  getWindow(): MeetingSpeechWindow | null
  getSpeechDesktop(): MeetingSpeechDesktop | null
  navigationEpoch(): number
  noteRecordingOff(): void
  revokeScreen(): void
  bumpSpeechPack(): void
  refreshSpeechPack(): void
  setTrayRecording(on: boolean): void
  setRecordingPowerSaveBlock(on: boolean): void
  rebuildTrayMenu(): void
  phaseChannel: string
}

export function reconcileMeetingSpeech(runtime: MeetingPhaseRuntime, startedAt: number): void {
  const win = runtime.getWindow()
  if (!win || win.isDestroyed()) return
  const prior = runtime.grants.getAcceptedListenContext()
  if (
    prior &&
    (prior.webContents !== win.webContents ||
      prior.frame !== win.webContents.mainFrame ||
      prior.navigationEpoch !== runtime.navigationEpoch() ||
      prior.listenStartedAt !== startedAt)
  )
    runtime.getSpeechDesktop()?.runtime.invalidateCurrent()
  runtime.grants.reconcileListenContext({
    webContents: win.webContents,
    frame: win.webContents.mainFrame,
    navigationEpoch: runtime.navigationEpoch(),
    listenStartedAt: startedAt
  })
}

export function stopMeetingSpeech(runtime: MeetingPhaseRuntime): void {
  const context = runtime.grants.getAcceptedListenContext()
  if (context) runtime.grants.normalStop(context)
  runtime.getSpeechDesktop()?.runtime.closeInput()
}

function pushMeetingPhase(runtime: MeetingPhaseRuntime, snapshot: MeetingPhaseSnapshot): void {
  const win = runtime.getWindow()
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(runtime.phaseChannel, snapshot)
  } catch {
    /* the renderer may already be gone */
  }
}

/** One observer owns tray, power, speech, and the renderer snapshot. Audio grant advances admitting. */
export function bindMeetingPhaseRuntime(runtime: MeetingPhaseRuntime): void {
  runtime.grants.setOnAudioGranted((startedAt) => runtime.markCapturing(startedAt))
  runtime.bindObserver((next, prev) => {
    syncMeetingPhaseSideEffects(next, prev, {
      reconcileSpeech: (startedAt) => reconcileMeetingSpeech(runtime, startedAt),
      stopSpeech: () => stopMeetingSpeech(runtime),
      noteRecordingOff: runtime.noteRecordingOff,
      revokeScreen: runtime.revokeScreen,
      bumpSpeechPack: runtime.bumpSpeechPack,
      refreshSpeechPack: runtime.refreshSpeechPack,
      setTrayRecording: runtime.setTrayRecording,
      setRecordingPowerSaveBlock: runtime.setRecordingPowerSaveBlock,
      rebuildTrayMenu: runtime.rebuildTrayMenu,
      pushPhase: (snapshot) => pushMeetingPhase(runtime, snapshot)
    })
  })
}

let phaseSource: PhaseAuthority | null = null

/** For main-side watchers that only hold the listening boolean, which is also true while paused. */
export function isMeetingPausedNow(): boolean {
  return phaseSource?.meetingPhase === 'paused'
}

export function applyMeetingPhaseAction(authority: PhaseAuthority, request: MeetingPhaseTransitionRequest): boolean {
  phaseSource = authority
  const { startedAt } = request
  switch (request.action) {
    case 'capturing':
      if (startedAt !== null) meetingPace.meetingStarted(startedAt)
      return authority.markMeetingCapturing(startedAt)
    case 'pause':
      return authority.pauseMeeting(startedAt)
    case 'resume':
      return authority.resumeMeeting(startedAt)
    case 'stopping':
      return authority.beginMeetingStop(startedAt)
    case 'reset':
      if (authority.meetingPhase !== 'drained') return false
      authority.resetDrainedMeeting()
      return true
    default:
      return false
  }
}
