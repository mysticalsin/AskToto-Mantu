/**
 * Close-time refinement of a saved live meeting: the session merged clusters that turned out to be one voice, so
 * lines the transcript saved under an absorbed label ("Speaker 3") move to the surviving one ("Speaker 1").
 * Lines already carrying a person name, and the operator's own lines, are never touched.
 */
import { remapTranscriptSpeakerNames } from '@shared/speaker-names'
import type { TranscriptLine } from '@shared/transcript-line'

export interface SpeakerRefineDeps {
  /** Re-reads the saved lines inside the meeting's lane and writes what `transform` returns (null: write nothing). */
  update(
    file: string,
    transform: (lines: TranscriptLine[]) => TranscriptLine[] | null
  ): Promise<{ ok: boolean; error?: string }>
  audit(event: 'transcript.speakers_refined', data: { relabelled: number }): void
}

export async function refineSavedSpeakerLabels(
  deps: SpeakerRefineDeps,
  file: string,
  mapping: ReadonlyMap<string, string>
): Promise<{ ok: boolean; relabelled: number }> {
  if (mapping.size === 0) return { ok: true, relabelled: 0 }
  let relabelled = 0
  const written = await deps.update(file, (lines) => {
    const refined = lines.map((line) =>
      line.speaker === 'you' ? line : remapTranscriptSpeakerNames([line], mapping)[0]
    )
    relabelled = refined.filter((line, index) => line !== lines[index]).length
    return relabelled === 0 ? null : refined
  })
  if (!written.ok) return { ok: false, relabelled: 0 }
  if (relabelled === 0) return { ok: true, relabelled: 0 }
  deps.audit('transcript.speakers_refined', { relabelled })
  return { ok: true, relabelled }
}
