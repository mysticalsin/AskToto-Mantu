import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudSpeechEvent } from '@shared/cloud-speech'
import type { OwnerSessionRef, OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import { DEFAULT_SETTINGS, IPC, type Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { app, safeStorage } from 'electron'
import { currentLiveJournalLifecycle } from '../features/meetings/live-journal-lifecycle'
import {
  liveMeetingJournalDirectory,
  liveMeetingJournalId,
  type LiveJournalKeyCustody
} from '../features/meetings/live-meeting-journal'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { resetSecretKeyCache } from '../secrets'
import type { SettingsObservation } from '../settings-observation'
import {
  bootstrapLiveMeetingJournal,
  liveMeetingJournalAllowed,
  localFinalJournalSink,
  localRetractJournalSink
} from './live-meeting-journal-wiring'

vi.mock('electron')

const STARTED_AT = Date.parse('2026-10-21T15:00:00.000Z')
const CAPTURE_ID = '11111111-1111-4111-8111-111111111111'
const OWNER = 'a'.repeat(64)
const mockGetPath = app.getPath as ReturnType<typeof vi.fn>
const observe = (settings: Partial<Settings> = {}, readable = true): SettingsObservation => ({
  settings: { ...DEFAULT_SETTINGS, ...settings },
  readable,
  epoch: 1
})

let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'metis-journal-wiring-'))
  mockGetPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
  resetSecretKeyCache()
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
})

afterEach(() => {
  resetSecretKeyCache()
  rmSync(userData, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('liveMeetingJournalAllowed', () => {
  it('is on by default once settings are readable and the speech policy is installed', () => {
    expect(DEFAULT_SETTINGS.liveMeetingJournal).toBe(true)
    expect(liveMeetingJournalAllowed(observe(), true)).toBe(true)
  })

  it('is off for the kill switch, an unreadable or absent settings snapshot, a missing policy and summary-only profiles', () => {
    expect(liveMeetingJournalAllowed(observe({ liveMeetingJournal: false }), true)).toBe(false)
    expect(liveMeetingJournalAllowed(observe({}, false), true)).toBe(false)
    expect(liveMeetingJournalAllowed(null, true)).toBe(false)
    expect(liveMeetingJournalAllowed(observe(), false)).toBe(false)
    const summaryOnly = observe({
      enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: true }
    } as Partial<Settings>)
    expect(liveMeetingJournalAllowed(summaryOnly, true)).toBe(false)
  })
})

function line(index: number): TranscriptLine {
  const text = `wiring sentence ${index} spoken aloud`
  const speech: Extract<CloudSpeechEvent, { type: 'segment' }> = {
    type: 'segment',
    captureId: CAPTURE_ID,
    captureGeneration: 1,
    sequence: index,
    segment: {
      stream: { generation: 1, track: 'system', epoch: 1 },
      engine: 'deepgram-nova3',
      index,
      revision: 1,
      final: true,
      text,
      startMs: index * 1_000,
      endMs: index * 1_000 + 900
    }
  }
  return { speaker: 'them', text, t: STARTED_AT + index, speech }
}

function wiring(options: { settings?: SettingsObservation | null; withStore?: boolean } = {}) {
  const registryBindings = new Map<number, { frameOwner: string; ownerKey: string }>()
  let handler: ((event: unknown, raw: unknown) => Promise<{ status: string }>) | undefined
  const ipcMain = {
    handle: vi.fn((channel: string, fn: unknown) => {
      expect(channel).toBe(IPC.appendMeetingJournal)
      handler = fn as typeof handler
    })
  }
  const bindings = new Map(
    options.withStore === false ? [] : [[STARTED_AT, { frameOwner: '7:3' as const, ownerKey: OWNER as string | null }]]
  )
  let onMeetingEnd: ((startedAt: number) => void) | undefined
  let onRevoked: ((ref: OwnerSessionRef, reason: OwnerSessionRevokeReason) => void) | undefined
  let onWillQuit: (() => void) | undefined
  const settings = { current: options.settings === undefined ? observe() : options.settings }
  const keys: LiveJournalKeyCustody = {
    generate: vi.fn(() => Buffer.alloc(32, 5)),
    wrap: vi.fn(() => ({ ok: true as const, wrapped: 'F:' + Buffer.alloc(40, 1).toString('base64') })),
    unwrap: vi.fn(() => ({ ok: true as const, key: Buffer.alloc(32, 5), keychainRecovery: false })),
    writeFile: vi.fn(async () => ({ ok: true as const })),
    readFile: vi.fn(async () => ({ ok: false as const, reason: 'missing' as const }))
  }
  const journal = bootstrapLiveMeetingJournal({
    ipcMain: ipcMain as unknown as Pick<IpcMain, 'handle'>,
    authorizeSender: vi.fn(() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    store: { bindingOf: (startedAt) => bindings.get(startedAt) ?? null },
    registryBindingOf: (startedAt) => registryBindings.get(startedAt) ?? null,
    ownerSession: {
      onRevoked: (cb) => {
        onRevoked = cb
        return () => undefined
      }
    },
    onMeetingEnd: (listener) => {
      onMeetingEnd = listener
      return () => undefined
    },
    readSettings: () => settings.current,
    userDataPath: () => userData,
    authGeneration: () => 1,
    audit: vi.fn(),
    auditRecovery: vi.fn(),
    currentOwnerKey: () => OWNER,
    onWillQuit: (listener) => {
      onWillQuit = listener
    },
    keys,
    policyInstalled: () => true
  })
  const invoke = (raw: unknown) =>
    handler!({ sender: { id: 1 }, senderFrame: { parent: null, url: 'app://x', processId: 7, routingId: 3 } }, raw)
  return {
    ipcMain,
    journal,
    keys,
    settings,
    bindings,
    registryBindings,
    invoke,
    endMeeting: () => onMeetingEnd?.(STARTED_AT),
    revoke: (ownerKey: string) => onRevoked?.({ ownerKey } as OwnerSessionRef, 'sign-out'),
    quit: () => onWillQuit?.()
  }
}

describe('bootstrapLiveMeetingJournal', () => {
  it('registers the write seam on construction and does no I/O until a record arrives', () => {
    const w = wiring()
    expect(w.ipcMain.handle).toHaveBeenCalledTimes(1)
    expect(readdirSync(userData)).toEqual([])
    expect(w.journal.activeMeetings()).toEqual([])
  })

  it('journals through the registered handler and ends the session when the meeting ends', async () => {
    const w = wiring()
    await expect(w.invoke({ startedAt: STARTED_AT, line: line(1) })).resolves.toEqual({ status: 'durable' })
    expect(w.journal.activeMeetings()).toEqual([STARTED_AT])
    w.endMeeting()
    await vi.waitFor(() => expect(w.journal.activeMeetings()).toEqual([]))
  })

  it('binds the launch-recovery lifecycle: purging a meeting closes its live session and removes its journal', async () => {
    const w = wiring()
    await w.invoke({ startedAt: STARTED_AT, line: line(1) })
    const directory = liveMeetingJournalDirectory(userData, liveMeetingJournalId(STARTED_AT, OWNER))
    expect(existsSync(directory)).toBe(true)
    const lifecycle = currentLiveJournalLifecycle()
    expect(lifecycle).not.toBeNull()
    await lifecycle!.purge(STARTED_AT)
    expect(w.journal.activeMeetings()).toEqual([])
    expect(existsSync(directory)).toBe(false)
  })

  it('hands launch recovery no merge hooks while the kill switch is off, but still purges', async () => {
    const w = wiring({ settings: observe({ liveMeetingJournal: false }) })
    expect(currentLiveJournalLifecycle()!.draftHooks()).toBeNull()
    await expect(currentLiveJournalLifecycle()!.purge(STARTED_AT)).resolves.toBeUndefined()
    expect(w.journal.activeJournalIds()).toEqual([])
  })

  it('ends only the revoked owner on owner-session revocation', async () => {
    const w = wiring()
    await w.invoke({ startedAt: STARTED_AT, line: line(1) })
    w.revoke('b'.repeat(64))
    expect(w.journal.activeMeetings()).toEqual([STARTED_AT])
    w.revoke(OWNER)
    await vi.waitFor(() => expect(w.journal.activeMeetings()).toEqual([]))
  })

  it('disposes every session at will-quit', async () => {
    const w = wiring()
    await w.invoke({ startedAt: STARTED_AT, line: line(1) })
    w.quit()
    await vi.waitFor(() => expect(w.journal.activeMeetings()).toEqual([]))
  })

  it('does no journal I/O at all with the kill switch off, and refuses through the same handler', async () => {
    const w = wiring({ settings: observe({ liveMeetingJournal: false }) })
    await expect(w.invoke({ startedAt: STARTED_AT, line: line(1) })).resolves.toEqual({ status: 'refused' })
    expect(readdirSync(userData)).toEqual([])
    for (const fn of Object.values(w.keys)) expect(fn).not.toHaveBeenCalled()
  })

  it.each([
    'discarded',
    'finalized'
  ] as const)('never journals a meeting again once it was %s, while the transcription still delivers lines', async (state) => {
    const w = wiring({ withStore: false })
    w.registryBindings.set(STARTED_AT, { frameOwner: '7:3', ownerKey: OWNER })
    const late = (index: number) => ({
      startedAt: STARTED_AT,
      frameOwner: '7:3',
      utteranceId: `local:${STARTED_AT + index}`,
      line: { speaker: 'them' as const, text: `heard sentence ${index}`, t: STARTED_AT + index }
    })
    await w.journal.appendLocal(late(1))
    const lifecycle = currentLiveJournalLifecycle()!
    await lifecycle.end(STARTED_AT, state)
    await lifecycle.purge(STARTED_AT)

    await expect(w.journal.appendLocal(late(2))).resolves.toEqual({ status: 'refused', reason: 'STALE_OWNER' })
    expect(existsSync(liveMeetingJournalDirectory(userData, liveMeetingJournalId(STARTED_AT, OWNER)))).toBe(false)
  })

  it('keeps journaling a meeting whose draft was only kept (its session closes, the journal is not ended)', async () => {
    const w = wiring()
    await w.invoke({ startedAt: STARTED_AT, line: line(1) })
    w.endMeeting()
    await vi.waitFor(() => expect(w.journal.activeMeetings()).toEqual([]))
    vi.mocked(w.keys.readFile).mockResolvedValue({ ok: true, wrapped: 'F:stored' }) // the key file of the first open
    await expect(w.invoke({ startedAt: STARTED_AT, line: line(2) })).resolves.toEqual({ status: 'durable' })
    expect(w.journal.activeMeetings()).toEqual([STARTED_AT])
  })

  describe('on-device lines (CAP-06)', () => {
    const local = (index: number) => ({
      startedAt: STARTED_AT,
      frameOwner: '7:3',
      utteranceId: `local:${STARTED_AT + index}`,
      line: { speaker: 'you' as const, text: `on device sentence ${index}`, t: STARTED_AT + index }
    })

    it('refuses NOT_OWNER with neither a store nor a registry binding', async () => {
      const w = wiring({ withStore: false })
      await expect(w.journal.appendLocal(local(1))).resolves.toEqual({ status: 'refused', reason: 'NOT_OWNER' })
      expect(readdirSync(userData)).toEqual([])
    })

    it("journals under the registry binding; owner key 'local' maps to the signed-out journal id", async () => {
      const w = wiring({ withStore: false })
      w.registryBindings.set(STARTED_AT, { frameOwner: '7:3', ownerKey: 'local' })
      await expect(w.journal.appendLocal(local(1))).resolves.toEqual({ status: 'durable', duplicate: false })
      expect(w.journal.activeJournalIds()).toEqual([liveMeetingJournalId(STARTED_AT, null)])
      expect(existsSync(liveMeetingJournalDirectory(userData, liveMeetingJournalId(STARTED_AT, null)))).toBe(true)
    })

    it('keeps a real registry owner key as it is', async () => {
      const w = wiring({ withStore: false })
      w.registryBindings.set(STARTED_AT, { frameOwner: '7:3', ownerKey: OWNER })
      await w.journal.appendLocal(local(1))
      expect(w.journal.activeJournalIds()).toEqual([liveMeetingJournalId(STARTED_AT, OWNER)])
    })

    it('prefers the store binding when both exist', async () => {
      const w = wiring()
      w.registryBindings.set(STARTED_AT, { frameOwner: '7:3', ownerKey: 'local' })
      await expect(w.journal.appendLocal(local(1))).resolves.toEqual({ status: 'durable', duplicate: false })
      expect(w.journal.activeJournalIds()).toEqual([liveMeetingJournalId(STARTED_AT, OWNER)])
    })
  })

  it('forwards a registry local final to appendLocal, resolving the journal lazily', () => {
    const appendLocal = vi.fn(async () => ({ status: 'durable' as const, duplicate: false }))
    let journal: { appendLocal: typeof appendLocal } | null = null
    const sink = localFinalJournalSink(() => journal as never)
    const frame = { processId: 7, routingId: 3 }
    const final = {
      ownerKey: OWNER,
      utteranceId: 'local:5',
      line: { t: STARTED_AT + 5, speaker: 'you' as const, text: 'hello there', name: 'Ana', lang: 'en' }
    }
    expect(() => sink(frame, STARTED_AT, final)).not.toThrow() // journal not built yet
    journal = { appendLocal }
    sink(frame, STARTED_AT, final)
    expect(appendLocal).toHaveBeenCalledWith({
      startedAt: STARTED_AT,
      frameOwner: '7:3',
      utteranceId: 'local:5',
      line: { t: STARTED_AT + 5, speaker: 'you', text: 'hello there', name: 'Ana', lang: 'en' }
    })
  })

  it('forwards a registry local retraction to retractLocal, resolving the journal lazily', () => {
    const retractLocal = vi.fn(async () => ({ status: 'durable' as const, duplicate: false }))
    let journal: { retractLocal: typeof retractLocal } | null = null
    const sink = localRetractJournalSink(() => journal as never)
    const frame = { processId: 7, routingId: 3 }
    const retracted = { utteranceId: 'local:5', line: { t: STARTED_AT + 5, speaker: 'you' as const, text: 'echo' } }
    expect(() => sink(frame, STARTED_AT, retracted)).not.toThrow() // journal not built yet
    journal = { retractLocal }
    sink(frame, STARTED_AT, retracted)
    expect(retractLocal).toHaveBeenCalledWith({
      startedAt: STARTED_AT,
      frameOwner: '7:3',
      utteranceId: 'local:5',
      line: { t: STARTED_AT + 5, speaker: 'you', text: 'echo' }
    })
  })

  it('follows the switch live: turning it off mid-meeting stops further writes', async () => {
    const w = wiring()
    await expect(w.invoke({ startedAt: STARTED_AT, line: line(1) })).resolves.toEqual({ status: 'durable' })
    w.settings.current = observe({ liveMeetingJournal: false })
    await expect(w.invoke({ startedAt: STARTED_AT, line: line(2) })).resolves.toEqual({ status: 'refused' })
    expect(w.journal.activeMeetings()).toEqual([])
  })
})
