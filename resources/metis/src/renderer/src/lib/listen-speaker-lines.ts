/** Pure line-array transforms behind the live transcript's speaker labels (extracted from listen.ts). */
import { applyShownSpeakerRelabel } from '@shared/owner-line-relabel'
import { canUpgradeSpeakerLabel, remapTranscriptSpeakerNames } from '@shared/speaker-names'
import type { SpeakerFeedLabel } from '@shared/speaker-label-wire'
import type { TranscriptLine } from '@shared/transcript-line'

export type { SpeakerFeedLabel }

/**
 * Put a voice label on the THEM line committed at `t`: its name, and the "not sure" mark when the label is a guess.
 * Upgrades placeholders only: a confirmed person name is never overwritten. `index` is the line's position, -1 when
 * there is no such line to label. The same array comes back when nothing changes.
 */
export function attachSpeakerLabel<T extends TranscriptLine>(
  lines: readonly T[],
  t: number,
  label: SpeakerFeedLabel
): { lines: T[]; index: number } {
  const index = lines.findIndex(
    (l) => l.t === t && (l.speaker === 'them' || l.speaker === 'you') && canUpgradeSpeakerLabel(l.name)
  )
  if (index < 0) return { lines: lines as T[], index }
  const { unsure: wasUnsure, ...line } = lines[index]
  const name = label.name ?? line.name
  if (!name || (name === line.name && (wasUnsure === true) === (label.unsure === true))) {
    return { lines: lines as T[], index }
  }
  const next = lines.slice() as T[]
  next[index] = { ...line, ...(name ? { name } : {}), ...(label.unsure ? { unsure: true } : {}) } as T
  return { lines: next, index }
}

/** Move lines whose shown name is in `relabel`. An empty key is an owner mic line with no name. Them lines with no
 *  name are left alone. The "not sure" mark stays. The same array comes back when nothing changes. */
export function applySpeakerRelabel<T extends TranscriptLine>(
  lines: readonly T[],
  relabel: Record<string, string>
): T[] {
  return applyShownSpeakerRelabel(lines, relabel)
}

/** The user renamed a speaker: lines named `from` take the new name and lose their "not sure" mark, since a name
 *  the user chose is not a guess. An owner mic line with no name is not a room voice. The same array comes back
 *  when nothing changes. */
export function applySpeakerRename<T extends TranscriptLine>(lines: readonly T[], from: string, to: string): T[] {
  let changed = false
  const out = lines.map((line) => {
    if (line.name !== from || (line.speaker !== 'them' && line.speaker !== 'you')) return line
    const [renamed] = remapTranscriptSpeakerNames([line], { [from]: to })
    changed ||= renamed !== line
    return renamed
  })
  return changed ? out : (lines as T[])
}

/** The lines without the one committed at `t` (an operator echo that came through the loopback). */
export function withoutLineAt<T extends TranscriptLine>(lines: readonly T[], t: number): T[] {
  return lines.filter((line) => line.t !== t)
}
