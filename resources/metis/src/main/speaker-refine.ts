/**
 * Close-time refinement of a saved live meeting: the session merged clusters that turned out to be one voice, so
 * lines the transcript saved under an absorbed label ("Speaker 3") move to the surviving one ("Speaker 1").
 * Lines already carrying a person name, and the operator's own lines, are never touched.
 */
import { remapTranscriptSpeakerNames } from '@shared/speaker-names'
import type { TranscriptLine } from '@shared/transcript-line'

export interface SpeakerRefineDeps {
  read(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[] }>
  write(file: string, lines: TranscriptLine[]): Promise<{ ok: boolean; error?: string }>
  audit(event: 'transcript.speakers_refined', data: { relabelled: number }): void
}

export async function refineSavedSpeakerLabels(
  deps: SpeakerRefineDeps,
  file: string,
  mapping: ReadonlyMap<string, string>
): Promise<{ ok: boolean; relabelled: number }> {
  if (mapping.size === 0) return { ok: true, relabelled: 0 }
  const read = await deps.read(file)
  if (!read.ok || !read.lines) return { ok: false, relabelled: 0 }
  const lines = read.lines
  const refined = lines.map((line) => (line.speaker === 'you' ? line : remapTranscriptSpeakerNames([line], mapping)[0]))
  const relabelled = refined.filter((line, index) => line !== lines[index]).length
  if (relabelled === 0) return { ok: true, relabelled: 0 }
  const written = await deps.write(file, refined)
  if (!written.ok) return { ok: false, relabelled: 0 }
  deps.audit('transcript.speakers_refined', { relabelled })
  return { ok: true, relabelled }
}
