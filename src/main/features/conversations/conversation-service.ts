import {
  AppendRequestSchema,
  CONVERSATION_LIMIT_PER_OWNER,
  CONVERSATION_RECENT_RUNS,
  CONVERSATION_TURN_LIMIT,
  ConversationIdSchema,
  DRAFT_TTL_MS,
  DraftGetRequestSchema,
  DraftSetRequestSchema,
  HistoryRequestSchema,
  OpenRequestSchema,
  SetAnchorRequestSchema,
  type AppendResult,
  type ConversationRefusal,
  type DraftGetResult,
  type EmptyResult,
  type HistoryResult,
  type ListResult,
  type OpenResult
} from '@shared/conversations'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import {
  buildThreadContext,
  byRecent,
  isMine,
  MAX_CHAIN,
  newConversationId,
  newTurnId,
  pruneDrafts,
  viewOf,
  type ConversationRecord,
  type IndexDoc,
  type ThreadContext
} from './conversation-model'
import { committedTurns, type ConversationStore } from './conversation-store'

export type ConversationAuditPhase =
  | 'opened'
  | 'appended'
  | 'replayed'
  | 'linked'
  | 'draft-saved'
  | 'draft-expired'
  | 'removed'
  | 'refused'

export interface ConversationServiceDeps {
  store: ConversationStore
  scope(): SealedScope | null
  now(): number
  /**
   * Whether the person let Metis keep their chats on this computer (askSaveConversations, off by default). While it
   * is off nothing is created or written: open refuses to create a thread, append and draftSet refuse. Reads of what
   * already exists stay available.
   */
  saveEnabled(): boolean
  /** The owner's assistants with their archive flag (system assistants included). Throws when they cannot be read. */
  assistants(): Promise<ReadonlyArray<{ id: string; archived: boolean }>>
  /** The saved meetings' own file names, null while their folder does not answer. Throws when they cannot be read. */
  meetings(): Promise<readonly string[] | null>
  /** The remote (Dust) conversation epoch, whether one is held, and its time to live. */
  remote(): { epoch: number; active: boolean; ttlMs: number }
  /** Drops the workspace rows of a removed conversation. Best effort: they hold no text. */
  forgetRows?(scope: SealedScope, conversationId: string): Promise<unknown>
  /** Outcome tokens and counts only: never a turn, a draft, an id, an assistant name or a meeting file. */
  audit?(phase: ConversationAuditPhase, detail: { reason?: string; count?: number }): void
}

export interface ConversationService {
  list(): Promise<ListResult>
  open(input: unknown): Promise<OpenResult>
  history(input: unknown): Promise<HistoryResult>
  append(input: unknown): Promise<AppendResult>
  draftGet(input: unknown): Promise<DraftGetResult>
  draftSet(input: unknown): Promise<EmptyResult>
  setAnchor(input: unknown): Promise<EmptyResult>
  /** Main only: erases one conversation of the caller. Succeeds too when there is nothing left of it. */
  remove(conversationId: unknown): Promise<EmptyResult>
}

type Refusal = ConversationRefusal['reason']

/**
 * A meeting thread opened when a listen starts and never given a turn (an empty or aborted listen). It is created
 * eagerly because the surface needs an id to append to, so it is hidden from the list while it is empty, and replaced
 * by the next meeting thread instead of piling up as a live thread with no turns (R7-P2-06). A thread that holds a
 * draft is not empty.
 */
const MEETING_ASSISTANT_ID = 'sys-meeting'
const emptyMeetingShells = (own: readonly ConversationRecord[], drafts: IndexDoc['drafts']): Set<string> => {
  const drafted = new Set(drafts.map((d) => d.conversationId))
  return new Set(
    own
      .filter(
        (r) =>
          r.assistantId === MEETING_ASSISTANT_ID &&
          r.meetingFile === null &&
          r.turnCount === 0 &&
          r.lastSeq === 0 &&
          r.linkedFrom === null &&
          r.supersededBy === null &&
          !drafted.has(r.id)
      )
      .map((r) => r.id)
  )
}

/** Whether the owner is at the thread cap. Hidden empty meeting shells are not threads the person can see. */
const atThreadCap = (stored: number, hidden: number): boolean => stored - hidden >= CONVERSATION_LIMIT_PER_OWNER

export function createConversationService(deps: ConversationServiceDeps): ConversationService {
  let lock: Promise<unknown> = Promise.resolve()
  /** Every operation runs alone: one that writes the turn file and then the index must not interleave with another. */
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const result = lock.then(work)
    lock = result.catch(() => undefined)
    return result
  }
  /**
   * Signed out (no owner scope) answers immediately, before the exclusive queue. A second profile must
   * not wait on a chat open that is still reading the previous profile's assistants or meetings: that
   * wait is the load that never settles, and it never reaches the sign-in wall.
   */
  const whenInScope = <T>(work: () => Promise<T>): Promise<T> => {
    if (deps.scope() === null) return Promise.resolve(refuse('signed-out') as T)
    return exclusive(work)
  }
  const audit = (phase: ConversationAuditPhase, detail: { reason?: string; count?: number } = {}): void => {
    try {
      deps.audit?.(phase, detail)
    } catch {
      // an audit failure never changes the outcome
    }
  }
  const refuse = (reason: Refusal): { ok: false; reason: Refusal } => {
    audit('refused', { reason })
    return { ok: false, reason }
  }
  const fromTx = (reason: 'signed-out' | 'unavailable' | 'stale'): { ok: false; reason: Refusal } => refuse(reason)

  // Without knowing what still exists a thread cannot be called dead, so nothing is decided.
  const context = (): Promise<ThreadContext | null> =>
    buildThreadContext({ assistants: deps.assistants, meetings: deps.meetings, remote: deps.remote, now: deps.now })
  const mine = isMine

  /** Reads one of the caller's conversations, or a refusal. */
  const findRecord = async (
    scope: SealedScope,
    id: string
  ): Promise<{ ok: true; record: ConversationRecord; drafts: IndexDoc['drafts'] } | { ok: false; reason: Refusal }> => {
    const read = await deps.store.index.transact(
      (doc, s) => ({
        commit: false,
        value: { record: doc.conversations.filter(mine(s)).find((r) => r.id === id) ?? null, drafts: doc.drafts }
      }),
      scope
    )
    if (!read.ok) return fromTx(read.reason)
    return read.value.record === null
      ? refuse('not-found')
      : { ok: true, record: read.value.record, drafts: read.value.drafts }
  }

  return {
    list: () =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        const ctx = await context()
        if (ctx === null) return refuse('unavailable')
        const read = await deps.store.index.transact((doc, s) => {
          const own = doc.conversations.filter(mine(s))
          const shells = emptyMeetingShells(own, doc.drafts.filter(mine(s)))
          return { commit: false, value: own.filter((r) => !shells.has(r.id)).sort(byRecent) }
        }, scope)
        return read.ok ? { ok: true, conversations: read.value.map((r) => viewOf(r, ctx)) } : fromTx(read.reason)
      }),

    open: (input) => {
      // Meetings are read before the exclusive lock. A callback that migrates asks calls list, and list
      // needs this same lock. Holding it across that read deadlocks the open.
      if (deps.scope() === null) return Promise.resolve(refuse('signed-out'))
      const parsed = OpenRequestSchema.safeParse(input)
      if (!parsed.success) return Promise.resolve(refuse('invalid'))
      return context().then((ctx) =>
        whenInScope(async () => {
          const scope = deps.scope()
          if (scope === null) return refuse('signed-out')
          if (ctx === null) return refuse('unavailable')
          const { assistantId } = parsed.data
          const meetingFile = parsed.data.meetingFile ?? null
          if (!ctx.assistantIds.has(assistantId) || ctx.assistantArchived.has(assistantId)) return refuse('not-found')
          if (meetingFile !== null && ctx.meetingFiles === null) return refuse('unavailable')
          if (meetingFile !== null && !ctx.meetingFiles?.has(meetingFile)) return refuse('not-found')
          let savingOff = false
          const tx = await deps.store.index.transact((doc, s) => {
            const own = doc.conversations.filter(mine(s))
            // The newest thread for this pair that was not superseded. A dead one (a lost remote thread) is returned
            // as it is: it stays readable, and the next append links a successor.
            const existing = parsed.data.fresh
              ? undefined
              : own
                  .filter(
                    (r) => r.assistantId === assistantId && r.meetingFile === meetingFile && r.supersededBy === null
                  )
                  .sort(byRecent)[0]
            if (existing) return { commit: false, value: { record: existing, created: false } }
            if (!deps.saveEnabled()) {
              savingOff = true
              return { commit: false, value: null }
            }
            // A new meeting thread replaces the empty, draft-free meeting shells of earlier listens. Any other
            // assistant's open leaves them alone: a first answer may still be on its way to one.
            const hidden = emptyMeetingShells(own, doc.drafts.filter(mine(s)))
            const shells = assistantId === MEETING_ASSISTANT_ID ? hidden : new Set<string>()
            if (atThreadCap(own.length, hidden.size)) return { commit: false, value: null }
            const now = ctx.now
            const record: ConversationRecord = {
              id: newConversationId(),
              ownerKey: s.ownerKey,
              tenantKey: s.tenantKey,
              assistantId,
              meetingFile,
              remote: null,
              createdAt: now,
              updatedAt: now,
              lastSeq: 0,
              turnCount: 0,
              linkedFrom: null,
              supersededBy: null,
              anchorTurnId: null,
              recentRunIds: []
            }
            return {
              commit: true,
              doc: {
                ...doc,
                conversations: [...doc.conversations.filter((r) => !shells.has(r.id)), record]
              },
              value: { record, created: true }
            }
          }, scope)
          if (!tx.ok) return fromTx(tx.reason)
          if (savingOff) return refuse('unavailable')
          if (tx.value === null) return refuse('limit')
          audit('opened', { count: tx.value.created ? 1 : 0 })
          return { ok: true, conversation: viewOf(tx.value.record, ctx), created: tx.value.created }
        })
      )
    },

    history: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        const parsed = HistoryRequestSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const { conversationId, limit } = parsed.data
        const ctx = await context()
        if (ctx === null) return refuse('unavailable')
        const found = await findRecord(scope, conversationId)
        if (!found.ok) return found
        const { record } = found
        const read = await deps.store.turns.transact(
          (doc) => ({ commit: false, value: committedTurns(doc, record.lastSeq) }),
          scope,
          conversationId
        )
        if (!read.ok) return fromTx(read.reason)
        const turns = read.value
        const cursor = (c: string | undefined): number | null => (c === undefined ? null : Number(c.slice(1)))
        const before = cursor(parsed.data.before)
        const after = cursor(parsed.data.after)
        let page = turns
        let pivot: number | null = null
        if (after !== null) {
          page = turns.filter((t) => t.seq > after).slice(0, limit)
          pivot = after
        } else {
          const older = before === null ? turns : turns.filter((t) => t.seq < before)
          page = older.slice(-limit)
          pivot = before
        }
        // Scrolling up: the anchor is the turn that was on top, so the renderer keeps its offset after prepending.
        // First load: the stored reading position when that turn still exists, else the latest turn.
        const turnAt = (seq: number | null) => (seq === null ? undefined : turns.find((t) => t.seq === seq))
        const stored = turns.find((t) => t.id === record.anchorTurnId)
        const anchorTurn = pivot !== null ? turnAt(pivot) : (stored ?? turns[turns.length - 1])
        const status = viewOf(record, ctx)
        return {
          ok: true,
          turns: page.map((t) => ({ id: t.id, seq: t.seq, role: t.role, text: t.text, at: t.at })),
          nextBefore: page.length > 0 && page[0]!.seq > 1 ? `s${page[0]!.seq}` : null,
          latestSeq: record.lastSeq,
          anchor: anchorTurn ? { turnId: anchorTurn.id, seq: anchorTurn.seq } : null,
          status: status.status,
          deadReason: status.deadReason
        }
      }),

    append: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        if (!deps.saveEnabled()) return refuse('unavailable')
        const parsed = AppendRequestSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const req = parsed.data
        const ctx = await context()
        if (ctx === null) return refuse('unavailable')
        const snapshot = await deps.store.index.transact((doc, s) => {
          const own = doc.conversations.filter(mine(s))
          return { commit: false, value: { own, hidden: emptyMeetingShells(own, doc.drafts.filter(mine(s))).size } }
        }, scope)
        if (!snapshot.ok) return fromTx(snapshot.reason)
        const { own, hidden } = snapshot.value
        const requested = own.find((r) => r.id === req.conversationId)
        if (!requested) return refuse('not-found')

        // A run that already landed (in this thread or the successor it was moved to) answers with that result.
        const chain: ConversationRecord[] = [requested]
        for (let hop = 0; hop < MAX_CHAIN; hop += 1) {
          const next = own.find((r) => r.id === chain[chain.length - 1]!.supersededBy)
          if (!next) break
          chain.push(next)
        }
        const prior = chain.find((r) => r.recentRunIds.includes(req.runId))
        if (prior) {
          audit('replayed')
          return {
            ok: true,
            conversationId: prior.id,
            linkedFrom: prior.linkedFrom,
            deadReason: null,
            lastSeq: prior.lastSeq
          }
        }

        // The tail of the chain is where the conversation continues; a dead tail gets a linked successor.
        const tail = chain[chain.length - 1]!
        const requestedStatus = viewOf(requested, ctx)
        const tailStatus = viewOf(tail, ctx)
        const link = tailStatus.status === 'dead'
        if (link) {
          if (!ctx.assistantIds.has(req.assistantId) || ctx.assistantArchived.has(req.assistantId))
            return refuse('not-found')
          if (atThreadCap(own.length, hidden)) return refuse('limit')
        }
        if ((link ? 0 : tail.turnCount) + req.turns.length > CONVERSATION_TURN_LIMIT) return refuse('limit')
        const now = ctx.now
        const target: ConversationRecord = link
          ? {
              ...tail,
              id: newConversationId(),
              assistantId: req.assistantId,
              meetingFile:
                tail.meetingFile !== null && ctx.meetingFiles?.has(tail.meetingFile) !== false
                  ? tail.meetingFile
                  : null,
              remote: null,
              createdAt: now,
              updatedAt: now,
              lastSeq: 0,
              turnCount: 0,
              linkedFrom: tail.id,
              supersededBy: null,
              anchorTurnId: null,
              recentRunIds: []
            }
          : tail
        const turns = req.turns.map((t, i) => ({
          id: newTurnId(),
          seq: target.lastSeq + 1 + i,
          role: t.role,
          text: t.text,
          at: now
        }))

        // The turn file first, then the index that counts it: a crash between them shows nothing half-committed.
        const wrote = await deps.store.turns.transact(
          (doc) => ({
            commit: true,
            doc: { ...doc, conversationId: target.id, turns: [...committedTurns(doc, target.lastSeq), ...turns] },
            value: null
          }),
          scope,
          target.id
        )
        if (!wrote.ok) return fromTx(wrote.reason)

        const remote = deps.remote()
        const committed = await deps.store.index.transact((doc, s) => {
          const base = doc.conversations
          const updated: ConversationRecord = {
            ...target,
            updatedAt: now,
            lastSeq: target.lastSeq + turns.length,
            turnCount: target.turnCount + turns.length,
            remote: remote.active ? { provider: 'dust', epoch: remote.epoch, at: now } : target.remote,
            recentRunIds: [...target.recentRunIds, req.runId].slice(-CONVERSATION_RECENT_RUNS)
          }
          const conversations = link
            ? [...base.map((r) => (r.id === tail.id ? { ...r, supersededBy: updated.id } : r)), updated]
            : base.map((r) => (r.id === updated.id ? updated : r))
          // Sending clears the composer draft of the thread the person typed in and of the one that took the turns.
          const sent = new Set([req.conversationId, updated.id])
          const remaining = doc.drafts.filter((d) => !(mine(s)(d) && sent.has(d.conversationId)))
          return {
            commit: true,
            doc: { ...doc, conversations, drafts: pruneDrafts(remaining, s, now).drafts },
            value: updated
          }
        }, scope)
        if (!committed.ok) return fromTx(committed.reason)
        audit(link ? 'linked' : 'appended', {
          reason: link ? (tailStatus.deadReason ?? undefined) : undefined,
          count: turns.length
        })
        return {
          ok: true,
          conversationId: committed.value.id,
          linkedFrom: committed.value.linkedFrom,
          deadReason: link ? tailStatus.deadReason : requestedStatus.deadReason,
          lastSeq: committed.value.lastSeq
        }
      }),

    draftGet: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        const parsed = DraftGetRequestSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const found = await findRecord(scope, parsed.data.conversationId)
        if (!found.ok) return found
        const draft = found.drafts.find((d) => mine(scope)(d) && d.conversationId === parsed.data.conversationId)
        if (!draft || deps.now() - draft.updatedAt >= DRAFT_TTL_MS) return { ok: true, text: null, updatedAt: null }
        return { ok: true, text: draft.text, updatedAt: draft.updatedAt }
      }),

    draftSet: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        if (!deps.saveEnabled()) return refuse('unavailable')
        const parsed = DraftSetRequestSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const { conversationId, text } = parsed.data
        const now = deps.now()
        const tx = await deps.store.index.transact((doc, s) => {
          if (!doc.conversations.filter(mine(s)).some((r) => r.id === conversationId))
            return { commit: false, value: null }
          const others = doc.drafts.filter((d) => !(mine(s)(d) && d.conversationId === conversationId))
          const next =
            text === ''
              ? others
              : [...others, { conversationId, ownerKey: s.ownerKey, tenantKey: s.tenantKey, text, updatedAt: now }]
          const pruned = pruneDrafts(next, s, now)
          return { commit: true, doc: { ...doc, drafts: pruned.drafts }, value: pruned }
        }, scope)
        if (!tx.ok) return fromTx(tx.reason)
        if (tx.value === null) return refuse('not-found')
        if (tx.value.expired > 0) audit('draft-expired', { count: tx.value.expired })
        audit('draft-saved', { count: tx.value.drafts.length })
        return { ok: true }
      }),

    setAnchor: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        const parsed = SetAnchorRequestSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const { conversationId, turnId } = parsed.data
        const found = await findRecord(scope, conversationId)
        if (!found.ok) return found
        const read = await deps.store.turns.transact(
          (doc) => ({ commit: false, value: committedTurns(doc, found.record.lastSeq).some((t) => t.id === turnId) }),
          scope,
          conversationId
        )
        if (!read.ok) return fromTx(read.reason)
        if (!read.value) return refuse('not-found')
        const tx = await deps.store.index.transact(
          (doc) => ({
            commit: true,
            doc: {
              ...doc,
              conversations: doc.conversations.map((r) =>
                r.id === conversationId ? { ...r, anchorTurnId: turnId } : r
              )
            },
            value: null
          }),
          scope
        )
        return tx.ok ? { ok: true } : fromTx(tx.reason)
      }),

    remove: (input) =>
      whenInScope(async () => {
        const scope = deps.scope()
        if (scope === null) return refuse('signed-out')
        const parsed = ConversationIdSchema.safeParse(input)
        if (!parsed.success) return refuse('invalid')
        const id = parsed.data
        // The record goes first: from that write on nothing lists, reads or copies the conversation, so a crash
        // before the turn file is gone brings nothing back, and asking again removes the file.
        const tx = await deps.store.index.transact((doc, s) => {
          const gone = doc.conversations.filter(mine(s)).find((r) => r.id === id)
          if (!gone) return { commit: false, value: false }
          // A chain closes over the removed one: the others stay as they were.
          const conversations = doc.conversations
            .filter((r) => r !== gone)
            .map((r) =>
              mine(s)(r)
                ? {
                    ...r,
                    linkedFrom: r.linkedFrom === id ? gone.linkedFrom : r.linkedFrom,
                    supersededBy: r.supersededBy === id ? gone.supersededBy : r.supersededBy
                  }
                : r
            )
          const drafts = doc.drafts.filter((d) => !(mine(s)(d) && d.conversationId === id))
          return { commit: true, doc: { ...doc, conversations, drafts }, value: true }
        }, scope)
        if (!tx.ok) return fromTx(tx.reason)
        if (!tx.value) {
          // No record of the caller's: only a turn file that opens as theirs (or none) may go.
          const owned = await deps.store.turns.transact(() => ({ commit: false, value: null }), scope, id)
          if (!owned.ok) return fromTx(owned.reason)
        }
        try {
          await deps.store.removeTurns(scope, id)
        } catch {
          return refuse('unavailable')
        }
        await deps.forgetRows?.(scope, id)
        audit('removed')
        return { ok: true }
      })
  }
}
