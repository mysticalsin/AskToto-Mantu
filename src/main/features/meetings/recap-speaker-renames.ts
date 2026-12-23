/**
 * A summary is written from the transcript as it was at Stop, and can be saved after speaker names have changed
 * since. This remembers, for this run of the app, what each label that left a meeting's transcript turned into.
 */
import type { TranscriptLine } from '@shared/transcript-line'
import { syncRenamedClustersInRecap } from './transcript-format'

const renamedByFile = new Map<string, Map<string, string>>()
const HEADING = '## Notes & follow-ups\n\n'

/** Records the renames of one transcript rewrite and applies them to the summary already in the document. */
export function syncRecapAfterRename(
  file: string,
  docText: string,
  renames: ReadonlyMap<string, string>,
  lines: readonly Pick<TranscriptLine, 'name'>[]
): string {
  const known = renamedByFile.get(file) ?? new Map<string, string>()
  for (const [from, to] of known) known.set(from, renames.get(to) ?? to)
  for (const [from, to] of renames) known.set(from, to)
  // A label that is on a line again means someone in the transcript, so it is left as written.
  for (const line of lines) if (line.name) known.delete(line.name)
  renamedByFile.set(file, known)
  return syncRenamedClustersInRecap(docText, renames)
}

/** A summary body with any label that has left the transcript replaced by what it became. */
export function recapWithCurrentSpeakers(file: string, body: string): string {
  const renames = renamedByFile.get(file)
  return renames?.size ? syncRenamedClustersInRecap(HEADING + body, renames).slice(HEADING.length) : body
}

export const retiredSpeakerLabels = (file: string): string[] => [...(renamedByFile.get(file)?.keys() ?? [])]
