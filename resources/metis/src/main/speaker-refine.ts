/**
 * Close-time refinement of a saved live meeting: the session merged clusters that turned out to be one voice, so
 * lines the transcript saved under an absorbed label ("Speaker 3") move to the surviving one ("Speaker 1").
 * Seam: the shape only, nothing is read or written yet.
 */
import type { TranscriptLine } from '@shared/transcript-line'

export interface SpeakerRefineDeps {
  read(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[] }>
  write(file: string, lines: TranscriptLine[]): Promise<{ ok: boolean; error?: string }>
  audit(event: 'transcript.speakers_refined', data: { relabelled: number }): void
}

export async function refineSavedSpeakerLabels(
  _deps: SpeakerRefineDeps,
  _file: string,
  _mapping: ReadonlyMap<string, string>
): Promise<{ ok: boolean; relabelled: number }> {
  return { ok: false, relabelled: 0 }
}
