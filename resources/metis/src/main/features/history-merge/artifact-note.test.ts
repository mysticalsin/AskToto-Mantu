import { describe, expect, it } from 'vitest'
import { artifactBrainNote, saveArtifactNote } from './artifact-note'

const sha = 'ab'.repeat(32)

describe('artifact brain notes', () => {
  it('records the name, kind, size and hash, and never a path', () => {
    const note = artifactBrainNote({ displayName: 'brief.txt', kind: 'document', bytes: 12, sha256: sha })
    expect(note?.answer).toContain('SHA-256')
    expect(note?.answer).not.toContain('/')
    expect(note?.answer).not.toContain('\\')
    expect(JSON.stringify(note)).not.toContain('record.path')
  })

  it('rejects a path-like name, a blank name, a bad hash and a bad size', () => {
    expect(artifactBrainNote({ displayName: '/tmp/a.txt', kind: 'document', bytes: 1, sha256: sha })).toBeNull()
    expect(artifactBrainNote({ displayName: '..', kind: 'document', bytes: 1, sha256: sha })).toBeNull()
    expect(artifactBrainNote({ displayName: 'a.txt', kind: 'document', bytes: 1, sha256: 'nope' })).toBeNull()
    expect(artifactBrainNote({ displayName: 'a.txt', kind: 'document', bytes: -1, sha256: sha })).toBeNull()
    expect(artifactBrainNote({ displayName: 'a.txt', kind: 'doc\nument', bytes: 1, sha256: sha })).toBeNull()
  })

  it('still returns when the note save throws or rejects', async () => {
    const note = artifactBrainNote({ displayName: 'a.txt', kind: 'document', bytes: 1, sha256: sha })
    expect(() =>
      saveArtifactNote(note, () => {
        throw new Error('disk')
      })
    ).not.toThrow()
    saveArtifactNote(note, async () => {
      throw new Error('disk')
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
})
