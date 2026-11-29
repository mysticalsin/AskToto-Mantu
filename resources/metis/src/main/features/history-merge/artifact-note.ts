/**
 * A brain note for one artifact. The file path stays in the registry and never enters the note.
 */
export interface ArtifactBrainNote {
  title: string
  mode: string
  question: string
  answer: string
}

export function artifactBrainNote(input: {
  displayName: string
  kind: string
  bytes: number
  sha256: string
}): ArtifactBrainNote | null {
  if (typeof input.displayName !== 'string' || /[\\/]/.test(input.displayName)) return null
  const name = input.displayName.trim()
  if (!name || name === '.' || name === '..' || name.length > 120) return null
  if (/[\u0000-\u001f]/.test(name)) return null
  if (typeof input.kind !== 'string' || !input.kind.trim() || /[\r\n]/.test(input.kind)) return null
  if (!Number.isInteger(input.bytes) || input.bytes < 0) return null
  if (typeof input.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(input.sha256)) return null
  return {
    title: name.slice(0, 80),
    mode: 'general',
    question: 'Saved file',
    answer: `Kind: ${input.kind.trim()}\nBytes: ${input.bytes}\nSHA-256: ${input.sha256}`
  }
}

/** A note that fails to save does not change the artifact result the caller already holds. */
export function saveArtifactNote(
  note: ArtifactBrainNote | null,
  save: (note: ArtifactBrainNote) => Promise<unknown>
): void {
  if (!note) return
  try {
    void Promise.resolve()
      .then(() => save(note))
      .catch(() => undefined)
  } catch {
    /* the artifact record still stands */
  }
}
