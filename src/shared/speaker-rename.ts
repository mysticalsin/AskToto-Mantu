import { z } from 'zod'
import { isOverlapSpeakerLabel, transcriptDisplayName } from './speaker-names'

/** Rename one speaker of a saved meeting. */
export const RENAME_SPEAKER_IPC = 'recall:renameSpeaker'

export const RenameSpeakerPayloadSchema = z.object({
  file: z.string().min(1).max(512),
  from: z.string().min(1).max(80),
  // The saved line writes the name in parentheses, so those and line breaks cannot be part of it.
  to: z
    .string()
    .transform((s) =>
      s
        .replace(/[()\u0000-\u001f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .pipe(z.string().min(1).max(80))
})

/** Every line shown as `from` takes the name `to`, marked as the person's own correction. */
export function renameSpeakerLines<T extends { name?: string; speaker: string; overlap?: boolean; nameState?: string }>(
  lines: readonly T[],
  from: string,
  to: string
): { lines: T[]; renamed: number } {
  let renamed = 0
  const next = lines.map((line) => {
    if (isOverlapSpeakerLabel(from) || transcriptDisplayName(line) !== from) return line
    renamed++
    return { ...line, name: to, nameState: 'corrected-by-user' }
  })
  return { lines: next as T[], renamed }
}
