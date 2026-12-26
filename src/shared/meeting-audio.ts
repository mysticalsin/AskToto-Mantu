/**
 * The temporary meeting-audio contract shared by main, the preload bridge and the renderer.
 *
 * The audio exists only so one careful pass can re-read the transcript after Stop (src/main/features/meetings/
 * careful-pass-service.ts). It is spooled in encrypted chunk files on this device, never uploaded, never exported, and
 * deleted once the pass finishes (hard maximum 24 hours). Every reply here is content-free: counts, enums, percentages.
 */
import { z } from 'zod'

export const MEETING_AUDIO_IPC = {
  begin: 'meetingAudio:begin',
  chunk: 'meetingAudio:chunk',
  status: 'meetingAudio:status'
} as const

/** Longest a spool may exist, from its first chunk. A launch sweep removes anything older. */
export const MEETING_AUDIO_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** Stop spooling (and say so) once the spool folders hold this much. 16 kHz 16-bit mono is about 115 MB per channel-hour. */
export const MEETING_AUDIO_BUDGET_BYTES = 1_500_000_000
export const MEETING_AUDIO_SAMPLE_RATE = 16_000
/** One spool chunk is two seconds; the cap leaves room for a flushed tail and nothing more. */
export const MEETING_AUDIO_CHUNK_MAX_SAMPLES = MEETING_AUDIO_SAMPLE_RATE * 5

export const MeetingAudioSpeakerSchema = z.enum(['you', 'them'])
export type MeetingAudioSpeaker = z.infer<typeof MeetingAudioSpeakerSchema>

const STARTED_AT = z.number().int().positive().max(8_640_000_000_000_000)

export const MeetingAudioBeginSchema = z.object({ startedAt: STARTED_AT }).strict()
export const MeetingAudioBeginResultSchema = z.object({ enabled: z.boolean() }).strict()
export type MeetingAudioBeginResult = z.infer<typeof MeetingAudioBeginResultSchema>

export const MeetingAudioChunkSchema = z
  .object({
    startedAt: STARTED_AT,
    speaker: MeetingAudioSpeakerSchema,
    /** Wall-clock time of the chunk's first sample. */
    startMs: STARTED_AT,
    pcm: z.instanceof(Int16Array).refine((a) => a.length > 0 && a.length <= MEETING_AUDIO_CHUNK_MAX_SAMPLES)
  })
  .strict()
export type MeetingAudioChunk = z.infer<typeof MeetingAudioChunkSchema>

/** `keep: false` tells the renderer to stop sending (setting turned off, budget reached, owner changed). */
export const MeetingAudioChunkResultSchema = z.object({ keep: z.boolean() }).strict()
export type MeetingAudioChunkResult = z.infer<typeof MeetingAudioChunkResultSchema>

export const MeetingAudioStatusRequestSchema = z.object({ file: z.string().min(1).max(300) }).strict()

/**
 * What Review shows about one saved meeting. `waiting` carries the closed reason the pass is paused for; `limited` is
 * true when the spool stopped early (storage limit), so the improvement covers only part of the meeting.
 */
export const MeetingAudioStatusSchema = z
  .object({
    state: z.enum(['none', 'queued', 'waiting', 'running', 'done']),
    percent: z.number().int().min(0).max(100).optional(),
    waitingFor: z.enum(['battery-low', 'battery-unknown', 'low-power-mode', 'thermal', 'live-meeting']).optional(),
    limited: z.boolean().optional(),
    /** Bumps when the stored lines were rewritten, so Review re-reads the meeting. */
    revision: z.number().int().min(0).optional()
  })
  .strict()
export type MeetingAudioStatus = z.infer<typeof MeetingAudioStatusSchema>

export const NO_MEETING_AUDIO_STATUS: MeetingAudioStatus = { state: 'none' }

/** The line Review shows while the pass runs; quiet, one line, no spinner. */
export function carefulPassNote(status: MeetingAudioStatus): string | null {
  if (status.state === 'running') return `Improving transcript... ${status.percent ?? 0}%`
  if (status.state === 'queued') return 'Improving transcript...'
  if (status.state === 'waiting') return 'Improving transcript later (waiting for a good moment)'
  if (status.state === 'done' && status.limited) return 'Transcript improved for the part of the meeting that was kept'
  return null
}
