import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SaveNote } from '@shared/ipc'
import { nodeArtifactFs } from './artifact-fs'
import { createAnswerNoteSaver } from './answer-note'
import { createArtifactRegistry } from './registry'
import { createArtifactService } from './service'

let dir: string
let owner: string | null
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'answer-note-test-'))
  owner = 'owner-a'
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const REQUEST = { turnId: 'turn-1', title: 'T', question: 'Q', answer: 'A' }

function setup(encrypted = false) {
  const registry = createArtifactRegistry({ owner: () => owner, fs: nodeArtifactFs, now: () => 1000 })
  const service = createArtifactService({
    registry,
    fs: nodeArtifactFs,
    openPath: async () => '',
    showItemInFolder: () => {},
    now: () => 1000
  })
  const file = join(dir, '2026-01-01_000000-note-t.md')
  const saveNote = vi.fn(async (n: SaveNote) => {
    writeFileSync(file, `# ${n.title}\n\n${n.answer}\n`)
    return { path: file, encrypted }
  })
  const saver = createAnswerNoteSaver({ registry, saveNote })
  return { registry, service, saver, saveNote, file }
}

describe('answer note artifact (CAP-28)', () => {
  it('registers the saved file for the turn: one ready chip, preview and copy work, no path leaves main', async () => {
    const { saver, service, saveNote, file } = setup()
    const result = await saver.save(REQUEST)
    expect(saveNote).toHaveBeenCalledWith({ title: 'T', mode: 'general', question: 'Q', answer: 'A' })
    expect(result.ok && result.recorded).toBe(true)
    expect(JSON.stringify(result)).not.toContain(dir)
    const turn = await service.forTurn('turn-1')
    expect(turn.chips).toHaveLength(1)
    expect(turn.chips[0]).toMatchObject({ status: 'ready', producer: 'tool', kind: 'document' })
    expect(turn.chips[0].displayName).toBe('2026-01-01_000000-note-t.md')
    expect(JSON.stringify(turn)).not.toContain(file)
    const id = turn.chips[0].artifactId
    expect(result.ok && result.recorded && result.artifactId).toBe(id)
    const show = vi.fn()
    expect(await service.preview(id, show)).toEqual({ ok: true })
    expect(show).toHaveBeenCalledOnce()
    const write = vi.fn()
    expect(await service.copy(id, write)).toEqual({ ok: true })
    expect(write).toHaveBeenCalledWith({ kind: 'text', text: '# T\n\nA\n' })
  })

  it('saves an encrypted note but never registers it', async () => {
    const { saver, service, saveNote } = setup(true)
    expect(await saver.save(REQUEST)).toEqual({ ok: true, recorded: false, why: 'encrypted' })
    expect(saveNote).toHaveBeenCalledOnce()
    expect((await service.forTurn('turn-1')).chips).toEqual([])
  })

  it('reports an error and records nothing when saving throws', async () => {
    const { registry, saver, saveNote } = setup()
    saveNote.mockRejectedValueOnce(new Error('disk full at /secret/path'))
    const result = await saver.save(REQUEST)
    expect(result).toEqual({ ok: false, reason: 'failed' })
    expect(registry.outputManifest('turn-1').artifactIds).toEqual([])
  })

  it('saves the note but says the artifact was not recorded when there is no owner', async () => {
    const { saver, saveNote } = setup()
    owner = null
    expect(await saver.save(REQUEST)).toEqual({ ok: true, recorded: false, why: 'no-owner' })
    expect(saveNote).toHaveBeenCalledOnce()
  })
})
