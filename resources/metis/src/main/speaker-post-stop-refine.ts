import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import type { TranscriptLine } from '@shared/ipc'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import type { DiarizationSegment } from './speaker-diarization-offline'
import { resolveClusterDisplayNames } from './speaker-name-resolver'
import { realignSavedLinesWithDiarization, type SpooledChunkMeta } from './live-speaker-spool'

export interface SpeakerPostStopDeps {
  speakerIdProcessingEnabled: () => boolean
  getSettings: () => any
  safeMeetingBasename: (file: string) => string | null
  getSpeakerId: () => {
    diarizeAudio: (
      pcm: Float32Array,
      opts?: { owner?: 'live' | 'import' }
    ) => Promise<{ segments: DiarizationSegment[]; speakerCount: number } | null>
  }
  recallRead: (file: string) => Promise<{ ok: boolean; lines?: TranscriptLine[] }>
  getActiveMeetingContext: () => { attendees?: readonly string[]; operatorName?: string | null }
  requireAuth: () => boolean
  authStatus: () => { name?: string | null }
  updateMeetingTranscript: (settings: any, file: string, lines: TranscriptLine[]) => Promise<{ ok: boolean }>
  auditLog: (event: 'transcript.speakers_backfilled', data?: Record<string, unknown>) => void
  enqueueIngest: (path: string, opts?: { force?: boolean; reingest?: boolean }) => Promise<unknown>
  resolveMeetingsFolder: (settings: any) => string
  releaseSpeakerEmbedding: (owner: 'live' | 'import') => Promise<unknown>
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
  spooled: { pcm: Float32Array; timeline: SpooledChunkMeta[] }
): Promise<number> {
  if (!deps.speakerIdProcessingEnabled()) return 0
  const settings = deps.getSettings()
  const safeName = deps.safeMeetingBasename(file)
  if (!safeName) return 0
  const hw = computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform)
  try {
    const diarized = await deps.getSpeakerId().diarizeAudio(spooled.pcm, { owner: 'live' })
    if (!diarized || diarized.segments.length === 0 || !deps.speakerIdProcessingEnabled()) return 0
    const read = await deps.recallRead(safeName)
    if (!read.ok || !read.lines || read.lines.length === 0) return 0

    const realigned = realignSavedLinesWithDiarization(read.lines, spooled.timeline, diarized.segments)
    const ctx = deps.getActiveMeetingContext()
    const operatorName = ctx.operatorName ?? (deps.requireAuth() ? deps.authStatus().name : null)
    const resolved = resolveClusterDisplayNames({
      turns: realigned.lines,
      attendees: ctx.attendees,
      operatorName,
      knownBindings: realigned.preservedBindings
    })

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
        speakers: diarized.speakerCount,
        clusters: resolved.mapping.size
      })
      void deps
        .enqueueIngest(join(deps.resolveMeetingsFolder(settings), safeName), { force: true, reingest: true })
        .catch(() => undefined)
    }
    return result.ok ? changed : 0
  } finally {
    // On 2-core / <= 4 GB RAM laptops (especially Windows), immediately release the speaker ONNX
    // utility process after post-stop diarization so ~150-200 MB returns to the OS right away.
    if (hw.releaseHelperAfterPostStopDiarize) {
      void deps.releaseSpeakerEmbedding('live').catch(() => undefined)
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
