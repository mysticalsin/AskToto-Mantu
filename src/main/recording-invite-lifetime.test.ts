import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  setAuditActor: vi.fn()
}))
vi.mock('./auth', () => ({ authSessionGeneration: () => 1, authStatus: () => ({}) }))
vi.mock('./credential-cleanup', () => ({ runCredentialCleanup: async () => ({ failed: 0 }) }))
vi.mock('./credential-clearers', () => ({ productionClearers: () => ({}), disconnectProvider: vi.fn() }))
vi.mock('./credential-account-switch', () => ({
  ownerRecordStore: () => ({ read: () => 'first-owner', write: () => {} }),
  // A different person signed in: the account switch cleanup runs.
  reconcileSignedInOwner: async (deps: { cleanup: () => Promise<unknown> }) => void (await deps.cleanup())
}))
vi.mock('./lifecycle/owner-session-wiring', () => ({ currentOwnerSession: () => null }))

import { readModuleSource } from '../test-helpers/module-source'
import type { CalendarEventWithAttendees } from './calendar'
import { noteRecording } from './features/live-coach/recording-session'
import * as meetingState from './features/speaker-attribution/active-meeting-state'
import { refreshActiveMeetingAttendees } from './features/speaker-attribution/meeting-attendees-context'
import { credentialLifecycle } from './lifecycle/credential-lifecycle-wiring'
import { pinRecordingInvite, recordingInvite } from './recording-invite'
import { applyLocalSpeakerNameResolution, refineLiveSavedSpeakersWithPyAnnote } from './speaker-post-stop-refine'

const MIN = 60_000
const T0 = Date.parse('2026-11-30T09:00:00Z')

function record(startedAt: number, person: string, events?: Promise<CalendarEventWithAttendees[]>) {
  noteRecording(true, startedAt, startedAt)
  return refreshActiveMeetingAttendees({
    now: () => startedAt,
    force: true,
    readAuth: () => ({}),
    readProfileName: () => 'Quinn Host',
    readBrainNames: async () => [],
    fetchCalendarEvents: async () =>
      events ?? [
        {
          subject: `Call with ${person}`,
          startMs: startedAt,
          endMs: startedAt + 30 * MIN,
          allDay: false,
          attendees: [{ name: person }]
        }
      ],
    applyScreenUserName: () => {},
    applyScreenPeople: () => {}
  })
}

afterEach(() => noteRecording(false))

describe('speaker naming after stop', () => {
  /** Runs main's own completeLiveSpeakerReceipt, with its speaker-naming dependencies, out of index.ts. */
  function completeReceipt(
    startedAt: number,
    seen: (readonly string[] | undefined)[],
    overrides: Record<string, unknown> = {}
  ): void {
    const main = readModuleSource(__dirname, './index')
    const source = ts.createSourceFile(main.path, main.text, ts.ScriptTarget.Latest, true)
    const wanted = [
      'completeLiveSpeakerReceipt',
      'speakerPostStopDeps',
      'refineLiveSavedSpeakersWithPyAnnote',
      'applyLocalSpeakerNameResolution'
    ]
    const code = source.statements
      .filter((node) => {
        if (ts.isFunctionDeclaration(node)) return wanted.includes(node.name?.text ?? '')
        return (
          ts.isVariableStatement(node) && wanted.includes(node.declarationList.declarations[0]!.name.getText(source))
        )
      })
      .map((node) => node.getText(source))
      .join('\n')
    const state = meetingState as unknown as Record<string, unknown>
    const nothing = () => undefined
    const globals: Record<string, unknown> = {
      liveSpeakerReceipts: new Map([[startedAt, { closedAt: 1, savedFile: 'a.md', key: {} }]]),
      speakerIdProcessingEnabled: () => true,
      speakerIdInstance: undefined,
      disposeSpeakerKey: nothing,
      warnSpeakerFailure: nothing,
      liveThemSpool: { takeForDiarization: () => null },
      applyLocalSpeakerNameResolutionWithDeps: async (deps: Parameters<typeof applyLocalSpeakerNameResolution>[0]) => {
        seen.push(deps.getActiveMeetingContext().attendees)
        return 0
      },
      refineLiveSavedSpeakersWithPyAnnoteWithDeps: refineLiveSavedSpeakersWithPyAnnote,
      // Whichever of these names index.ts binds, it gets the real function.
      getActiveMeetingContext: state.latestRecordingContext,
      recordingContext: state.recordingContext,
      backfillSpeakerNames: async () => ({ pending: false }),
      retryWhileTranscriptPending: nothing,
      ...Object.fromEntries(
        [
          'getSettings',
          'safeMeetingBasename',
          'getSpeakerId',
          'recallRead',
          'requireAuth',
          'authStatus',
          'updateMeetingTranscript',
          'auditLog',
          'enqueueIngest',
          'resolveMeetingsFolder',
          'releaseSpeakerEmbedding'
        ].map((name) => [name, nothing])
      ),
      ...overrides
    }
    const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    new Function(...Object.keys(globals), `${js}\nreturn completeLiveSpeakerReceipt`)(...Object.values(globals))(
      startedAt
    )
  }

  it("uses the invite of the recording being named, not the next one's", async () => {
    const first = T0
    const second = T0 + 60 * MIN
    await record(first, 'Sera Voss')
    noteRecording(false)
    await record(second, 'Orin Pell')
    const seen: (readonly string[] | undefined)[] = []
    completeReceipt(first, seen)
    expect(seen).toEqual([['Sera Voss']])
  })

  it('takes the kept audio before the session is closed, which forgets the names seen on screen', () => {
    const order: string[] = []
    completeReceipt(T0, [], {
      liveThemSpool: { takeForDiarization: () => (order.push('take'), null) },
      speakerIdInstance: { snapshotSession: () => (order.push('close'), null) }
    })
    expect(order).toEqual(['take', 'close'])
  })
})

describe('invites are forgotten with their owner', () => {
  const pin = (startedAt: number) =>
    pinRecordingInvite(startedAt, { operatorName: 'Quinn Host', attendees: ['Sera Voss'], subject: 'Acme review' })

  it('on sign-out', async () => {
    pin(1)
    credentialLifecycle.onSessionCleared()
    await credentialLifecycle.flush()
    expect(recordingInvite(1)).toBeNull()
  })

  it('on an account change', async () => {
    pin(2)
    await credentialLifecycle.onSignedIn(() => {})
    expect(recordingInvite(2)).toBeNull()
  })

  it('and a calendar read still out at that moment does not bring one back', async () => {
    const startedAt = T0 + 24 * 60 * MIN
    let answer!: (events: CalendarEventWithAttendees[]) => void
    const read = record(startedAt, 'Sera Voss', new Promise((resolve) => (answer = resolve)))
    credentialLifecycle.onSessionCleared()
    await credentialLifecycle.flush()
    answer([{ subject: 'Acme review', startMs: startedAt, endMs: startedAt + MIN * 30, allDay: false, attendees: [] }])
    await read
    expect(recordingInvite(startedAt)).toBeNull()
  })
})
