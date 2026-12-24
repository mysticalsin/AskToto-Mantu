import { describe, expect, it, vi } from 'vitest'
import { CloudSpeechEventSchema, type CloudSpeechEvent } from '@shared/cloud-speech'
import type { OwnerSessionRef } from '@shared/contracts/owner-session'
import { SESSION_OUTPUT_KINDS } from '@shared/kernel/session-context'
import {
  CONTEXT_TRANSCRIPT_WINDOW,
  createMeetingContextRegistry,
  createMeetingScopeResolver,
  type FrameKey,
  type MeetingContextRegistryDeps,
  type MeetingScope
} from './meeting-context-registry'
import { meetingPermissions } from './wiring'
import { transcriptTailText } from './transcript-text'

const CAPTURE = '11111111-1111-4111-8111-111111111111'
const STARTED = 1_700_000_000_000
const FRAME: FrameKey = { processId: 12, routingId: 3 }
const OTHER_FRAME: FrameKey = { processId: 99, routingId: 1 }
const HEX_A = 'a'.repeat(64)
const HEX_B = 'b'.repeat(64)
const HEX_T = 'c'.repeat(64)

function ref(ownerKey = HEX_A, frame: FrameKey = FRAME): OwnerSessionRef {
  return {
    v: 1,
    ownerKey,
    tenantKey: HEX_T,
    authGeneration: 1,
    sessionId: '22222222-2222-4222-8222-222222222222',
    frameOwner: `${frame.processId}:${frame.routingId}`,
    contextRevision: 1,
    issuedAt: 1_700_000_000_000
  }
}

function segment(options: {
  sequence: number
  index: number
  text: string
  final?: boolean
  revision?: number
  track?: 'microphone' | 'system'
  epoch?: number
  generation?: number
  startMs?: number
}): CloudSpeechEvent {
  const generation = options.generation ?? 1
  return CloudSpeechEventSchema.parse({
    type: 'segment',
    captureId: CAPTURE,
    captureGeneration: generation,
    sequence: options.sequence,
    segment: {
      stream: { generation, track: options.track ?? 'system', epoch: options.epoch ?? 1 },
      engine: 'deepgram-nova3',
      index: options.index,
      revision: options.revision ?? 1,
      final: options.final ?? true,
      text: options.text,
      startMs: options.startMs ?? options.index * 1_000,
      endMs: (options.startMs ?? options.index * 1_000) + 500
    }
  })
}

interface Harness {
  registry: ReturnType<typeof createMeetingContextRegistry>
  permissions: { current: readonly string[] }
  degraded: ReturnType<typeof vi.fn>
  signedOut(): void
  owner: { current: string }
}

function harness(over: Partial<MeetingContextRegistryDeps> = {}): Harness {
  const permissions = { current: meetingPermissions(false) }
  const degraded = vi.fn()
  const owner = { current: HEX_A }
  let out = false
  const registry = createMeetingContextRegistry({
    resolveScope: (_frame, startedAt): MeetingScope | null =>
      out
        ? null
        : {
            ownerKey: owner.current,
            scope: { tenantId: HEX_T, userId: owner.current, sessionId: `meeting-${startedAt}` }
          },
    permissions: () => permissions.current,
    onDegraded: degraded,
    ...over
  })
  return { registry, permissions, degraded, signedOut: () => (out = true), owner }
}

const text = (h: Harness, frame: FrameKey = FRAME, max = 6_000): string => {
  const handle = h.registry.acquire(frame, 'conversation')
  return handle ? transcriptTailText(handle.snapshot, max) : '<none>'
}

describe('meeting context registry: delivered relay speech', () => {
  it('feeds finals into the ledger and never partials', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'half a sen', final: false }))
    expect(text(h)).toBe('<none>')
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 2, index: 1, text: 'half a sentence.' }))
    expect(text(h)).toBe('THEM: half a sentence.')
  })

  it('does not duplicate a replayed final and refuses a late event of an older stream epoch', () => {
    const h = harness()
    const first = segment({ sequence: 1, index: 1, text: 'first.', epoch: 2 })
    h.registry.ingestDelivered(FRAME, STARTED, first)
    h.registry.ingestDelivered(FRAME, STARTED, first)
    h.registry.ingestDelivered(
      FRAME,
      STARTED,
      segment({ sequence: 9, index: 4, text: 'late from epoch one.', epoch: 1 })
    )
    expect(text(h)).toBe('THEM: first.')
    expect(h.degraded).not.toHaveBeenCalled()
  })

  it('applies a corrected final revision in place of the earlier one', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'we ship on friday' }))
    h.registry.ingestDelivered(
      FRAME,
      STARTED,
      segment({ sequence: 2, index: 1, text: 'we ship on Monday', revision: 2 })
    )
    expect(text(h)).toBe('THEM: we ship on Monday')
  })

  it('labels the microphone track YOU and the system track THEM, in time order', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'hello', track: 'system' }))
    h.registry.ingestDelivered(
      FRAME,
      STARTED,
      segment({ sequence: 1, index: 2, text: 'hi there', track: 'microphone' })
    )
    expect(text(h)).toBe('THEM: hello\nYOU: hi there')
  })

  it('keeps only a bounded window of recent finals in the context', () => {
    const h = harness()
    for (let index = 1; index <= CONTEXT_TRANSCRIPT_WINDOW + 30; index += 1) {
      h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: index, index, text: `line ${index}` }))
    }
    const handle = h.registry.acquire(FRAME, 'conversation')
    expect(handle?.snapshot.transcript.segments).toHaveLength(CONTEXT_TRANSCRIPT_WINDOW)
    expect(text(h, FRAME, 100_000)).toContain(`line ${CONTEXT_TRANSCRIPT_WINDOW + 30}`)
    expect(text(h, FRAME, 100_000)).not.toContain('line 29\n')
    expect(h.degraded).not.toHaveBeenCalled()
  })

  it('reports a ledger refusal as a code only, keeps the context, and keeps serving what it holds', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'kept' }))
    // Same event id and sequence with different content collides.
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'forged' }))
    expect(h.degraded).toHaveBeenCalledWith('EVENT_ID_COLLISION')
    expect(JSON.stringify(h.degraded.mock.calls)).not.toContain('forged')
    expect(text(h)).toBe('THEM: kept')
  })
})

describe('meeting context registry: renderer-committed local lines', () => {
  it('feeds on-device lines and labels them by speaker', () => {
    const h = harness()
    expect(
      h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'a' })
    ).toBe(true)
    expect(
      h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 2_000, speaker: 'you', text: 'b' })
    ).toBe(true)
    expect(text(h)).toBe('THEM: a\nYOU: b')
  })

  it('is idempotent for a replayed line and keeps two same-millisecond lines apart', () => {
    const h = harness()
    const line = { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them' as const, text: 'once' }
    h.registry.ingestLocalLine(FRAME, line)
    h.registry.ingestLocalLine(FRAME, line)
    h.registry.ingestLocalLine(FRAME, { ...line, text: 'same millisecond, other words' })
    expect(text(h)).toBe('THEM: once\nTHEM: same millisecond, other words')
  })

  it('retracts a dropped line (operator echo) so it is never context again', () => {
    const h = harness()
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'echo of me' })
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 2_000, speaker: 'them', text: 'real' })
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(true)
    expect(text(h)).toBe('THEM: real')
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 5_000 })).toBe(false)
  })
})

describe('meeting context registry: onLocalFinal and bindingOf (CAP-06)', () => {
  it('fires once per newly accepted local final, with the frame, owner key, utterance id and line', () => {
    const onLocalFinal = vi.fn()
    const h = harness({ onLocalFinal })
    const line = { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them' as const, text: 'once', lang: 'en' }
    expect(h.registry.ingestLocalLine(FRAME, line)).toBe(true)
    expect(onLocalFinal).toHaveBeenCalledTimes(1)
    expect(onLocalFinal).toHaveBeenCalledWith(FRAME, STARTED, {
      ownerKey: HEX_A,
      utteranceId: `local:${STARTED + 1_000}`,
      line: { t: STARTED + 1_000, speaker: 'them', text: 'once', lang: 'en' }
    })
    // an exact re-send is not new
    h.registry.ingestLocalLine(FRAME, line)
    expect(onLocalFinal).toHaveBeenCalledTimes(1)
    // the same millisecond with other words is a new line with its own utterance id
    h.registry.ingestLocalLine(FRAME, { ...line, text: 'other words' })
    expect(onLocalFinal).toHaveBeenCalledTimes(2)
    expect(onLocalFinal.mock.calls[1]?.[2].utteranceId).not.toBe(onLocalFinal.mock.calls[0]?.[2].utteranceId)
  })

  it('does not fire for a wrong frame, a retraction or a delivered cloud segment', () => {
    const onLocalFinal = vi.fn()
    const h = harness({ onLocalFinal })
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'you', text: 'mine' })
    onLocalFinal.mockClear()
    h.registry.ingestLocalLine(OTHER_FRAME, { startedAt: STARTED, t: STARTED + 2_000, speaker: 'you', text: 'x' })
    h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'cloud words' }))
    expect(onLocalFinal).not.toHaveBeenCalled()
  })

  it('fires onLocalRetract once for an applied retraction with the line it removed, never for a refused one', () => {
    const onLocalRetract = vi.fn()
    const h = harness({ onLocalRetract })
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'echo of me' })
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(true)
    expect(onLocalRetract).toHaveBeenCalledTimes(1)
    expect(onLocalRetract).toHaveBeenCalledWith(FRAME, STARTED, {
      utteranceId: `local:${STARTED + 1_000}`,
      line: { t: STARTED + 1_000, speaker: 'them', text: 'echo of me' }
    })
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(false)
    expect(h.registry.retractLocalLine(OTHER_FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(false)
    expect(onLocalRetract).toHaveBeenCalledTimes(1)
  })

  it('contains a throwing onLocalRetract listener', () => {
    const h = harness({
      onLocalRetract: () => {
        throw new Error('boom')
      }
    })
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'you', text: 'ok' })
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(true)
  })

  it('contains a throwing listener', () => {
    const h = harness({
      onLocalFinal: () => {
        throw new Error('boom')
      }
    })
    expect(
      h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'you', text: 'ok' })
    ).toBe(true)
  })

  it('reports the binding while open and null after close or closeFrame', () => {
    const h = harness()
    expect(h.registry.bindingOf(STARTED)).toBeNull()
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'you', text: 'a' })
    expect(h.registry.bindingOf(STARTED)).toEqual({ frameOwner: '12:3', ownerKey: HEX_A })
    h.registry.close(STARTED)
    expect(h.registry.bindingOf(STARTED)).toBeNull()
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'you', text: 'a' })
    h.registry.closeFrame('12:3')
    expect(h.registry.bindingOf(STARTED)).toBeNull()
  })
})

describe('meeting context registry: onUtterance (G73)', () => {
  type Seen = { startedAt: number; state: string; revision: number; text: string; utteranceId: string }
  const watched = (): { seen: Seen[]; over: Partial<MeetingContextRegistryDeps> } => {
    const seen: Seen[] = []
    return {
      seen,
      over: {
        onUtterance: (_frame, startedAt, u) =>
          seen.push({ startedAt, state: u.state, revision: u.revision, text: u.text, utteranceId: u.utteranceId })
      }
    }
  }

  it('onUtterance fires for applied finals and retractions only', () => {
    const { seen, over } = watched()
    const h = harness(over)
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'bonjour' })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ startedAt: STARTED, state: 'final', revision: 1, text: 'bonjour' })
    h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({ state: 'retracted', text: '', utteranceId: seen[0].utteranceId })
  })

  it('reports a corrected delivered final as a higher revision of the same utterance', () => {
    const { seen, over } = watched()
    const h = harness(over)
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'we ship on friday' }))
    h.registry.ingestDelivered(
      FRAME,
      STARTED,
      segment({ sequence: 2, index: 1, text: 'we ship on Monday', revision: 2 })
    )
    expect(seen.map((s) => [s.revision, s.text])).toEqual([
      [1, 'we ship on friday'],
      [2, 'we ship on Monday']
    ])
    expect(seen[0].utteranceId).toBe(seen[1].utteranceId)
  })

  it('not for partials, duplicates or stale revisions', () => {
    const { seen, over } = watched()
    const h = harness(over)
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'half', final: false }))
    expect(seen).toHaveLength(0)
    const second = segment({ sequence: 3, index: 1, text: 'new text', revision: 2 })
    h.registry.ingestDelivered(FRAME, STARTED, second)
    h.registry.ingestDelivered(FRAME, STARTED, second)
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 4, index: 1, text: 'older', revision: 1 }))
    expect(seen).toHaveLength(1)
    expect(seen[0].revision).toBe(2)
  })

  it('a throwing listener never breaks ingest', () => {
    const h = harness({
      onUtterance: () => {
        throw new Error('listener bug')
      }
    })
    expect(
      h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'still here' })
    ).toBe(true)
    expect(text(h)).toBe('THEM: still here')
    expect(h.degraded).not.toHaveBeenCalled()
  })
})

describe('meeting context registry: ownership', () => {
  it('serves a meeting only to the frame that opened it', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'private' }))
    expect(text(h, OTHER_FRAME)).toBe('<none>')
    expect(
      h.registry.ingestLocalLine(OTHER_FRAME, { startedAt: STARTED, t: STARTED + 1, speaker: 'you', text: 'x' })
    ).toBe(false)
    expect(text(h)).toBe('THEM: private')
  })

  it('refuses a frame the scope resolver does not know (signed out) and holds nothing', () => {
    const h = harness()
    h.signedOut()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'nobody' }))
    expect(h.registry.acquire(FRAME, 'conversation')).toBeNull()
  })

  it('serves nothing once the signed-in owner is not the owner that opened the meeting', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'mine' }))
    h.owner.current = HEX_B
    expect(h.registry.acquire(FRAME, 'conversation')).toBeNull()
  })

  it('a new meeting ends the previous one, and its in-flight snapshots go stale', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'old meeting' }))
    const old = h.registry.acquire(FRAME, 'conversation')
    h.registry.ingestDelivered(FRAME, STARTED + 60_000, segment({ sequence: 1, index: 1, text: 'new meeting' }))
    expect(old?.check()).toEqual({ state: 'stale', code: 'SESSION_STOPPED' })
    expect(text(h)).toBe('THEM: new meeting')
  })

  it('closing a meeting (saved, discarded, owner revoked) stops its context', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'x' }))
    const handle = h.registry.acquire(FRAME, 'conversation')
    h.registry.closeFrame('12:3')
    expect(handle?.check()).toEqual({ state: 'stale', code: 'SESSION_STOPPED' })
    expect(h.registry.acquire(FRAME, 'conversation')).toBeNull()
    h.registry.ingestDelivered(FRAME, STARTED + 5, segment({ sequence: 1, index: 1, text: 'y' }))
    h.registry.close(STARTED + 5)
    expect(h.registry.acquire(FRAME, 'conversation')).toBeNull()
  })
})

describe('GATE-11: one revision reaches every output', () => {
  it('ask, suggest, screen and follow-up read the same context revision and the same transcript', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'we need a decision by friday' }))
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 9_000, speaker: 'you', text: 'agreed' })
    const handles = SESSION_OUTPUT_KINDS.map((kind) => h.registry.acquire(FRAME, kind))
    expect(handles.every((handle) => handle !== null)).toBe(true)
    const revisions = new Set(handles.map((handle) => handle!.snapshot.contextRevision))
    const generations = new Set(handles.map((handle) => handle!.snapshot.generation))
    const transcripts = new Set(handles.map((handle) => JSON.stringify(handle!.snapshot.transcript)))
    const rendered = new Set(handles.map((handle) => transcriptTailText(handle!.snapshot, 6_000)))
    expect([...revisions]).toHaveLength(1)
    expect([...generations]).toHaveLength(1)
    expect([...transcripts]).toHaveLength(1)
    expect([...rendered]).toEqual(['THEM: we need a decision by friday\nYOU: agreed'])
    expect(handles.map((handle) => handle!.snapshot.outputKind)).toEqual([...SESSION_OUTPUT_KINDS])
  })

  it('a new final advances the revision for every output at once', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'one' }))
    const before = SESSION_OUTPUT_KINDS.map((kind) => h.registry.acquire(FRAME, kind)!)
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 2, index: 2, text: 'two' }))
    const after = SESSION_OUTPUT_KINDS.map((kind) => h.registry.acquire(FRAME, kind)!)
    const revisionBefore = before[0]!.snapshot.contextRevision
    const revisionAfter = after[0]!.snapshot.contextRevision
    expect(revisionAfter).toBeGreaterThan(revisionBefore)
    expect(new Set(after.map((handle) => handle.snapshot.contextRevision))).toEqual(new Set([revisionAfter]))
    expect(new Set(before.map((handle) => handle.check().state))).toEqual(new Set(['advanced']))
    expect(new Set(after.map((handle) => handle.check().state))).toEqual(new Set(['current']))
  })

  it('an unrelated partial moves nothing: the revision only advances with usable text', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'one' }))
    const before = h.registry.acquire(FRAME, 'conversation')!
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 2, index: 2, text: 'tw', final: false }))
    expect(before.check()).toEqual({ state: 'current' })
  })
})

describe('a stale snapshot is refused', () => {
  it('a permission change (Private View on) makes snapshots taken before it stale, not merely advanced', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'x' }))
    const handle = h.registry.acquire(FRAME, 'screen')!
    expect(handle.check()).toEqual({ state: 'current' })
    h.permissions.current = meetingPermissions(true)
    expect(handle.check()).toEqual({ state: 'stale', code: 'STALE_GENERATION' })
    // A snapshot taken after the change is in force again.
    expect(h.registry.acquire(FRAME, 'screen')?.check()).toEqual({ state: 'current' })
  })

  it('a snapshot is advanced (not stale) when only the transcript moved on', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'a' }))
    const handle = h.registry.acquire(FRAME, 'manual')!
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 2, index: 2, text: 'b' }))
    expect(handle.check()).toEqual({ state: 'advanced' })
  })

  it('stopping everything (quit, sign-out) refuses every snapshot still in flight', () => {
    const h = harness()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'a' }))
    const fromA = h.registry.acquire(FRAME, 'conversation')!
    expect(fromA.check().state).toBe('current')
    h.registry.closeAll()
    expect(fromA.check()).toEqual({ state: 'stale', code: 'SESSION_STOPPED' })
    expect(h.registry.acquire(FRAME, 'conversation')).toBeNull()
  })
})

describe('meeting scope resolver', () => {
  const authority = (current: OwnerSessionRef | null, minted: OwnerSessionRef | null = null) => ({
    current: vi.fn(() => current),
    mint: vi.fn(() => minted)
  })

  it('builds the scope from the trusted owner ref and the meeting, never the per-sign-in session id', () => {
    const resolve = createMeetingScopeResolver({
      ownerSession: authority(ref()),
      contextRevision: () => 1,
      unsignedAllowed: () => false
    })
    const resolved = resolve(FRAME, STARTED)
    expect(resolved).toEqual({
      ownerKey: HEX_A,
      scope: { tenantId: HEX_T, userId: HEX_A, sessionId: `meeting-${STARTED}` }
    })
  })

  it('mints a ref when none is live yet (main-side, from the IPC frame)', () => {
    const owner = authority(null, ref())
    const resolve = createMeetingScopeResolver({
      ownerSession: owner,
      contextRevision: () => 7,
      unsignedAllowed: () => false
    })
    expect(resolve(FRAME, STARTED)?.ownerKey).toBe(HEX_A)
    expect(owner.mint).toHaveBeenCalledWith(FRAME, 7)
  })

  it('holds nothing for a signed-out app that has sign-in configured', () => {
    const resolve = createMeetingScopeResolver({
      ownerSession: authority(null),
      contextRevision: () => 1,
      unsignedAllowed: () => false
    })
    expect(resolve(FRAME, STARTED)).toBeNull()
  })

  it('uses a fixed local scope only while sign-in is not configured at all', () => {
    const resolve = createMeetingScopeResolver({
      ownerSession: authority(null),
      contextRevision: () => 1,
      unsignedAllowed: () => true
    })
    expect(resolve(FRAME, STARTED)).toEqual({
      ownerKey: 'local',
      scope: { tenantId: 'local', userId: 'local', sessionId: `meeting-${STARTED}` }
    })
  })

  it('treats a throwing mint as no owner', () => {
    const resolve = createMeetingScopeResolver({
      ownerSession: {
        current: () => null,
        mint: () => {
          throw new Error('owner-session-refused')
        }
      },
      contextRevision: () => 1,
      unsignedAllowed: () => false
    })
    expect(resolve(FRAME, STARTED)).toBeNull()
  })
})

describe('meetingPermissions', () => {
  it('drops the screen permission while Private View is on', () => {
    expect(meetingPermissions(false)).toEqual(['screen.read', 'transcript.read'])
    expect(meetingPermissions(true)).toEqual(['transcript.read'])
  })
})

describe('the per-meeting SessionQueue (G14)', () => {
  const deferred = <T = void>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((yes) => {
      resolve = yes
    })
    return { promise, resolve }
  }
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise
      return 'resolved'
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown'
    }
  }
  const open = (h: Harness) => {
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 1, index: 1, text: 'synthetic first line.' }))
    const handle = h.registry.acquire(FRAME, 'conversation')
    if (!handle) throw new Error('no meeting open')
    return handle
  }

  it('runs one ask at a time, holds two behind it and refuses a third', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    const order: string[] = []
    const first = handle.enqueue(async () => {
      order.push('first')
      await gate.promise
    })
    const second = handle.enqueue(() => void order.push('second'))
    const third = handle.enqueue(() => void order.push('third'))
    const refused = codeOf(handle.enqueue(() => void order.push('fourth')))
    expect(await refused).toBe('QUEUE_FULL')
    await flush()
    expect(order).toEqual(['first'])
    gate.resolve()
    await Promise.all([first, second, third])
    expect(order).toEqual(['first', 'second', 'third'])
  })

  it('a new transcript line moves the ask on but does not abort it; its check reads advanced', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    let seen: { aborted: boolean; state: string } | null = null
    const job = handle.enqueue(async (active) => {
      await gate.promise
      seen = { aborted: active.signal.aborted, state: active.check().state }
    })
    await flush()
    h.registry.ingestDelivered(FRAME, STARTED, segment({ sequence: 2, index: 2, text: 'synthetic second line.' }))
    gate.resolve()
    await job
    expect(seen).toEqual({ aborted: false, state: 'advanced' })
  })

  it('a permission change (Private View) aborts the active ask and rejects the pending ones', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    let signal: AbortSignal | undefined
    const active = codeOf(
      handle.enqueue((job) => {
        signal = job.signal
        return gate.promise
      })
    )
    const pending = codeOf(handle.enqueue(() => 'must never run'))
    await flush()
    h.permissions.current = meetingPermissions(true)
    // The change is read at the next snapshot or publish check, as at every freshness check.
    expect(h.registry.acquire(FRAME, 'conversation')).not.toBeNull()
    expect(await active).toBe('TASK_INVALIDATED')
    expect(await pending).toBe('TASK_INVALIDATED')
    expect(signal?.aborted).toBe(true)
  })

  it('a job check reports stale once permissions changed, even before anything else read them', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    let state = ''
    const job = handle.enqueue(async (active) => {
      await gate.promise
      h.permissions.current = meetingPermissions(true)
      state = active.check().state
    })
    await flush()
    gate.resolve()
    await codeOf(job)
    expect(state).toBe('stale')
  })

  it('ending the meeting disposes its queue: active work aborts, pending work and new work are refused', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    let signal: AbortSignal | undefined
    const active = codeOf(
      handle.enqueue((job) => {
        signal = job.signal
        return gate.promise
      })
    )
    const pending = codeOf(handle.enqueue(() => 'must never run'))
    await flush()
    h.registry.close(STARTED)
    expect(await active).toBe('QUEUE_CLOSED')
    expect(await pending).toBe('QUEUE_CLOSED')
    expect(signal?.aborted).toBe(true)
    expect(await codeOf(handle.enqueue(() => 'late'))).toBe('QUEUE_CLOSED')
  })

  it('a revoked owner session ends the meeting queue the same way', async () => {
    const h = harness()
    const handle = open(h)
    const gate = deferred()
    const active = codeOf(handle.enqueue(() => gate.promise))
    await flush()
    h.registry.closeFrame(`${FRAME.processId}:${FRAME.routingId}`)
    expect(await active).toBe('QUEUE_CLOSED')
  })

  it('honours a job deadline', async () => {
    const h = harness()
    const handle = open(h)
    const never = deferred()
    expect(await codeOf(handle.enqueue(() => never.promise, { timeoutMs: 10 }))).toBe('TASK_TIMEOUT')
  })

  it('records queue wait and peak depth through the health seam, and survives a throwing recorder', async () => {
    const waits: number[] = []
    const peaks: number[] = []
    let clock = 1_000
    const h = harness({
      queueHealth: {
        recordLatency: (_id, ms) => void waits.push(ms),
        observePeak: (_id, value) => void peaks.push(value)
      },
      now: () => clock
    })
    const handle = open(h)
    const gate = deferred()
    const first = handle.enqueue(() => gate.promise)
    const second = handle.enqueue(() => 'second')
    await flush()
    clock += 250
    gate.resolve()
    await Promise.all([first, second])
    expect(peaks).toEqual([1, 2])
    expect(waits).toEqual([0, 250])

    const broken = harness({
      queueHealth: {
        recordLatency: () => {
          throw new Error('recorder down')
        },
        observePeak: () => {
          throw new Error('recorder down')
        }
      }
    })
    await expect(open(broken).enqueue(() => 'still runs')).resolves.toBe('still runs')
  })

  it('does not count a refused submit as a depth the queue reached', async () => {
    const peaks: number[] = []
    const h = harness({ queueHealth: { recordLatency: () => undefined, observePeak: (_id, v) => void peaks.push(v) } })
    const handle = open(h)
    const gate = deferred()
    const held = [handle.enqueue(() => gate.promise), handle.enqueue(() => 1), handle.enqueue(() => 2)]
    await codeOf(handle.enqueue(() => 3))
    expect(Math.max(...peaks)).toBe(3)
    gate.resolve()
    await Promise.all(held)
  })

  // A text question used to stop with every screen change; only answers that use the screen go stale with it (G16).
  it('a changed screen source outdates a running screen ask; the same source again does not', async () => {
    const h = harness()
    open(h)
    const gate = deferred()
    let signal: AbortSignal | undefined
    const running = codeOf(
      h.registry.acquire(FRAME, 'screen')!.enqueue((job) => {
        signal = job.signal
        return gate.promise
      })
    )
    await flush()
    h.registry.observeScreen('display:1', 1_000)
    expect(signal?.aborted).toBe(true)
    expect(await running).toBe('TASK_INVALIDATED')
    const next = h.registry.acquire(FRAME, 'screen')!
    const again = codeOf(next.enqueue(() => gate.promise))
    await flush()
    h.registry.observeScreen('display:1', 2_000)
    expect(next.check().state).toBe('current')
    h.registry.observeScreen(null, 3_000, 'screen-locked')
    expect(await again).toBe('TASK_INVALIDATED')
  })

  it('a new source and the end of listening leave a text question running', async () => {
    const h = harness()
    const gate = deferred<string>()
    const running = open(h).enqueue(() => gate.promise)
    await flush()
    h.registry.observeScreen('display:1', 1_000)
    h.registry.observeScreen(null, 2_000, 'session-ended')
    gate.resolve('answered')
    await expect(running).resolves.toBe('answered')
  })

  it('the end of listening stops an ask that uses the screen, also when no source was ever seen', async () => {
    const h = harness()
    const gate = deferred()
    let used = false
    const running = codeOf(open(h).enqueue(() => gate.promise, { usesScreen: () => used }))
    await flush()
    used = true
    h.registry.observeScreen(null, 1_000, 'session-ended')
    expect(await running).toBe('TASK_INVALIDATED')
  })

  it('every other withdrawal still stops a text question, also after listening ended', async () => {
    for (const reason of ['private-view', 'screen-locked', 'suspended', 'signed-out', 'display-removed']) {
      const h = harness()
      const handle = open(h)
      h.registry.observeScreen('display:1', 1_000)
      const running = codeOf(handle.enqueue(() => deferred().promise))
      await flush()
      h.registry.observeScreen(null, 2_000, 'session-ended')
      h.registry.observeScreen(null, 3_000, reason)
      expect(await running).toBe('TASK_INVALIDATED')
    }
  })

  it('a lock, sleep, sign-out or Private View stops a text question of a meeting that never saw the screen', async () => {
    for (const reason of ['private-view', 'screen-locked', 'suspended', 'signed-out']) {
      for (const ended of [false, true]) {
        const h = harness()
        const running = codeOf(open(h).enqueue(() => deferred().promise))
        await flush()
        if (ended) h.registry.end(STARTED)
        h.registry.observeScreen(null, 1_000, reason)
        expect(await running).toBe('TASK_INVALIDATED')
      }
    }
  })

  it('a removed display or withdrawn permission is nothing to a meeting that never saw the screen', async () => {
    const h = harness()
    const gate = deferred<string>()
    const running = open(h).enqueue(() => gate.promise)
    await flush()
    h.registry.observeScreen(null, 1_000, 'display-removed')
    h.registry.observeScreen(null, 2_000, 'permission-revoked')
    gate.resolve('answered')
    await expect(running).resolves.toBe('answered')
  })

  it('screen text added after the screen moved on is never published', async () => {
    const h = harness()
    const gate = deferred()
    let used = false
    let state = ''
    const running = open(h).enqueue(
      async (job) => {
        await gate.promise
        used = true
        state = job.check().state
      },
      { usesScreen: () => used }
    )
    await flush()
    h.registry.observeScreen('display:1', 1_000)
    gate.resolve()
    await running
    expect(state).toBe('stale')
  })

  it('after the meeting ended a retracted line still outdates its answer, and a new line is refused', async () => {
    const h = harness()
    h.registry.ingestLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000, speaker: 'them', text: 'on friday' })
    const running = codeOf(h.registry.acquire(FRAME, 'conversation')!.enqueue(() => deferred().promise))
    await flush()
    h.registry.end(STARTED)
    const late = { startedAt: STARTED, t: STARTED + 2_000, speaker: 'them' as const, text: 'late line' }
    expect(h.registry.ingestLocalLine(FRAME, late)).toBe(false)
    expect(h.registry.retractLocalLine(FRAME, { startedAt: STARTED, t: STARTED + 1_000 })).toBe(true)
    expect(await running).toBe('TASK_INVALIDATED')
  })
})
