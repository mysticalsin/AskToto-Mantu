import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { canonicalCallTypeLabel } from '@shared/call-type-catalog'
import { modeFromCallTypeLabel } from '@shared/meeting-mode'
import { safeMeetingBasename } from '../../meeting-path'
import { readMeetingText, serialisedByMeeting } from '../../recall'
import { resolveMeetingsFolder, writeSaved } from '../../transcripts'
import { parse, serialize, setMeetingField } from './meeting-document'

/**
 * Persists the user's explicit call type as a `call_type:` frontmatter line (enterprise plan D9, step 1 of the
 * classification order). Same guards as the confidential flag: basename-constrained, one writer per meeting at a
 * time, encryption preserved exactly as found, only the frontmatter block rewritten. The value is a closed
 * vocabulary (`sales`, `sales/negotiation`), so it cannot carry a newline, a colon or free text into the block.
 */
async function setMeetingCallTypeUnlocked(
  settings: Settings,
  file: string,
  label: string
): Promise<{ ok: boolean; error?: string }> {
  const canonical = canonicalCallTypeLabel(label)
  if (!canonical) return { ok: false, error: 'Unknown call type.' }
  const folder = resolveMeetingsFolder(settings)
  const safeName = safeMeetingBasename(file)
  if (!safeName) return { ok: false, error: 'Invalid meeting file name.' }
  const read = await readMeetingText(folder, safeName)
  if (!read.ok) return read
  const doc = parse(read.text)
  if (!doc) return { ok: false, error: 'Not a meeting transcript.' }
  const mapped = modeFromCallTypeLabel(canonical)
  const withLabel = setMeetingField(doc, 'call_type', canonical)
  const next = mapped ? setMeetingField(withLabel, 'mode', `"${mapped}"`) : withLabel
  const updated = serialize(next)
  if (updated === read.text) return { ok: true }
  try {
    await writeSaved(join(folder, safeName), updated, read.encrypted)
  } catch {
    return { ok: false, error: 'Could not save the call type.' }
  }
  return { ok: true }
}

export const setMeetingCallType = serialisedByMeeting(
  (_settings, file: string, _label: string) => file,
  setMeetingCallTypeUnlocked
)
