import { describe, expect, it, vi } from 'vitest'
import type { SpeakerRenameRequest } from '@shared/speaker-identity-ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import type { SpeakerId, SpeakerSessionPrint } from '../../speaker-id-types'
import type { MeetingPrintsStore } from './meeting-prints'
import { createSpeakerIdentityService, type SpeakerIdentityDeps } from './service'

const STARTED = 1_700_000_000_000
const vec = (n: number): Float32Array => Float32Array.from([n, 1, 0, 0])
const line = (speaker: TranscriptLine['speaker'], text: string, name?: string, unsure?: boolean): TranscriptLine => ({
  speaker,
  text,
  t: STARTED + text.length,
  ...(name ? { name } : {}),
  ...(unsure ? { unsure: true } : {})
})

function fakePrints(initial: Record<string, SpeakerSessionPrint[]> = {}) {
  const store = new Map(Object.entries(initial))
  const prints: MeetingPrintsStore = {
    put: vi.fn(async (meeting, p) => (store.set(meeting, [...p]), true)),
    get: vi.fn(async (meeting) => store.get(meeting) ?? null),
    consume: vi.fn(async (meeting, label) => {
      store.set(
        meeting,
        (store.get(meeting) ?? []).filter((p) => p.label !== label)
      )
    }),
    relabel: vi.fn(async (meeting, from, to) => {
      store.set(
        meeting,
        (store.get(meeting) ?? []).map((p) => (p.label === from ? { ...p, label: to } : p))
      )
    }),
    drop: vi.fn(async (meeting) => void store.delete(meeting)),
    prune: vi.fn(async () => undefined),
    sweep: vi.fn(async () => undefined),
    clear: vi.fn(async () => store.clear())
  }
  return { prints, store }
}

function setup(
  over: {
    enabled?: boolean
    saving?: boolean
    file?: TranscriptLine[]
    startedAt?: number
    id?: Partial<SpeakerId> | null
    prints?: Record<string, SpeakerSessionPrint[]>
    read?: SpeakerIdentityDeps['recallRead']
    /** What the lane writes once the transform produced lines. */
    write?: (file: string, lines: TranscriptLine[]) => Promise<{ ok: boolean; error?: string }>
  } = {}
) {
  const { prints, store } = fakePrints(over.prints)
  const id = {
    renameSessionSpeaker: vi.fn(() => ({ ok: true, remembered: false })),
    enrollFromPrints: vi.fn(() => true),
    listProfiles: vi.fn(() => [
      { name: 'Jane Doe', samples: 4 },
      { name: 'Alex Test', samples: 2 }
    ]),
    deleteProfile: vi.fn(() => true),
    deleteOwnProfile: vi.fn(() => true),
    ...over.id
  } as unknown as SpeakerId
  const audit = vi.fn()
  const updateTranscript = vi.fn(over.write ?? (async () => ({ ok: true })))
  const afterTranscriptRewrite = vi.fn(async () => undefined)
  const suggest = vi.fn(async () => ({ source: 'calendar' as const, names: ['Jane Doe'] }))
  const recallRead = vi.fn(
    over.read ?? (async () => ({ ok: true, lines: over.file ?? [], startedAt: over.startedAt ?? STARTED }))
  )
  /** Like the real lane: read the lines, let the transform decide, write only what it returns. */
  const updateTranscriptWith: SpeakerIdentityDeps['updateTranscript'] = async (file, transform) => {
    const read = await recallRead(file)
    if (!read.ok || !read.lines) return { ok: false }
    const next = transform(read.lines)
    return next ? updateTranscript(file, next) : { ok: true }
  }
  const deps: SpeakerIdentityDeps = {
    speakerEnabled: () => over.enabled ?? true,
    saveVoiceprints: () => over.saving ?? true,
    speakerId: () => id,
    existingSpeakerId: () => (over.id === null ? null : id),
    safeMeetingBasename: (f) => (/^[\w.-]+\.md$/.test(f) ? f : null),
    recallRead,
    updateTranscript: updateTranscriptWith,
    afterTranscriptRewrite,
    prints,
    suggest,
    audit
  }
  return {
    service: createSpeakerIdentityService(deps),
    id,
    audit,
    prints,
    store,
    updateTranscript,
    afterTranscriptRewrite,
    suggest,
    recallRead
  }
}

const saved = (over: Partial<SpeakerRenameRequest> = {}): SpeakerRenameRequest => ({
  scope: { kind: 'saved', file: '2026-11-01-sync.md' },
  from: 'Speaker 2',
  to: 'Jane Doe',
  remember: false,
  ...over
})
const live = (over: Partial<SpeakerRenameRequest> = {}): SpeakerRenameRequest => ({
  scope: { kind: 'live', startedAt: STARTED },
  from: 'Speaker 2',
  to: 'Jane Doe',
  remember: false,
  ...over
})

const FILE = [
  line('you', 'hello', 'Tony'),
  line('them', 'one', 'Speaker 2', true),
  line('them', 'two two', 'Speaker 1'),
  line('them', 'three three three', 'Speaker 2')
]

describe('renaming in a saved meeting', () => {
  it('rewrites only the lines named from, clears the guess mark, and counts them', async () => {
    const t = setup({ file: FILE })
    const result = await t.service.rename(saved())
    expect(result).toEqual({ ok: true, renamedLines: 2, remembered: false })
    const [file, lines] = t.updateTranscript.mock.calls[0] as unknown as [string, TranscriptLine[]]
    expect(file).toBe('2026-11-01-sync.md')
    expect(lines.map((l) => l.name)).toEqual(['Tony', 'Jane Doe', 'Speaker 1', 'Jane Doe'])
    expect(lines.some((l) => l.unsure)).toBe(false)
    expect(t.afterTranscriptRewrite).toHaveBeenCalledWith('2026-11-01-sync.md')
  })

  it('accepts the label as shown, with its guess suffix', async () => {
    const t = setup({ file: FILE })
    expect(await t.service.rename(saved({ from: 'Speaker 2 (not sure)' }))).toMatchObject({ ok: true, renamedLines: 2 })
  })

  it('never renames the operator lines, whatever their name', async () => {
    const t = setup({ file: [line('you', 'a', 'Speaker 2'), line('them', 'b', 'Speaker 2')] })
    expect(await t.service.rename(saved())).toMatchObject({ ok: true, renamedLines: 1 })
  })

  it('answers unknown-speaker and writes nothing when no line carries that name', async () => {
    const t = setup({ file: FILE })
    expect(await t.service.rename(saved({ from: 'Speaker 7' }))).toEqual({ ok: false, reason: 'unknown-speaker' })
    expect(t.updateTranscript).not.toHaveBeenCalled()
  })

  it('answers failed when the file cannot be read or written, and invalid for a bad file name or name', async () => {
    expect(await setup({ read: async () => ({ ok: false }) }).service.rename(saved())).toEqual({
      ok: false,
      reason: 'failed'
    })
    const t = setup({ file: FILE, write: async () => ({ ok: false, error: 'disk' }) })
    expect(await t.service.rename(saved())).toEqual({ ok: false, reason: 'failed' })
    expect(t.afterTranscriptRewrite).not.toHaveBeenCalled()
    const ok = setup({ file: FILE })
    expect(await ok.service.rename(saved({ scope: { kind: 'saved', file: '../x' } }))).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await ok.service.rename(saved({ to: 'Speaker 4' }))).toEqual({ ok: false, reason: 'invalid' })
    expect(ok.updateTranscript).not.toHaveBeenCalled()
  })

  it('without meeting prints, remember answers no-voice-data and enrols nothing', async () => {
    const t = setup({ file: FILE })
    expect(await t.service.rename(saved({ remember: true }))).toEqual({
      ok: true,
      renamedLines: 2,
      remembered: false,
      rememberBlocked: 'no-voice-data'
    })
    expect((t.id.enrollFromPrints as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0)
  })

  it('with meeting prints, remember asks the identifier, which refuses every name, so nothing is consumed', async () => {
    const prints = { '2026-11-01-sync.md': [{ label: 'Speaker 2', windows: 2, embeddings: [vec(1), vec(2)] }] }
    const t = setup({ file: FILE, prints, id: { enrollFromPrints: vi.fn(() => false) } })
    expect(await t.service.rename(saved({ remember: true }))).toEqual({
      ok: true,
      renamedLines: 2,
      remembered: false,
      rememberBlocked: 'no-voice-data'
    })
    expect(t.id.enrollFromPrints).toHaveBeenCalledWith('Jane Doe', [vec(1), vec(2)])
    expect(t.prints.consume).not.toHaveBeenCalled()
  })

  it('with one print only, remember answers need-more-speech', async () => {
    const prints = { '2026-11-01-sync.md': [{ label: 'Speaker 2', windows: 1, embeddings: [vec(1)] }] }
    const t = setup({ file: FILE, prints })
    expect(await t.service.rename(saved({ remember: true }))).toMatchObject({
      remembered: false,
      rememberBlocked: 'need-more-speech'
    })
  })

  it('with speaker identification off, still renames the text and never enrols', async () => {
    const prints = { '2026-11-01-sync.md': [{ label: 'Speaker 2', windows: 2, embeddings: [vec(1), vec(2)] }] }
    const t = setup({ file: FILE, prints, enabled: false })
    expect(await t.service.rename(saved({ remember: true }))).toEqual({
      ok: true,
      renamedLines: 2,
      remembered: false,
      rememberBlocked: 'saving-off'
    })
    expect(t.updateTranscript).toHaveBeenCalledOnce()
    expect(t.id.enrollFromPrints).not.toHaveBeenCalled()
  })

  it('a rename without remembering keeps the stored voice data under the new name', async () => {
    const prints = { '2026-11-01-sync.md': [{ label: 'Speaker 2', windows: 2, embeddings: [vec(1), vec(2)] }] }
    const t = setup({ file: FILE, prints })
    await t.service.rename(saved())
    expect(t.prints.relabel).toHaveBeenCalledWith('2026-11-01-sync.md', 'Speaker 2', 'Jane Doe')
    expect(t.store.get('2026-11-01-sync.md')?.map((p) => p.label)).toEqual(['Jane Doe'])
  })

  it('with saving voiceprints off, never enrols either', async () => {
    const t = setup({ file: FILE, saving: false })
    expect(await t.service.rename(saved({ remember: true }))).toMatchObject({ rememberBlocked: 'saving-off' })
    expect(t.id.enrollFromPrints).not.toHaveBeenCalled()
  })
})

describe('renaming in the live meeting', () => {
  it('names the voice in the exact admitted session', async () => {
    const t = setup()
    expect(await t.service.rename(live())).toEqual({ ok: true, renamedLines: 0, remembered: false })
    expect(t.id.renameSessionSpeaker).toHaveBeenCalledWith(`live:${STARTED}`, 'Speaker 2', 'Jane Doe', false)
  })

  it('passes remember through and reports what blocked it', async () => {
    const t = setup({
      id: {
        renameSessionSpeaker: vi.fn(() => ({ ok: true, remembered: false, reason: 'others-not-remembered' as const }))
      }
    })
    expect(await t.service.rename(live({ remember: true }))).toEqual({
      ok: true,
      renamedLines: 0,
      remembered: false,
      rememberBlocked: 'saving-off'
    })
    const ok = setup({ id: { renameSessionSpeaker: vi.fn(() => ({ ok: true, remembered: true })) } })
    expect(await ok.service.rename(live({ remember: true }))).toEqual({ ok: true, renamedLines: 0, remembered: true })
  })

  it('answers unknown-speaker for a stale start and touches nothing else', async () => {
    const t = setup({
      id: { renameSessionSpeaker: vi.fn(() => ({ ok: false, remembered: false, reason: 'unknown-speaker' as const })) }
    })
    expect(await t.service.rename(live({ scope: { kind: 'live', startedAt: STARTED + 5 } }))).toEqual({
      ok: false,
      reason: 'unknown-speaker'
    })
    expect(t.updateTranscript).not.toHaveBeenCalled()
    expect(t.audit).not.toHaveBeenCalled()
  })

  it('answers unknown-speaker with no identifier yet, and unavailable while identification is off', async () => {
    expect(await setup({ id: null }).service.rename(live())).toEqual({ ok: false, reason: 'unknown-speaker' })
    expect(await setup({ enabled: false }).service.rename(live())).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('suggestions', () => {
  it('asks for the live start time, or reads the saved meeting for its own', async () => {
    const t = setup({ startedAt: STARTED + 7 })
    await t.service.suggestions({ kind: 'live', startedAt: STARTED })
    expect(t.suggest).toHaveBeenLastCalledWith(STARTED)
    await t.service.suggestions({ kind: 'saved', file: '2026-11-01-sync.md' })
    expect(t.suggest).toHaveBeenLastCalledWith(STARTED + 7)
  })

  it('answers none for a bad file, an unreadable file, or a failing source', async () => {
    const none = { source: 'none', names: [] }
    expect(await setup().service.suggestions({ kind: 'saved', file: '../x' })).toEqual(none)
    expect(
      await setup({ read: async () => ({ ok: false }) }).service.suggestions({ kind: 'saved', file: 'a.md' })
    ).toEqual(none)
    const t = setup()
    t.suggest.mockRejectedValueOnce(new Error('nope'))
    expect(await t.service.suggestions({ kind: 'live', startedAt: STARTED })).toEqual(none)
  })

  it('never appear in any transcript write', async () => {
    const t = setup({ file: FILE })
    await t.service.suggestions({ kind: 'saved', file: '2026-11-01-sync.md' })
    await t.service.suggestions({ kind: 'live', startedAt: STARTED })
    expect(t.updateTranscript).not.toHaveBeenCalled()
    expect(t.afterTranscriptRewrite).not.toHaveBeenCalled()
  })
})

describe('saved voices', () => {
  it('lists the profiles', async () => {
    const t = setup()
    expect(await t.service.profiles()).toEqual({
      ok: true,
      profiles: [
        { name: 'Jane Doe', samples: 4 },
        { name: 'Alex Test', samples: 2 }
      ]
    })
    expect(t.prints.clear).not.toHaveBeenCalled()
  })

  it('ends the kept meeting prints when either switch is off', async () => {
    const t = setup({ saving: false })
    await t.service.profiles()
    expect(t.prints.clear).toHaveBeenCalledOnce()
    const off = setup({ enabled: false })
    await off.service.profiles()
    expect(off.prints.clear).toHaveBeenCalledOnce()
  })

  it('deletes one voice and audits the count only', async () => {
    const t = setup()
    expect(await t.service.deleteProfile('Jane Doe')).toEqual({ ok: true, removed: 1 })
    expect(t.id.deleteProfile).toHaveBeenCalledWith('Jane Doe')
    expect(t.audit).toHaveBeenCalledWith('speaker.voice_deleted', { count: 1 })
  })

  it('reports zero removed for a name that is not there, without an audit row', async () => {
    const t = setup({ id: { deleteProfile: vi.fn(() => false) } })
    expect(await t.service.deleteProfile('Nobody')).toEqual({ ok: true, removed: 0 })
    expect(t.audit).not.toHaveBeenCalled()
  })

  it('forget all deletes every listed profile and clears the meeting prints', async () => {
    const t = setup()
    expect(await t.service.forgetAll()).toEqual({ ok: true, removed: 2 })
    expect(t.id.deleteProfile).toHaveBeenCalledTimes(2)
    expect(t.prints.clear).toHaveBeenCalledOnce()
  })

  it('forget all also deletes the user own voiceprint, which the list never shows', async () => {
    const t = setup()
    await t.service.forgetAll()
    expect(t.id.deleteOwnProfile).toHaveBeenCalledOnce()
  })

  it('answers failed instead of throwing when the store breaks', async () => {
    const t = setup({
      id: {
        listProfiles: vi.fn(() => {
          throw new Error('x')
        })
      }
    })
    expect(await t.service.forgetAll()).toEqual({ ok: false, reason: 'failed' })
    expect(await t.service.profiles()).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('audit payloads', () => {
  it('hold counts only, never a name', async () => {
    const prints = { '2026-11-01-sync.md': [{ label: 'Speaker 2', windows: 2, embeddings: [vec(1), vec(2)] }] }
    const t = setup({ file: FILE, prints })
    await t.service.rename(saved({ remember: true }))
    await t.service.rename(live())
    await t.service.deleteProfile('Jane Doe')
    await t.service.forgetAll()
    expect(t.audit).toHaveBeenCalled()
    for (const [event, data] of t.audit.mock.calls as Array<[string, Record<string, unknown>]>) {
      expect(event.length).toBeLessThan(40)
      for (const value of Object.values(data)) expect(typeof value).toBe('number')
      expect(JSON.stringify(data)).not.toMatch(/Jane|Speaker|Alex/)
    }
  })
})
