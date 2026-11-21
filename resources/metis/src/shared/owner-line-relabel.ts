/**
 * How a transcript moves when the owner is marked. The empty string is an owner line that carries no name.
 * A them line with no name is never that key. The same array comes back when nothing moves.
 */
export interface RelabelLine {
  speaker: string
  name?: string
}

export function nextRoomLabel(lines: readonly { name?: string }[]): string {
  let max = 0
  for (const line of lines) {
    const match = line.name?.trim().match(/^Speaker (\d+)$/i)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `Speaker ${max + 1}`
}

/** "This is me" on a saved meeting: the named mic voice becomes the owner, and the owner lines take the next room label. */
export function savedThisIsMeRelabel(
  lines: readonly RelabelLine[],
  label: string,
  owner: string
): Record<string, string> | null {
  const hit = lines.some((line) => line.speaker === 'you' && line.name === label)
  if (!hit) return null
  const former = nextRoomLabel(lines)
  return { [label]: owner, '': former, [owner]: former }
}

/** "Not me" on a saved meeting: owner lines (no name, or the typed name) become the next room label. */
export function savedNotMeRelabel(lines: readonly RelabelLine[], owner: string): Record<string, string> | null {
  const hit = lines.some((line) => line.speaker === 'you' && (!line.name?.trim() || line.name === owner))
  if (!hit) return null
  const former = nextRoomLabel(lines)
  return { '': former, [owner]: former }
}

export function applyShownSpeakerRelabel<T extends RelabelLine>(
  lines: readonly T[],
  relabel: Record<string, string>
): T[] {
  const moves = new Map(Object.entries(relabel).filter(([, to]) => to.length > 0))
  if (moves.size === 0) return lines as T[]
  let changed = false
  const out = lines.map((line) => {
    if (line.speaker !== 'you' && line.speaker !== 'them') return line
    const bare = !line.name?.trim()
    if (line.speaker === 'them' && bare) return line
    const key = bare ? '' : (line.name as string)
    const to = moves.get(key)
    if (!to || to === line.name) return line
    changed = true
    return { ...line, name: to }
  })
  return changed ? out : (lines as T[])
}
