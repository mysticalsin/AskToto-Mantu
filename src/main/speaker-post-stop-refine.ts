import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import type { TranscriptLine } from '@shared/ipc'
import { matchCandidateToRoster } from '@shared/multilingual-speaker-patterns'
import { isOverlapSpeakerLabel, isReservedSpeakerName, isUnknownSpeakerLabel } from '@shared/speaker-names'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import type { DiarizationSegment } from './speaker-diarization-offline'
import { retiredSpeakerLabels } from './features/meetings/recap-speaker-renames'
import { whenMeetingOver } from './infra/scheduler/meeting-quiet'
import { resolveClusterDisplayNames } from './speaker-name-resolver'
import { realignSavedLinesWithDiarization, type SpooledRemote } from './live-speaker-spool'
import { SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'
import type { SpeakerId } from './speaker-id'
import { screenNamesAfterStop } from './features/speaker-from-screen/session'

type PassageVoices = Pick<SpeakerId, 'createSession' | 'labelSessionWindow' | 'finalizeSessionByKey' | 'disposeSession'>

export interface SpeakerPostStopDeps {
  speakerIdProcessingEnabled: () => boolean
  getSettings: () => any
  safeMeetingBasename: (file: string) => string | null
  getSpeakerId: () => {
    diarizeAudio: (
      pcm: Float32Array,
      opts?: { owner?: 'live' | 'import'; vbx?: { maxSpeakers?: number } }
    ) => Promise<{ segments: DiarizationSegment[]; speakerCount: number } | null>
  } & PassageVoices
  recallRead: (file: string) => Promise<{ ok: boolean; lines?: TranscriptLine[] }>
  getActiveMeetingContext: () => {
    attendees?: readonly string[]
    operatorName?: string | null
    callMatched?: boolean
  }
  requireAuth: () => boolean
  authStatus: () => { name?: string | null }
  updateMeetingTranscript: (settings: any, file: string, lines: TranscriptLine[]) => Promise<{ ok: boolean }>
  auditLog: (event: 'transcript.speakers_backfilled', data?: Record<string, unknown>) => void
  enqueueIngest: (path: string, opts?: { force?: boolean; reingest?: boolean }) => Promise<unknown>
  resolveMeetingsFolder: (settings: any) => string
  releaseSpeakerEmbedding: (owner: 'live' | 'import') => Promise<unknown>
  lowResourceProfile?: ReturnType<typeof computeLowResourceProfile>
}

/**
 * Each kept passage gets its voice by itself, the way a stronger PC does it during the meeting. `mayGoOn` is asked
 * before each one: on such a PC the next meeting has to come first.
 */
async function voicesByPassage(
  id: PassageVoices,
  kept: SpooledRemote,
  file: string,
  mayGoOn: () => Promise<boolean>
): Promise<DiarizationSegment[]> {
  const key = `after-stop:${file}`
  if (kept.timeline.length === 0 || !id.createSession(key)) return []
  try {
    const segments: DiarizationSegment[] = []
    const at = (sec: number): number => Math.round(sec * SPEAKER_SAMPLE_RATE)
    for (const { startSec, endSec } of kept.timeline) {
      if (!(await mayGoOn())) return []
      const voice = await id.labelSessionWindow(key, kept.pcm.subarray(at(startSec), at(endSec)), 'live')
      if (!voice || voice.echo || isOverlapSpeakerLabel(voice.name) || isUnknownSpeakerLabel(voice.name)) continue
      segments.push({ startSec, endSec, speaker: voice.name, overlap: false })
    }
    const merged = id.finalizeSessionByKey(key)
    return segments.map((segment) => ({ ...segment, speaker: merged.get(segment.speaker) ?? segment.speaker }))
  } finally {
    id.disposeSession(key)
  }
}

/**
 * Post-stop background neural re-diarization for live meetings (0 ms live recording latency):
 * Runs PyAnnote / lightweight Energy-VAD + sliding-window overlap-masked CAM++ + NME-SC + VBx HMM
 * over the in-RAM spooled remote PCM, realigns 'them' turns onto clean speaker clusters, and re-runs
 * 5-signal real-name fusion (preserving live screen OCR bindings, calendar attendees, and user corrections).
 */
export async function refineLiveSavedSpeakersWithPyAnnote(
  deps: SpeakerPostStopDeps,
  file: string,
  spooled: SpooledRemote
): Promise<number> {
  if (!deps.speakerIdProcessingEnabled()) return 0
  let settings = deps.getSettings()
  const safeName = deps.safeMeetingBasename(file)
  if (!safeName) return 0
  const hw =
    deps.lowResourceProfile ?? computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform)
  let helperReleased = false
  let shouldReingest = false
  try {
    // Lowest tier: the whole naming happens here, so it must not run beside the next meeting either.
    const mayGoOn = async (): Promise<boolean> => {
      await whenMeetingOver()
      // The wait can be a whole meeting long: a sign-out ends the pass, and changed settings apply.
      settings = deps.getSettings()
      return deps.speakerIdProcessingEnabled() && deps.requireAuth()
    }
    if (hw.ultraLowSpec && !(await mayGoOn())) return 0
    // No cap from the invite: guests and several people in one room would be merged. The diarizer's own bound holds.
    const speakerId = deps.getSpeakerId()
    const whole = await speakerId.diarizeAudio(spooled.pcm, { owner: 'live' })
    // The small installer has no pass over the whole recording, and the lowest tier named no voice in the meeting.
    const segments =
      whole?.segments ?? (hw.ultraLowSpec ? await voicesByPassage(speakerId, spooled, safeName, mayGoOn) : [])
    // Release the 31-115 MB Float32 PCM buffer immediately once diarization completes,
    // before transcript read/write and brain re-ingest run.
    spooled.pcm = new Float32Array(0)
    if (segments.length === 0 || !deps.speakerIdProcessingEnabled()) return 0
    const read = await deps.recallRead(safeName)
    if (!read.ok || !read.lines || read.lines.length === 0) return 0

    const retired = retiredSpeakerLabels(safeName)
    const realigned = realignSavedLinesWithDiarization(read.lines, spooled.timeline, segments, retired)
    const ctx = deps.getActiveMeetingContext()
    const operatorName = ctx.operatorName ?? (deps.requireAuth() ? deps.authStatus().name : null)
    // Lowest tier: no voice had a number during the meeting, so the names the screen showed are bound here.
    if (hw.ultraLowSpec && spooled.screen) {
      const seen = screenNamesAfterStop(spooled.screen, realigned.voices, ctx.attendees ?? [])
      for (const [cluster, name] of seen)
        if (!realigned.preservedBindings.has(cluster)) realigned.preservedBindings.set(cluster, name)
    }
    const resolved = resolveClusterDisplayNames({
      turns: realigned.lines,
      attendees: ctx.attendees,
      callMatched: ctx.callMatched,
      operatorName,
      knownBindings: realigned.preservedBindings
    })

    // One person keeps one name: the offline pass may split a voice in two, and the resolver gives a name once.
    // A name the resolver refuses (reserved, or the person using the app) stays on its line and spreads no further.
    // A full name whose namesake is invited is not refused: it is still the name that was said.
    const usable = (name: string): boolean =>
      !!(
        matchCandidateToRoster(name, ctx.attendees ?? [], operatorName ?? null) ??
        matchCandidateToRoster(name, [], operatorName ?? null)
      )
    for (const [cluster, name] of realigned.preservedBindings) {
      if (!isReservedSpeakerName(name) && usable(name)) resolved.mapping.set(cluster, name)
    }

    let changed = realigned.updatedCount
    const finalLines = realigned.lines.map((line) => {
      if (line.nameState === 'corrected-by-user') return line
      if (line.name && resolved.mapping.has(line.name)) {
        changed++
        return { ...line, name: resolved.mapping.get(line.name) }
      }
      return line
    })
    if (changed === 0) return 0

    const result = await deps.updateMeetingTranscript(settings, safeName, finalLines)
    if (result.ok) {
      deps.auditLog('transcript.speakers_backfilled', {
        named: changed,
        source: 'live-vbx-diarize',
        speakers: whole?.speakerCount ?? new Set(segments.map((segment) => segment.speaker)).size,
        clusters: resolved.mapping.size
      })
      shouldReingest = true
    }
    return result.ok ? changed : 0
  } finally {
    spooled.pcm = new Float32Array(0)
    // On 2-core / <= 4 GB and 4c/8GB laptops, await releasing the speaker ONNX utility process
    // BEFORE starting Brain re-ingest so ~150-250 MB of native ONNX RAM never overlaps with ingest.
    if (hw.releaseHelperAfterPostStopDiarize && !helperReleased) {
      helperReleased = true
      await deps.releaseSpeakerEmbedding('live').catch(() => undefined)
    }
    if (shouldReingest) {
      void deps
        .enqueueIngest(join(deps.resolveMeetingsFolder(settings), safeName), { force: true, reingest: true })
        .catch(() => undefined)
    }
  }
}

export async function applyLocalSpeakerNameResolution(deps: SpeakerPostStopDeps, file: string): Promise<number> {
  if (!deps.speakerIdProcessingEnabled()) return 0
  const settings = deps.getSettings()
  const safeName = deps.safeMeetingBasename(file)
  if (!safeName) return 0
  const read = await deps.recallRead(safeName)
  if (!read.ok || !read.lines || read.lines.length === 0) return 0
  const ctx = deps.getActiveMeetingContext()
  const operatorName = ctx.operatorName ?? (deps.requireAuth() ? deps.authStatus().name : null)
  const resolved = resolveClusterDisplayNames({
    turns: read.lines,
    attendees: ctx.attendees,
    callMatched: ctx.callMatched,
    operatorName
  })
  if (resolved.mapping.size === 0) return 0
  let renamed = 0
  const updated = read.lines.map((line) => {
    if (line.name && resolved.mapping.has(line.name)) {
      renamed++
      return { ...line, name: resolved.mapping.get(line.name) }
    }
    return line
  })
  if (renamed === 0) return 0
  const result = await deps.updateMeetingTranscript(settings, safeName, updated)
  if (result.ok) {
    deps.auditLog('transcript.speakers_backfilled', {
      named: renamed,
      source: 'local-fusion',
      clusters: resolved.mapping.size
    })
  }
  return result.ok ? renamed : 0
}
