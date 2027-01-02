/**
 * The check behind "open the meeting this comes from". The dashboard only names a meeting and words; this decides
 * whether that meeting may be opened and hands the app its own index key, so no path ever comes from page content.
 */
import { PASSAGE_MAX_CHARS, type OpenSourceRequest, type OpenSourceResult } from '@shared/source-open'
import { safeMeetingBasename } from '../meeting-path'

/** One sentence for every refusal: a deleted, confidential or other account's meeting is never named. */
export const UNAVAILABLE = 'This meeting is not available.'
export const WHILE_RECORDING = 'Stop the recording first, then open this meeting.'

export interface OpenSourceDeps {
  /** The current account's index of read meetings. */
  ingested: () => Record<string, { ok?: boolean }>
  confidential: () => Promise<ReadonlySet<string>>
  onDisk: (file: string) => Promise<boolean>
  recording: () => boolean
  /** False when there is no app window to show it in. */
  deliver: (request: OpenSourceRequest) => boolean
}

export async function openSource(raw: unknown, deps: OpenSourceDeps): Promise<OpenSourceResult> {
  const refused: OpenSourceResult = { ok: false, error: UNAVAILABLE }
  const { file, passage } = (raw ?? {}) as { file?: unknown; passage?: unknown }
  // A basename only: a teammate's `team/...` key has no local meeting to open.
  if (typeof file !== 'string' || safeMeetingBasename(file) !== file) return refused
  try {
    const index = deps.ingested()
    if (!Object.hasOwn(index, file) || !index[file]?.ok) return refused
    if ((await deps.confidential()).has(file) || !(await deps.onDisk(file))) return refused
  } catch {
    return refused // unreadable means closed
  }
  if (deps.recording()) return { ok: false, error: WHILE_RECORDING }
  const words = typeof passage === 'string' ? passage.slice(0, PASSAGE_MAX_CHARS) : ''
  return deps.deliver({ file, passage: words }) ? { ok: true } : refused
}
