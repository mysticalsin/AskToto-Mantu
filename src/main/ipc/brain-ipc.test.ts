import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, type Settings } from '@shared/ipc'
import { BRAIN_STRUCTURE_IPC } from '@shared/brain-structure'

const settings = { asrCorrections: [] } as unknown as Settings

const mocks = vi.hoisted(() => ({
  auditLog: vi.fn(),
  markBrainChanged: vi.fn(async () => {}),
  setDealOutcome: vi.fn(async (..._args: unknown[]) => true as unknown),
  setDealDecision: vi.fn(async (..._args: unknown[]) => ({}) as unknown),
  readDeal: vi.fn(() => ({ meetings: [{ file: 'm1.md' }, { file: 'm2.md' }] }) as unknown),
  readAliasMap: vi.fn(() => ({})),
  resolveEntitySlug: vi.fn((_aliases: unknown, _kind: string, slug: string) => `resolved-${slug}`),
  startRebuild: vi.fn(async () => ({ queued: 3 }) as { queued: number; error?: string }),
  startIntelligencePass: vi.fn(() => ({ started: true })),
  runIntelligenceIndex: vi.fn(async () => ({ ran: true, queued: 1, recapped: 0 })),
  readBrainDashboard: vi.fn(async () => ({ dashboard: true })),
  withDashboardExtras: vi.fn(async (_s: unknown, brain: object) => ({ ...brain, extras: true })),
  loadBrainEntityDisplayNames: vi.fn(async () => ({ names: ['Ada'] })),
  openIntelligenceWindow: vi.fn(() => ({ ok: true }) as { ok: boolean; error?: string }),
  requestBackfill: vi.fn(async () => ({ queued: 0, deferred: 0 })),
  computeAttention: vi.fn(async () => [] as unknown[]),
  listPreservedBrainIndexes: vi.fn(() => []),
  currentBrainIndexIsReadable: vi.fn(() => false),
  deletePreservedBrainIndex: vi.fn(() => ({ ok: true })),
  clearJournalCorruptionLock: vi.fn(() => true),
  readFieldProvenance: vi.fn(() => undefined as { state: string; value: unknown } | undefined),
  updateEntityField: vi.fn(async () => ({ ok: true }) as { ok: boolean; error?: string }),
  publishEntity: vi.fn(async () => {}),
  publishRenamed: vi.fn(async () => {}),
  publishRecords: vi.fn(async () => {}),
  followRecords: vi.fn(async (..._args: unknown[]) => 0),
  dismissEntityField: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as { ok: boolean; error?: string })
}))

vi.mock('./call-type-ipc', () => ({ registerCallTypeIpc: vi.fn() }))
vi.mock('./brain-governance-ipc', () => ({ registerBrainGovernanceIpc: vi.fn() }))
vi.mock('./brain-governance-live', () => ({ forgetPersonWithReceipt: vi.fn() }))
vi.mock('../brain/brain-governance', () => ({ startBrainGovernance: vi.fn() }))
vi.mock('../brain/second-pass-port', () => ({ liveSecondPassDeps: {}, setSecondPassSettings: vi.fn() }))
vi.mock('../brain/call-type-port', () => ({ liveCallTypePort: {} }))
vi.mock('../store', () => ({ getSettings: () => settings, setSettings: vi.fn() }))
vi.mock('../logger', () => ({
  auditLog: mocks.auditLog,
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), error: vi.fn(), info: vi.fn() }
}))
vi.mock('../brain/ingest', () => ({
  markBrainChanged: mocks.markBrainChanged,
  requestBackfill: mocks.requestBackfill,
  brainBackfillProgress: vi.fn(),
  brainLiveIngestProgress: vi.fn(),
  ingestFailureCounts: vi.fn(),
  ingestFailureDetails: vi.fn(),
  isPendingIngestRecord: vi.fn(),
  settleCommitment: vi.fn(),
  startRebuild: mocks.startRebuild
}))
vi.mock('../brain/intelligence-pass', () => ({ startIntelligencePass: mocks.startIntelligencePass }))
vi.mock('../brain/corrections', () => ({
  renameEntity: vi.fn(),
  mergeEntities: vi.fn(),
  unmergeEntities: vi.fn(),
  updateEntityField: mocks.updateEntityField,
  readFieldProvenance: mocks.readFieldProvenance,
  rejectCommitment: vi.fn(),
  isJournalCorruptionBlockedAsync: vi.fn(),
  clearJournalCorruptionLock: mocks.clearJournalCorruptionLock,
  readCorrectionsJournal: vi.fn(() => []),
  readAliasMap: mocks.readAliasMap,
  resolveEntitySlug: mocks.resolveEntitySlug
}))
vi.mock('../brain/field-dismiss', () => ({ dismissEntityField: mocks.dismissEntityField }))
vi.mock('../brain/publish', () => ({ publishEntity: mocks.publishEntity, removeFromWiki: vi.fn(async () => true) }))
vi.mock('../brain/foundation/follow', () => ({
  followRecords: mocks.followRecords,
  followOnce: vi.fn(),
  removeTitlePages: vi.fn(),
  removeDatedCopies: vi.fn()
}))
vi.mock('../brain/publish-correction', () => ({
  publishRenamed: mocks.publishRenamed,
  publishRecords: mocks.publishRecords
}))
vi.mock('../brain/attention', () => ({ computeAttention: mocks.computeAttention }))
vi.mock('../intelligence', () => ({ openIntelligenceWindow: mocks.openIntelligenceWindow }))
vi.mock('../brain/store', () => ({
  loadIndexForStatus: vi.fn(),
  indexUnavailableAsync: vi.fn(),
  indexUnavailableMessage: vi.fn(),
  readPerson: vi.fn(),
  readAccount: vi.fn(),
  readDeal: mocks.readDeal,
  loadEntityDisplayNames: mocks.loadBrainEntityDisplayNames,
  loadMeetingExtraction: vi.fn(),
  listPreservedBrainIndexes: mocks.listPreservedBrainIndexes,
  currentBrainIndexIsReadable: mocks.currentBrainIndexIsReadable,
  restorePreservedBrainIndex: vi.fn(),
  deletePreservedBrainIndex: mocks.deletePreservedBrainIndex,
  setDealOutcome: mocks.setDealOutcome,
  slugify: (value: string) => value
}))
vi.mock('../brain/deal-decision-store', () => ({ setDealDecision: mocks.setDealDecision }))
vi.mock('../brain/dashboard-read', () => ({
  brainStatusCounts: vi.fn(),
  readBrainDashboard: mocks.readBrainDashboard
}))
vi.mock('../brain/intelligence-index', () => ({
  runIntelligenceIndex: mocks.runIntelligenceIndex,
  lastIndexedAtAsync: vi.fn(),
  intelligenceIndexStatusAsync: vi.fn(),
  SIGN_IN_INDEX_COPY: 'Sign in to index.'
}))
vi.mock('../brain/brain-root', () => ({ brainDir: vi.fn(() => '/tmp/mock-brain') }))
// Covered by its own tests; here only the wiring into brain:read matters.
vi.mock('../brain/alias-map-load', () => ({ loadAliasMap: async () => mocks.readAliasMap() }))
vi.mock('../brain/dashboard-extras', () => ({ withDashboardExtras: mocks.withDashboardExtras }))
vi.mock('../brain/okf-daily-organizer', () => ({
  readOkfState: vi.fn(() => ({ lastRunDate: null, lastRunAt: null, lastSummary: null }))
}))
vi.mock('../brain/okf-daily-scheduler', () => ({
  startOkfDailyScheduler: vi.fn(() => () => {}),
  triggerOkfOrganize: vi.fn(async () => ({ ok: true, ran: true, receipt: null }))
}))
vi.mock('../brain/deterministic-extraction', () => ({
  syncDeterministicMeetingsIfNoProvider: vi.fn(async () => ({ synced: 0, skipped: 0 }))
}))

import { registerBrainIpc } from './brain-ipc'
import { loadMeetingExtraction } from '../brain/store'
import { settleCommitment } from '../brain/ingest'
import {
  mergeEntities,
  readCorrectionsJournal,
  rejectCommitment,
  renameEntity,
  unmergeEntities
} from '../brain/corrections'
import { mainLog } from '../logger'

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown> | unknown

const READER_CHANNELS = [
  IPC.brainStatus,
  IPC.brainBackfill,
  IPC.brainIntelligencePass,
  'brain:okfForceOrganize',
  'brain:okfStatus',
  IPC.brainRead,
  IPC.brainFieldDecision,
  IPC.brainOpenSource,
  'brain:companyMerge',
  'brain:companyKeepApart',
  'brain:companyUndo'
]
const MAIN_WINDOW_CHANNELS = [
  IPC.brainOpenDashboard,
  IPC.brainRebuildAll,
  IPC.brainPreservedIndexesList,
  IPC.brainPreservedIndexRestore,
  IPC.brainPreservedIndexDelete,
  IPC.brainClearJournalCorruption,
  IPC.brainEntityNames,
  IPC.brainSetDealOutcome,
  IPC.brainSetDealDecision,
  IPC.brainEntityRename,
  IPC.brainEntityMerge,
  IPC.brainEntityUnmerge,
  IPC.brainEntityUpdateField,
  IPC.brainCommitmentReject,
  IPC.brainMeetingExtraction,
  IPC.brainAttention,
  IPC.brainCommitmentSettle,
  BRAIN_STRUCTURE_IPC
]

function setup(
  overrides: {
    requireAuth?: () => boolean
    showMessageBox?: (options: unknown) => Promise<{ response: number }>
    now?: () => Date
  } = {}
) {
  const handlers = new Map<string, Handler>()
  const assertMainWindow = vi.fn()
  const assertBrainReader = vi.fn()
  registerBrainIpc({
    ipcMain: {
      handle: (channel: string, handler: unknown) => {
        handlers.set(channel, handler as Handler)
      }
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow,
    assertBrainReader,
    requireAuth: overrides.requireAuth ?? (() => true),
    getWindow: () => null,
    showMessageBox: overrides.showMessageBox ?? vi.fn(async () => ({ response: 0 })),
    barCollapsedMaxHeight: 160,
    ...(overrides.now ? { now: overrides.now } : {})
  })
  const handler = (channel: string): Handler => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`${channel} was not registered`)
    return found
  }
  return { handlers, handler, assertMainWindow, assertBrainReader }
}

const event = {} as IpcMainInvokeEvent

beforeEach(() => {
  vi.clearAllMocks()
})

describe('brain IPC registration', () => {
  it('registers every brain channel exactly once', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual([...READER_CHANNELS, ...MAIN_WINDOW_CHANNELS].sort())
  })

  it('gates the reader channels with assertBrainReader and nothing else', async () => {
    for (const channel of READER_CHANNELS) {
      const { handler, assertBrainReader, assertMainWindow } = setup()
      await Promise.resolve(handler(channel)(event, {})).catch(() => {})
      expect(assertBrainReader, channel).toHaveBeenCalledWith(event)
      expect(assertMainWindow, channel).not.toHaveBeenCalled()
    }
  })

  it('gates every privileged channel with assertMainWindow and nothing else', async () => {
    for (const channel of MAIN_WINDOW_CHANNELS) {
      const { handler, assertBrainReader, assertMainWindow } = setup()
      await Promise.resolve(handler(channel)(event, {})).catch(() => {})
      expect(assertMainWindow, channel).toHaveBeenCalledWith(event)
      expect(assertBrainReader, channel).not.toHaveBeenCalled()
    }
  })

  it('refuses a rejected sender before checking sign-in or touching the brain', async () => {
    const requireAuth = vi.fn(() => true)
    const { handler, assertMainWindow } = setup({ requireAuth })
    assertMainWindow.mockImplementation(() => {
      throw new Error('IPC denied: sender is not the main window')
    })
    await expect(
      Promise.resolve().then(() => handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'a', outcome: 'won' }))
    ).rejects.toThrow('IPC denied')
    await expect(Promise.resolve().then(() => handler(IPC.brainRebuildAll)(event))).rejects.toThrow('IPC denied')
    expect(requireAuth).not.toHaveBeenCalled()
    expect(mocks.setDealOutcome).not.toHaveBeenCalled()
    expect(mocks.startRebuild).not.toHaveBeenCalled()
  })
})

describe('brain IPC auth gates', () => {
  it('returns the sign-in answers when signed out', async () => {
    const { handler } = setup({ requireAuth: () => false })
    expect(await handler(IPC.brainBackfill)(event)).toEqual({ ran: false, queued: 0, error: 'Sign in to index.' })
    expect(await handler(IPC.brainPreservedIndexesList)(event)).toEqual({ copies: [] })
    expect(await handler(IPC.brainEntityNames)(event)).toEqual({ names: [] })
    expect(await handler(IPC.brainAttention)(event)).toEqual({ items: [] })
    expect(await handler(IPC.brainMeetingExtraction)(event, {})).toBeNull()
    expect(await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'a', outcome: 'won' })).toEqual({
      ok: false,
      error: 'Sign in with your Mantu account first.'
    })
    expect(() => handler(IPC.brainIntelligencePass)(event)).toThrow('Not signed in.')
    await expect(Promise.resolve(handler(IPC.brainRead)(event))).rejects.toThrow('Not signed in.')
    expect(mocks.runIntelligenceIndex).not.toHaveBeenCalled()
    expect(mocks.setDealOutcome).not.toHaveBeenCalled()
  })
})

describe('brain IPC behaviour kept from the entry point', () => {
  it('adds the unread meetings and company suggestions to what brain:read returns', async () => {
    const { handler } = setup()
    expect(await handler(IPC.brainRead)(event)).toEqual({ dashboard: true, extras: true })
    expect(mocks.withDashboardExtras).toHaveBeenCalledWith(settings, { dashboard: true })
  })

  it('resolves the deal through the alias map and audits a recorded outcome', async () => {
    const { handler } = setup()
    const result = await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'Big Deal', outcome: 'won' })
    expect(result).toEqual({ ok: true })
    expect(mocks.setDealOutcome).toHaveBeenCalledWith(settings, 'resolved-Big Deal', 'won', expect.any(Function))
    expect(mocks.markBrainChanged).toHaveBeenCalledWith(settings)
    expect(mocks.auditLog).toHaveBeenCalledWith('brain.deal.outcome', { outcome: 'won' })
  })

  it('passes a deal-key resolver so decisions of merged deals are cleared with the target', async () => {
    const { handler } = setup()
    await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'Big Deal', outcome: 'won' })
    const resolve = mocks.setDealOutcome.mock.calls[0]?.[3] as (key: string) => string
    expect(resolve('old-key')).toBe('resolved-old-key')
  })

  it('returns a friendly error, never a rejection or a raw path, when the outcome cannot be saved', async () => {
    const { handler } = setup()
    mocks.setDealOutcome.mockRejectedValueOnce(
      new Error("EACCES: permission denied, open '/Users/x/Acme/.brain/a.json'")
    )
    const result = await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'Big Deal', outcome: 'won' })
    expect(result).toEqual({ ok: false, error: 'Could not save the outcome. Try again.' })
    expect(mocks.markBrainChanged).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(mainLog.warn).mock.calls)).not.toContain('/Users/x')
  })

  describe('brain:setDealDecision', () => {
    const NOW = new Date(2026, 10, 5, 12, 0) // local 2026-11-05
    const decision = {
      result: 'lost',
      decided_on: '2026-11-04',
      reason_category: 'price',
      reason: 'Priced out.',
      evidence: ['m1.md', 'not-this-deals-meeting.md']
    }
    const save = (raw: unknown, overrides: Parameters<typeof setup>[0] = {}) =>
      setup({ now: () => NOW, ...overrides }).handler(IPC.brainSetDealDecision)(event, raw)

    it('stamps `at` in main and ignores one sent by the renderer', async () => {
      const result = await save({ dealSlug: 'Big Deal', decision: { ...decision, at: '1999-01-01T00:00:00.000Z' } })
      expect(result).toEqual({ ok: true })
      const saved = mocks.setDealDecision.mock.calls[0]?.[2] as { at: string }
      expect(saved.at).toBe(NOW.toISOString())
      expect(mocks.markBrainChanged).toHaveBeenCalledWith(settings)
      expect(mocks.auditLog).toHaveBeenCalledWith('brain.deal.decision', { result: 'lost', category: 'price' })
    })

    it('returns the sign-in error and writes nothing when signed out', async () => {
      expect(await save({ dealSlug: 'Big Deal', decision }, { requireAuth: () => false })).toEqual({
        ok: false,
        error: 'Sign in with your Mantu account first.'
      })
      expect(mocks.setDealDecision).not.toHaveBeenCalled()
    })

    it('resolves the deal display name through the alias map', async () => {
      await save({ dealSlug: 'Big Deal', decision })
      expect(mocks.setDealDecision).toHaveBeenCalledWith(
        settings,
        'resolved-Big Deal',
        expect.anything(),
        expect.any(Function)
      )
      expect(mocks.readDeal).toHaveBeenCalledWith(settings, 'resolved-Big Deal')
    })

    it("keeps only the deal's own meetings as evidence", async () => {
      await save({ dealSlug: 'Big Deal', decision })
      expect((mocks.setDealDecision.mock.calls[0]?.[2] as { evidence: string[] }).evidence).toEqual(['m1.md'])
    })

    it('clears a decision with null', async () => {
      expect(await save({ dealSlug: 'Big Deal', decision: null })).toEqual({ ok: true })
      expect(mocks.setDealDecision).toHaveBeenCalledWith(settings, 'resolved-Big Deal', null, expect.any(Function))
      expect(mocks.auditLog).toHaveBeenCalledWith('brain.deal.decision', { cleared: true })
    })

    it('rejects a decided date after tomorrow, and accepts tomorrow', async () => {
      expect(await save({ dealSlug: 'Big Deal', decision: { ...decision, decided_on: '2026-11-07' } })).toEqual({
        ok: false,
        error: 'The decided date cannot be in the future.'
      })
      expect(mocks.setDealDecision).not.toHaveBeenCalled()
      expect(await save({ dealSlug: 'Big Deal', decision: { ...decision, decided_on: '2026-11-06' } })).toEqual({
        ok: true
      })
    })

    it('reports an unknown deal without saving', async () => {
      mocks.readDeal.mockReturnValueOnce(null)
      expect(await save({ dealSlug: 'Big Deal', decision })).toEqual({ ok: false, error: 'Deal not found.' })
      expect(mocks.setDealDecision).not.toHaveBeenCalled()
    })

    it('turns a store error into a fixed friendly error with no filesystem path', async () => {
      mocks.setDealDecision.mockRejectedValueOnce(new Error("ENOENT: no such file, open '/Users/x/Acme/.brain/a.json'"))
      expect(await save({ dealSlug: 'Big Deal', decision })).toEqual({
        ok: false,
        error: 'Could not save the decision. Try again.'
      })
      expect(mocks.markBrainChanged).not.toHaveBeenCalled()
      expect(JSON.stringify(vi.mocked(mainLog.warn).mock.calls)).not.toContain('/Users/x')
    })

    it('passes a deal-key resolver to the store', async () => {
      await save({ dealSlug: 'Big Deal', decision: null })
      const resolve = mocks.setDealDecision.mock.calls[0]?.[3] as (key: string) => string
      expect(resolve('old-key')).toBe('resolved-old-key')
    })
  })

  it('reports invalid deal outcome input without writing', async () => {
    const { handler } = setup()
    const result = (await handler(IPC.brainSetDealOutcome)(event, { dealSlug: '', outcome: 'maybe' })) as {
      ok: boolean
    }
    expect(result.ok).toBe(false)
    expect(mocks.setDealOutcome).not.toHaveBeenCalled()
  })

  it('audits a user rebuild and an aborted rebuild separately', async () => {
    const { handler } = setup()
    await handler(IPC.brainRebuildAll)(event)
    expect(mocks.auditLog).toHaveBeenCalledWith('brain.backfill.start', { queued: 3, rebuild: true })
    mocks.startRebuild.mockResolvedValueOnce({ queued: 0, error: 'blocked' })
    expect(await handler(IPC.brainRebuildAll)(event)).toEqual({ queued: 0, error: 'blocked' })
    expect(mocks.auditLog).toHaveBeenCalledWith('brain.rebuild.aborted', {})
  })

  it('does not delete a preserved index copy unless the user confirms', async () => {
    const { handler } = setup({ showMessageBox: async () => ({ response: 1 }) })
    expect(await handler(IPC.brainPreservedIndexDelete)(event, { id: 'copy-1' })).toEqual({
      ok: false,
      error: 'cancelled'
    })
    expect(mocks.deletePreservedBrainIndex).not.toHaveBeenCalled()
  })

  it('deletes a confirmed preserved index copy and audits it', async () => {
    const { handler } = setup()
    expect(await handler(IPC.brainPreservedIndexDelete)(event, { id: 'copy-1' })).toEqual({ ok: true })
    expect(mocks.deletePreservedBrainIndex).toHaveBeenCalledWith(settings, 'copy-1')
    expect(mocks.auditLog).toHaveBeenCalledWith('brain.index.preserved_delete', { ok: true, error: undefined })
  })

  it('clear corruption lock asks first and cancel keeps the lock', async () => {
    const showMessageBox = vi.fn(async () => ({ response: 1 }))
    const { handler } = setup({ showMessageBox })
    expect(await handler(IPC.brainClearJournalCorruption)(event)).toEqual({ ok: false, error: 'cancelled' })
    expect(mocks.clearJournalCorruptionLock).not.toHaveBeenCalled()
    expect(showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Resume corrections',
        message: 'Start a new corrections history?',
        buttons: ['Resume Corrections', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      })
    )
  })

  it('clears the corruption lock once the user confirms', async () => {
    const { handler } = setup()
    expect(await handler(IPC.brainClearJournalCorruption)(event)).toEqual({ ok: true, cleared: true })
    expect(mocks.clearJournalCorruptionLock).toHaveBeenCalledWith(settings)
    expect(mocks.auditLog).toHaveBeenCalledWith('brain.corrections.lock_cleared', { cleared: true })
  })

  it('rebuildAll asks first and Cancel purges nothing', async () => {
    const showMessageBox = vi.fn(async () => ({ response: 1 }))
    const { handler } = setup({ showMessageBox })
    expect(await handler(IPC.brainRebuildAll)(event)).toEqual({ queued: 0, error: 'cancelled' })
    expect(mocks.startRebuild).not.toHaveBeenCalled()
    expect(mocks.auditLog).not.toHaveBeenCalled()
    expect(showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Rebuild Mantu Intelligence?',
        detail:
          'Métis deletes the derived knowledge and extracts it again from your meetings. Your corrections are kept.',
        buttons: ['Rebuild', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      })
    )
  })

  it('rebuildAll starts only after the person confirms', async () => {
    const showMessageBox = vi.fn(async () => ({ response: 0 }))
    const { handler } = setup({ showMessageBox })
    await handler(IPC.brainRebuildAll)(event)
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(mocks.startRebuild).toHaveBeenCalledTimes(1)
  })

  it('accept refuses when the value changed since it was reviewed', async () => {
    mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
    const { handler } = setup()
    const payload = { entityKind: 'deal', entityId: 'acme', field: 'stage', decision: 'accept' }

    // The reviewed value no longer matches the stored one: refused before anything is written.
    expect(await handler(IPC.brainFieldDecision)(event, { ...payload, expectedValue: 'discovery' })).toEqual({
      ok: false,
      error: 'This value changed. Review it again.'
    })
    expect(mocks.updateEntityField).not.toHaveBeenCalled()

    // The value matches here but changes before the write: the in-lock check refuses and nothing is audited.
    mocks.updateEntityField.mockResolvedValueOnce({ ok: false, error: 'This value changed. Review it again.' })
    expect(await handler(IPC.brainFieldDecision)(event, { ...payload, expectedValue: 'proposal' })).toEqual({
      ok: false,
      error: 'This value changed. Review it again.'
    })
    expect(mocks.updateEntityField).toHaveBeenCalledWith(
      settings,
      { kind: 'deal', id: 'resolved-acme', field: 'stage', value: 'proposal' },
      { expectedValue: 'proposal' }
    )
    expect(mocks.auditLog).not.toHaveBeenCalledWith('brain.entity.field_decision', expect.anything())
  })

  describe('dismiss a suggested field value (FRI-02)', () => {
    const dismiss = { entityKind: 'deal', entityId: 'acme', field: 'stage', decision: 'dismiss' }

    it('dismisses the reviewed value, bumps the brain, publishes, and audits without the value', async () => {
      mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
      const { handler } = setup()
      expect(await handler(IPC.brainFieldDecision)(event, { ...dismiss, expectedValue: 'proposal' })).toEqual({
        ok: true
      })
      expect(mocks.dismissEntityField).toHaveBeenCalledWith(
        settings,
        { kind: 'deal', id: 'resolved-acme', field: 'stage' },
        'proposal'
      )
      expect(mocks.markBrainChanged).toHaveBeenCalledTimes(1)
      expect(mocks.publishEntity).toHaveBeenCalledWith(settings, 'deal', 'resolved-acme')
      expect(mocks.auditLog).toHaveBeenCalledWith('brain.entity.field_decision', {
        kind: 'deal',
        field: 'stage',
        decision: 'dismiss'
      })
      expect(JSON.stringify(mocks.auditLog.mock.calls)).not.toContain('proposal')
    })

    it('dismiss with no reviewed value dismisses the value it just read', async () => {
      mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
      const { handler } = setup()
      await handler(IPC.brainFieldDecision)(event, dismiss)
      expect(mocks.dismissEntityField).toHaveBeenCalledWith(
        settings,
        { kind: 'deal', id: 'resolved-acme', field: 'stage' },
        'proposal'
      )
    })

    it('a refused dismissal writes nothing else and is not audited', async () => {
      mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
      mocks.dismissEntityField.mockResolvedValueOnce({ ok: false, error: 'This value changed. Review it again.' })
      const { handler } = setup()
      expect(await handler(IPC.brainFieldDecision)(event, { ...dismiss, expectedValue: 'old' })).toEqual({
        ok: false,
        error: 'This value changed. Review it again.'
      })
      expect(mocks.markBrainChanged).not.toHaveBeenCalled()
      expect(mocks.publishEntity).not.toHaveBeenCalled()
      expect(mocks.auditLog).not.toHaveBeenCalled()
    })

    it('says so when the field has no suggestion', async () => {
      mocks.readFieldProvenance.mockReturnValue(undefined)
      const { handler } = setup()
      const r = (await handler(IPC.brainFieldDecision)(event, dismiss)) as { ok: boolean; error?: string }
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/no pending suggestion/)
      expect(mocks.dismissEntityField).not.toHaveBeenCalled()
    })

    it('refuses Accept on a dismissed suggestion', async () => {
      mocks.readFieldProvenance.mockReturnValue({
        state: 'extracted',
        value: 'proposal',
        suppressed: true,
        dismissed: ['fp1:0123456789abcdef01234567']
      } as never)
      const { handler } = setup()
      const r = (await handler(IPC.brainFieldDecision)(event, { ...dismiss, decision: 'accept' })) as { ok: boolean }
      expect(r.ok).toBe(false)
      expect(mocks.updateEntityField).not.toHaveBeenCalled()
    })

    it('a rejected sender or a signed-out user never reaches the dismissal', async () => {
      mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
      const denied = setup()
      denied.assertBrainReader.mockImplementation(() => {
        throw new Error('IPC denied: not main frame')
      })
      await expect(
        Promise.resolve().then(() => denied.handler(IPC.brainFieldDecision)(event, dismiss))
      ).rejects.toThrow('IPC denied: not main frame')
      const signedOut = setup({ requireAuth: () => false })
      expect(await signedOut.handler(IPC.brainFieldDecision)(event, dismiss)).toMatchObject({ ok: false })
      expect(mocks.dismissEntityField).not.toHaveBeenCalled()
    })
  })

  it('accept with no reviewed value pins the value it just read, still guarded inside the lock', async () => {
    mocks.readFieldProvenance.mockReturnValue({ state: 'extracted', value: 'proposal' })
    const { handler } = setup()
    const result = await handler(IPC.brainFieldDecision)(event, {
      entityKind: 'deal',
      entityId: 'acme',
      field: 'stage',
      decision: 'accept'
    })
    expect(result).toEqual({ ok: true })
    expect(mocks.updateEntityField).toHaveBeenCalledWith(
      settings,
      { kind: 'deal', id: 'resolved-acme', field: 'stage', value: 'proposal' },
      { expectedValue: 'proposal' }
    )
  })

  it('brain attention is answered from the async feed', async () => {
    mocks.computeAttention.mockResolvedValueOnce([{ kind: 'lint', id: 'x', label: 'X', detail: 'd' }] as never)
    const { handler } = setup()
    expect(await handler(IPC.brainAttention)(event)).toEqual({
      items: [{ kind: 'lint', id: 'x', label: 'X', detail: 'd' }]
    })
  })

  it('opens the dashboard with no avoid rectangle when the overlay is gone', async () => {
    const { handler } = setup()
    await handler(IPC.brainOpenDashboard)(event)
    expect(mocks.openIntelligenceWindow).toHaveBeenCalledWith(undefined)
  })

  it('does not trigger background backfill when opening the dashboard fails', async () => {
    mocks.openIntelligenceWindow.mockReturnValueOnce({ ok: false, error: 'Mantu Intelligence is missing' })
    const { handler } = setup()
    const result = await handler(IPC.brainOpenDashboard)(event)
    expect(result).toEqual({ ok: false, error: 'Mantu Intelligence is missing' })
    expect(mocks.requestBackfill).not.toHaveBeenCalled()
  })
})

describe('brain IPC: published pages follow a correction', () => {
  const published = (): unknown[] => (mocks.publishRecords.mock.calls as unknown[][]).map((c) => c[1])

  it('publishes the deal page after an outcome and after a decision', async () => {
    const { handler } = setup()
    await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'acme', outcome: 'won' })
    await handler(IPC.brainSetDealDecision)(event, { dealSlug: 'globex', decision: null })
    expect(published()).toEqual([[['deal', 'resolved-acme']], [['deal', 'resolved-globex']]])
  })

  it('publishes the person and deal pages after a rejected promise', async () => {
    vi.mocked(rejectCommitment).mockResolvedValueOnce({ ok: true })
    const { handler } = setup()
    await handler(IPC.brainCommitmentReject)(event, { personSlug: 'quentin-vale', dealSlug: 'acme', text: 'send it' })
    expect(published()).toEqual([
      [
        ['person', 'quentin-vale'],
        ['deal', 'acme']
      ]
    ])
  })

  it('publishes the deal and the changed people after a settle, and keeps their ids from the renderer', async () => {
    vi.mocked(settleCommitment).mockResolvedValueOnce({ ok: true, people: ['quentin-vale'] })
    const { handler } = setup()
    const answer = await handler(IPC.brainCommitmentSettle)(event, { deal: 'acme', text: 'send it', status: 'kept' })
    expect(answer).toEqual({ ok: true })
    expect(published()).toEqual([
      [
        ['deal', 'resolved-acme'],
        ['person', 'quentin-vale']
      ]
    ])
    expect(mocks.followRecords.mock.calls).toEqual([
      ['/tmp/mock-brain', { write: false, changed: ['deal:resolved-acme', 'person:quentin-vale'] }]
    ])
  })

  it('publishes around the records after a rename, a merge and an unmerge', async () => {
    vi.mocked(renameEntity).mockResolvedValueOnce({ ok: true })
    vi.mocked(mergeEntities).mockResolvedValueOnce({ ok: true, seq: 1 })
    vi.mocked(unmergeEntities).mockResolvedValueOnce({ ok: true })
    vi.mocked(readCorrectionsJournal).mockReturnValueOnce([
      { seq: 1, kind: 'entity_merge', payload: { kind: 'person', fromId: 'q-vale', intoId: 'quentin-vale' } }
    ] as unknown as ReturnType<typeof readCorrectionsJournal>)
    const { handler } = setup()
    await handler(IPC.brainEntityRename)(event, { kind: 'account', id: 'acme', newName: 'Borealis' })
    await handler(IPC.brainEntityMerge)(event, { kind: 'person', fromId: 'q-vale', intoId: 'quentin-vale' })
    await handler(IPC.brainEntityUnmerge)(event, { targetSeq: 1 })
    expect(mocks.publishRenamed.mock.calls).toEqual([
      [settings, 'account', ['acme']],
      [settings, 'person', ['quentin-vale', 'q-vale']],
      [settings, 'person', ['q-vale', 'quentin-vale']]
    ])
    // A name also stands on other records' readable pages, so every one of them follows.
    const every = ['/tmp/mock-brain', { write: false }]
    expect(mocks.followRecords.mock.calls).toEqual([every, every, every])
  })

  it('still reports a saved change when its page cannot be written', async () => {
    mocks.publishRecords.mockRejectedValueOnce(new Error('disk'))
    const { handler } = setup()
    expect(await handler(IPC.brainSetDealOutcome)(event, { dealSlug: 'acme', outcome: 'won' })).toEqual({ ok: true })
  })
})

describe('brain IPC: recruiting stays out of the sales Review strip (D4)', () => {
  it('returns no extraction for a recruiting call, and strips the receipts from a sales one', async () => {
    const { handler } = setup()
    const load = vi.mocked(loadMeetingExtraction)
    load.mockResolvedValueOnce({
      call_type: { category: 'recruiting', source: 'user', confidence: 1 },
      people: [{ name: 'Sam' }]
    } as never)
    expect(await handler(IPC.brainMeetingExtraction)(event, { file: 'iv.md' })).toBeNull()
    load.mockResolvedValueOnce({
      call_type: { category: 'sales', source: 'mode', confidence: 0.9 },
      sourceDigest: 'd',
      sourceRootId: 'r',
      title24: 'Demo'
    } as never)
    expect(await handler(IPC.brainMeetingExtraction)(event, { file: 'deal.md' })).toEqual({
      call_type: { category: 'sales', source: 'mode', confidence: 0.9 },
      title24: 'Demo'
    })
  })
})
