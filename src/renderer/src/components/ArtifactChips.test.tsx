import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ArtifactChip } from '@shared/artifact'
import { ArtifactChipList, ArtifactChips, saveNoteForTurn, settleArtifactAction } from './ArtifactChips'

const chip = (over: Partial<ArtifactChip> = {}): ArtifactChip => ({
  artifactId: 'art-1',
  turnId: 'turn-1',
  kind: 'document',
  displayName: 'notes.md',
  bytes: 2048,
  createdAt: 1,
  producer: 'tool',
  status: 'ready',
  ...over
})
const noop = (): void => {}
const list = (chips: ArtifactChip[], failure: string | null = null): string =>
  renderToStaticMarkup(
    <ArtifactChipList
      chips={chips}
      failure={failure}
      onOpen={noop}
      onReveal={noop}
      onPreview={noop}
      onCopy={noop}
      onArm={noop}
      onDrag={noop}
    />
  )

describe('saveNoteForTurn (CAP-28)', () => {
  const args = { askId: 'ask-1', title: 'T', answer: 'A' }
  it('uses the artifact channel when the answer has an id and asks for a chip refetch when recorded', async () => {
    const saveAnswerNote = vi.fn(async () => ({ ok: true, recorded: true, artifactId: 'a1' }) as const)
    const saveNote = vi.fn()
    expect(await saveNoteForTurn({ saveAnswerNote, saveNote }, args)).toEqual({ refetch: true })
    expect(saveAnswerNote).toHaveBeenCalledWith({ turnId: 'ask-1', title: 'T', question: 'T', answer: 'A' })
    expect(saveNote).not.toHaveBeenCalled()
  })

  it('does not refetch when the note was saved but not recorded', async () => {
    const saveAnswerNote = vi.fn(async () => ({ ok: true, recorded: false, why: 'encrypted' }) as const)
    expect(await saveNoteForTurn({ saveAnswerNote, saveNote: vi.fn() }, args)).toEqual({ refetch: false })
  })

  it('throws a fixed message when the save failed', async () => {
    const saveAnswerNote = vi.fn(async () => ({ ok: false, reason: 'failed' }) as const)
    await expect(saveNoteForTurn({ saveAnswerNote, saveNote: vi.fn() }, args)).rejects.toThrow('could not save')
  })

  it('keeps the old saveNote path when there is no askId', async () => {
    const saveAnswerNote = vi.fn()
    const saveNote = vi.fn(async () => ({ path: '/x' }))
    expect(await saveNoteForTurn({ saveAnswerNote, saveNote }, { ...args, askId: undefined })).toEqual({
      refetch: false
    })
    expect(saveNote).toHaveBeenCalledWith({ title: 'T', mode: 'general', question: 'T', answer: 'A' })
    expect(saveAnswerNote).not.toHaveBeenCalled()
  })
})

describe('ArtifactChips', () => {
  it('renders nothing for a turn with no artifacts, before a turn id exists, and before the bridge loads', () => {
    expect(list([])).toBe('')
    expect(renderToStaticMarkup(<ArtifactChips turnId={undefined} settled />)).toBe('')
    expect(renderToStaticMarkup(<ArtifactChips turnId="turn-1" settled={false} />)).toBe('')
  })

  it('shows a verified file as a draggable chip with open and reveal', () => {
    const html = list([chip()])
    expect(html).toContain('notes.md')
    expect(html).toContain('2 KB')
    expect(html).toContain('draggable="true"')
    expect(html).toContain('Open')
    expect(html).toContain('Show in folder')
  })

  it('wraps the file row, so that no button is cut off beside a long file name', () => {
    const row = list([chip({ displayName: `${'a-long-question-'.repeat(8)}.md` })]).match(
      /class="(answer__artifact [^"]*)"/
    )
    expect(row?.[1]?.split(' ')).toContain('flex-wrap')
  })

  it('keeps the file icon beside a long file name', () => {
    expect(list([chip({ displayName: `${'a-long-question-'.repeat(8)}.md` })])).toMatch(
      /<span class="[^"]*\bmin-w-0\b[^"]*"><svg[^>]*>(?:(?!<\/svg>).)*<\/svg><span class="truncate">/
    )
  })

  it('says honestly that a missing or changed file was moved or changed, with no actions or drag', () => {
    for (const status of ['missing', 'changed'] as const) {
      const html = list([chip({ status })])
      expect(html).toContain('This file was moved or changed')
      expect(html).not.toContain('Open')
      expect(html).not.toContain('draggable')
    }
  })

  it('never renders a path', () => {
    expect(list([chip()])).not.toMatch(/[\\/]Users[\\/]|\.\.[\\/]/)
  })

  it('turns a failed or rejected open into the same honest notice, and success into none', async () => {
    expect(await settleArtifactAction(Promise.resolve({ ok: true }))).toBeNull()
    expect(await settleArtifactAction(Promise.resolve({ ok: false }))).toBe('This file was moved or changed')
    expect(await settleArtifactAction(Promise.reject(new Error('x')))).toBe('This file was moved or changed')
    expect(list([chip()], 'This file was moved or changed')).toContain('role="alert"')
  })

  it('offers preview and copy only for types main can preview, and never a PDF or svg', () => {
    expect(list([chip({ displayName: 'notes.md' })])).toContain('Preview')
    expect(list([chip({ displayName: 'pic.png', kind: 'image' })])).toContain('Copy')
    for (const displayName of ['a.pdf', 'a.svg', 'a.docx'])
      expect(list([chip({ displayName })])).not.toContain('Preview')
  })

  it('maps each failure reason to one fixed, content-free line', async () => {
    expect(await settleArtifactAction(Promise.resolve({ ok: false, reason: 'unsupported' }))).toContain(
      'only be opened'
    )
    expect(await settleArtifactAction(Promise.resolve({ ok: false, reason: 'too-large' }))).toContain('too large')
    expect(await settleArtifactAction(Promise.resolve({ ok: false, reason: 'failed' }))).toContain('did not work')
    expect(await settleArtifactAction(Promise.resolve({ ok: false, reason: 'missing' }))).toBe(
      'This file was moved or changed'
    )
  })

  it('file list is a named group and chip actions carry the file name (G91)', () => {
    const html = list([chip()])
    expect(html).toContain('role="group" aria-label="Files from this answer"')
    for (const action of ['Open', 'Show in folder', 'Preview', 'Copy']) {
      expect(html).toContain(`aria-label="${action} notes.md"`)
    }
  })
})
