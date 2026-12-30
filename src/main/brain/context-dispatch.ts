/**
 * Async dispatch-time helpers for the Receipt Mode brain context.
 *
 * The record/source proofs read files through descriptors (infra/storage/stable-read.ts), so they are
 * asynchronous. Main's ask handler is otherwise synchronous from the IPC message to the stream registration,
 * which means a user cancel could never arrive "before" the stream existed. `hold` keeps that guarantee while
 * a proof is in flight: it registers an abort entry that records a cancel, and the caller checks it once the
 * proof settles. Without a `ready` envelope nothing is awaited and dispatch stays synchronous.
 */
import type { Settings } from '@shared/ipc'
import { contextRecord, quoteAsData } from '@shared/context-authority'
import type { ContextManifestEntry } from '@shared/context-manifest'
import { areBrainContextRecordsCurrent, areBrainContextSourcesCurrent } from './context'
import { ASKED_MAY_BE_MISSING } from './meeting-notes'
import { brainContextForProvider, isBrainContextEnvelopeCurrent, staleBrainContextEnvelope } from './context-envelope'
import type { BrainContextEnvelope, BrainContextOwner } from './context-envelope'
import { MemoryServerRecordSchema, type MemoryServerRecord, type MemoryServerResult } from '../memory-server/contract'
import { memoryServerClientEnabled, recallMemoryForCurrentOwner } from '../memory-server/client'
import { scheduleTimeout, type DelayScheduler } from '../infra/scheduler/timers'
import { SUGGEST_BRAIN_REPROOF_MS, askBrainPolicy, dispatchWaitMs } from './ask-brain-policy'

/** Fresh proof that every entity record and meeting source behind a `ready` envelope still matches disk. */
export async function brainContextFilesCurrent(
  getSettings: () => Settings,
  envelope: BrainContextEnvelope
): Promise<boolean> {
  const settings = getSettings()
  // The fixed sentence about a named meeting holds nothing from disk, so there is nothing to prove.
  if (envelope.block === ASKED_MAY_BE_MISSING)
    return !envelope.sourceReferences.length && !envelope.recordFingerprints?.length
  // A block about the newest meetings rests on no record: its meeting sources prove it, and there must be one.
  return (
    (envelope.recordFingerprints?.length === 0 ||
      (await areBrainContextRecordsCurrent(settings, envelope.recordFingerprints))) &&
    (await areBrainContextSourcesCurrent(settings, envelope.sourceReferences))
  )
}

interface CancelRegistry {
  set(id: string, entry: { abort: () => void }): unknown
  get(id: string): { abort: () => void } | undefined
  delete(id: string): unknown
}

/**
 * Make a pending async step cancellable. Without an extra cleanup holder, the ask's stream-registry entry
 * becomes the hold. With one, the hold joins that holder instead of replacing the registry entry.
 * `release()` removes the hold and returns true when the ask was cancelled meanwhile.
 */
export function holdForCancel(
  streams: CancelRegistry,
  id: string,
  race?: { addCleanup(fn: () => void): void },
  onAbort?: () => void
): { release: () => boolean } {
  let cancelled = false
  const hold = {
    abort: (): void => {
      cancelled = true
      onAbort?.()
    }
  }
  if (race) race.addCleanup(hold.abort)
  else streams.set(id, hold)
  return {
    release: () => {
      if (!race && streams.get(id) === hold) streams.delete(id)
      return cancelled
    }
  }
}

/** A CLI answer starts within about a second or it feels broken, and the CLI itself is the slow part, so a typed
 *  or bar answer routed to one waits at most this long for the brain proofs, memory recall and research before it
 *  goes out with what is there by then. */
const CLI_CONTEXT_WAIT_MS = 1_500
/** Every other provider kind waits longer: the first read after a launch or a changed meeting opens every saved
 *  meeting (2 s for 2000 on a fast Mac, far more on a slow PC), and an answer without the notes is a worse one. */
const ANSWER_CONTEXT_WAIT_MS = 10_000

/** How long a dispatch may wait on the context lookups: undefined means no cap. A read that loses the race keeps
 *  running in the background (its late result is dropped). */
export function contextWaitCapMs(providerKind: string, mode: string): number | undefined {
  // A live suggestion has its own hard cap on every provider (ASK-FR-26).
  const typed = providerKind === 'cli' ? CLI_CONTEXT_WAIT_MS : ANSWER_CONTEXT_WAIT_MS
  return askBrainPolicy(mode).waitCapMs ?? (mode === 'answer' ? typed : undefined)
}

/**
 * Waits for `work`, but with a cap gives up and resolves undefined once `capMs` has passed. A late result or
 * rejection is dropped: the caller already moved on. No cap waits for the full result.
 */
export function raceContextWait<T>(
  work: Promise<T>,
  capMs: number | undefined,
  schedule: DelayScheduler = scheduleTimeout
): Promise<T | undefined> {
  if (capMs === undefined) return work
  return new Promise<T | undefined>((resolve, reject) => {
    const stop = schedule(() => resolve(undefined), capMs)
    work.then(
      (value) => {
        stop()
        resolve(value)
      },
      (err) => {
        stop()
        reject(err) // a no-op once the cap already resolved
      }
    )
  })
}

/** What the research tools found: quoted blocks, each with its source. */
type Gathered = { blocks: readonly string[]; sources: readonly ContextManifestEntry[] }

export interface BrainContextDispatchDeps {
  getSettings: () => Settings
  currentOwner: (settings: Settings) => BrainContextOwner
  /** The provider request whose main-only `brainContext` is refreshed. */
  req: {
    id: string
    mode?: string
    prompt?: string
    transcript?: string
    brainContext?: string
    researchContext?: string
  }
  streams: CancelRegistry
  onError: (err: unknown) => void
  /** The ask's conversation-context gate (G13): checked at every provider dispatch, before anything is sent. */
  gate?: { refusal(): string | null }
  /** Told once, with the gate's message, when the gate refuses; the ask is then cancelled. */
  onRefused?: (message: string) => void
  /** G46: exactly the recalled memory records attached on this dispatch, with content-free provenance. */
  onApplied?: (brainContext: string | undefined, sources?: readonly ContextManifestEntry[]) => void
  /** Test seam for a deterministic contract adapter; production calls the Main-configured client above. */
  memoryServer?: { recall(query: string): Promise<MemoryServerResult<MemoryServerRecord[]>> }
  /**
   * CAP-30: owner-opted research sources (custom MCP read tools, Microsoft 365). Main picks the tools; `gather` gets the
   * owner's redacted question and an abort signal tied to the ask's cancel hold. `skip` (Private View) means it is never
   * called. The fan-out runs once per ask: a retry or a failover reuses the first result.
   */
  research?: {
    /**
     * The owner's own typed question, captured BEFORE the transcript was filled into the prompt (see
     * `ownerTypedResearchQuery`); undefined means this turn is not researched. Research never reads `req.prompt`.
     */
    question(): string | undefined
    /** `onFound` hears each source as it answers, so an answer that stops waiting takes along what is there by then. */
    gather(prompt: string, signal?: AbortSignal, onFound?: (found: Gathered) => void): Promise<Gathered>
    skip?(): boolean
  }
}

// One budget for the whole brain slice. Order of claim: local meeting knowledge, then server memory records, then research
// results last, so research can only use what is left and never pushes meeting knowledge out.
const RESEARCH_BLOCK_OPEN = '<context-data origin="connector" authority="data" source="'
const LABEL_STRIP = /[\p{Cc}\p{Cf}]/gu

/** A research label is server-supplied text: strip control/format characters, cap at 60, drop it when empty. */
function cleanLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const label = raw.replace(LABEL_STRIP, '').trim().slice(0, 60).trim()
  return label || undefined
}

/**
 * Keep only blocks that are exactly one quoted connector data block, fit the remaining budget, and have a source
 * entry. The manifest entry is rebuilt here, so a source cannot claim another origin, authority or size.
 */
function acceptResearch(
  gathered: Gathered,
  availableChars: number
): { blocks: string[]; sources: ContextManifestEntry[] } {
  const blocks: string[] = []
  const sources: ContextManifestEntry[] = []
  let remaining = availableChars
  const count = Math.min(gathered.blocks.length, gathered.sources.length, 8)
  for (let i = 0; i < count; i++) {
    const block = gathered.blocks[i]
    const source = gathered.sources[i]
    if (typeof block !== 'string' || !block.startsWith(RESEARCH_BLOCK_OPEN) || !block.endsWith('</context-data>'))
      continue
    if (block.split('<context-data').length !== 2) continue
    if (typeof source?.sourceId !== 'string' || !source.sourceId || source.sourceId.length > 160) continue
    if (block.length > remaining) continue
    const label = cleanLabel(source.label)
    blocks.push(block)
    remaining -= block.length
    sources.push({
      origin: 'connector',
      authority: 'data',
      sourceId: source.sourceId,
      bytes: Buffer.byteLength(block, 'utf8'),
      via: 'ask',
      ...(label ? { label } : {})
    })
  }
  return { blocks, sources }
}

/** Owns one ask's brain-context envelope and re-proves it before every provider dispatch. */
export function createBrainContextDispatch(deps: BrainContextDispatchDeps) {
  let envelope: BrainContextEnvelope | undefined
  let refused = false
  let readStartedAt: number | undefined
  let cutOff = false
  let tellAttempt: (() => void) | undefined
  const budgetChars = askBrainPolicy(deps.req.mode ?? 'answer').budgetChars
  deps.req.researchContext = undefined // main-only: never trust a renderer-supplied value
  /** Aborted by the cancel hold, so an in-flight research fan-out stops with the ask. */
  let researchAbort: AbortController | undefined
  const abortResearch = (): void => researchAbort?.abort()

  /** True when the conversation context this ask was built from is no longer in force. Reports once and aborts. */
  const refusedByGate = (): boolean => {
    const message = deps.gate?.refusal()
    if (!message) return false
    if (!refused) {
      refused = true
      deps.streams.get(deps.req.id)?.abort()
      deps.streams.delete(deps.req.id)
      deps.onRefused?.(message)
    }
    return true
  }

  // Local owner comparison and the request update stay in the same tick as dispatch. When the owner-configured
  // server adapter is enabled, its ACL-checked recall completes first and the owner is checked again before use.
  const applyLocal = (filesCurrent: boolean): string | undefined => {
    if (!envelope) {
      deps.req.brainContext = undefined
      return undefined
    }
    try {
      const current = deps.currentOwner(deps.getSettings())
      if (
        (envelope.status === 'ready' || envelope.status === 'empty') &&
        (!isBrainContextEnvelopeCurrent(envelope, current) || (envelope.status === 'ready' && !filesCurrent))
      ) {
        envelope = staleBrainContextEnvelope(envelope)
      }
      deps.req.brainContext = brainContextForProvider(envelope, current)
    } catch {
      envelope = staleBrainContextEnvelope(envelope)
      deps.req.brainContext = undefined
    }
    return deps.req.brainContext
  }

  const ownerStillCurrent = (before: BrainContextOwner): boolean => {
    try {
      const after = deps.currentOwner(deps.getSettings())
      return (
        before.authSessionGeneration === after.authSessionGeneration &&
        before.contextRevision === after.contextRevision &&
        before.brainRevision === after.brainRevision &&
        before.profileKey === after.profileKey
      )
    } catch {
      return false
    }
  }

  const renderServerRecords = (
    records: readonly MemoryServerRecord[],
    availableChars: number
  ): { block: string | undefined; sources: ContextManifestEntry[] } => {
    const blocks: string[] = []
    const bytesByOrigin = new Map<'connector' | 'document', number>()
    let remaining = availableChars
    for (const candidate of records.slice(0, 32)) {
      const parsed = MemoryServerRecordSchema.safeParse(candidate)
      if (!parsed.success) continue
      const record = parsed.data
      const block = quoteAsData(contextRecord(record.origin, record.text), `${record.origin} memory`)
      const bytes = Buffer.byteLength(block, 'utf8')
      if (bytes > remaining) continue
      blocks.push(block)
      remaining -= bytes
      bytesByOrigin.set(record.origin, (bytesByOrigin.get(record.origin) ?? 0) + bytes)
    }
    const sources: ContextManifestEntry[] = [...bytesByOrigin].map(([origin, bytes]) => ({
      origin,
      authority: 'data',
      sourceId: `memory-${origin}`,
      bytes,
      via: 'ask'
    }))
    return { block: blocks.length ? blocks.join('\n') : undefined, sources }
  }

  const appliedSources = (
    local: string | undefined,
    remote: readonly ContextManifestEntry[]
  ): ContextManifestEntry[] => {
    const sources: ContextManifestEntry[] = []
    if (local) {
      sources.push({
        origin: 'document',
        authority: 'data',
        sourceId: 'memory-document',
        bytes: Buffer.byteLength(local, 'utf8'),
        via: 'ask'
      })
    }
    sources.push(...remote)
    return sources
  }

  /** What the server memory and the tools answered so far. `found` grows as the tools answer. */
  type RemoteRun = {
    owner: BrainContextOwner
    memory: MemoryServerResult<MemoryServerRecord[]>
    found: Gathered
    done: Promise<unknown>
  }
  /** One round per ask, shared by every provider attempt (retry, failover, auth replay): nobody gets the question twice. */
  let remoteRun: RemoteRun | undefined
  /** An attempt went out. From then on nobody is asked or waited for. */
  let sent = false

  const askMemory = async (run: RemoteRun, question: string, lookup?: Lookup): Promise<void> => {
    try {
      run.memory = await (deps.memoryServer?.recall ?? recallMemoryForCurrentOwner)(question)
    } catch (err) {
      if (!lookup?.abandoned) deps.onError(err) // after the cap the ask already went out: nothing to report
    }
  }

  const askTools = async (run: RemoteRun, question: string): Promise<void> => {
    const ac = new AbortController()
    researchAbort = ac
    // Inside the ask's cancel hold (dispatch() aborts this signal with the hold). A failure never reaches the prompt or
    // onError: it only means that what had not arrived is missing.
    try {
      const all = await deps.research!.gather(question, ac.signal, ({ blocks, sources }) => {
        run.found = { blocks: [...run.found.blocks, ...blocks], sources: [...run.found.sources, ...sources] }
      })
      if (!ac.signal.aborted) run.found = all
    } catch {
      /* what had arrived stays */
    }
  }

  const setApplied = (local: string | undefined, remote: readonly ContextManifestEntry[]): void => {
    const text = [deps.req.brainContext, deps.req.researchContext].filter((part): part is string => !!part).join('\n\n')
    deps.onApplied?.(text || undefined, appliedSources(local, remote))
    // Dust refreshes once more before it builds its message: notes that join there were not left out after all.
    if (cutOff && local) {
      cutOff = false
      tellAttempt?.()
    }
  }

  const localOnly = (filesCurrent: boolean): void => {
    deps.req.researchContext = undefined
    const local = applyLocal(filesCurrent)
    setApplied(local, [])
  }

  /**
   * One dispatch's lookups. `abandoned` flips when its wait cap passes and the dispatch goes out with what is there.
   * `attach` puts that on the request; it is missing until the local file proof settled. `noTime`: the brain read used the
   * whole cap, so nobody is asked.
   */
  type Lookup = { abandoned: boolean; noTime?: boolean; attach?: () => void }

  const apply = (filesCurrent: boolean, lookup?: Lookup): void | Promise<void> => {
    if (lookup?.abandoned) return
    const serverEnabled = deps.memoryServer !== undefined || memoryServerClientEnabled()
    // Neither the recall query nor the research query reads `req.prompt`, which by now holds the meeting transcript. Only
    // the owner's own typed question, captured before `applyAskContext`, may leave the device. No question: no remote call.
    let question: string | undefined
    try {
      question = deps.research?.question()
    } catch {
      question = undefined
    }
    const query = question ?? ''
    let researchOn = false
    try {
      researchOn = !!deps.research && !!question && !deps.research.skip?.()
    } catch {
      researchOn = false
    }
    const recallOn = serverEnabled && !!query
    if (!recallOn && !researchOn) return localOnly(filesCurrent)

    let ownerBefore: BrainContextOwner
    try {
      ownerBefore = deps.currentOwner(deps.getSettings())
    } catch {
      return localOnly(filesCurrent)
    }
    const mayWait = !sent && !lookup?.noTime
    if (mayWait && !remoteRun) {
      const next: RemoteRun = {
        owner: ownerBefore,
        memory: { status: 'unavailable' },
        found: { blocks: [], sources: [] },
        done: Promise.resolve()
      }
      next.done = Promise.all([recallOn && askMemory(next, query, lookup), researchOn && askTools(next, query)])
      remoteRun = next
    }
    const run = remoteRun

    const attach = (): void => {
      const local = applyLocal(filesCurrent)
      const aborted = researchAbort?.signal.aborted ?? false
      // The shared round is only used while the owner it ran for is still in force.
      const current = run && ownerStillCurrent(ownerBefore) && ownerStillCurrent(run.owner) && !aborted
      const remote =
        current && recallOn && run.memory.status === 'found'
          ? renderServerRecords(run.memory.value, Math.max(0, budgetChars - (local?.length ?? 0)))
          : { block: undefined, sources: [] }
      const used = (local?.length ?? 0) + (remote.block?.length ?? 0)
      const research =
        current && researchOn ? acceptResearch(run.found, Math.max(0, budgetChars - used)) : { blocks: [], sources: [] }
      const parts = [local, remote.block].filter((part): part is string => !!part)
      deps.req.brainContext = parts.length ? parts.join('\n\n') : undefined
      deps.req.researchContext = research.blocks.length ? research.blocks.join('\n\n') : undefined
      setApplied(local, [...remote.sources, ...research.sources])
    }
    if (lookup) lookup.attach = attach
    if (!run || !mayWait) return attach()
    return run.done.then(() => {
      if (!lookup?.abandoned) attach() // else the dispatch already went out with what was there
    })
  }

  /** Synchronous (undefined) unless a ready envelope needs its entity/source files re-proved. */
  const refresh = (lookup?: Lookup): void | Promise<void> => {
    const proven = (filesCurrent: boolean): void | Promise<void> => {
      if (lookup) lookup.attach = () => localOnly(filesCurrent)
      return apply(filesCurrent, lookup)
    }
    const pending = envelope
    if (pending?.status !== 'ready') return proven(true)
    return brainContextFilesCurrent(deps.getSettings, pending).then(proven, () => proven(false))
  }

  /** Dispatches still waiting on the shared research fan-out. */
  const waiting = new Set<Lookup>()

  /**
   * The cap passed: send what is there, and report only that. Without the local file proof nothing is sent. The tools
   * that have not answered are stopped unless another dispatch still waits on them; what the others found stays.
   */
  const abandon = (lookup: Lookup): void => {
    lookup.abandoned = true
    waiting.delete(lookup)
    if (lookup.attach) lookup.attach()
    else {
      cutOff ||= envelope?.status === 'ready'
      deps.req.brainContext = undefined
      deps.req.researchContext = undefined
      setApplied(undefined, [])
    }
    if (waiting.size === 0) {
      researchAbort?.abort()
      researchAbort = undefined
    }
  }

  return {
    /** True when the last attempt went out without found meeting notes, because proving them took too long. */
    cut: (): boolean => cutOff,
    /** Runs `tell` now, and again if a later refresh attaches notes this attempt had gone out without. */
    report: (tell: () => void): void => {
      tellAttempt = tell
      tell()
    },
    set: (next: BrainContextEnvelope | undefined): void => {
      envelope = next
    },
    // The first hold starts the ask's wait clock: the brain read runs under it, and its time counts against the cap.
    hold: (race?: { addCleanup(fn: () => void): void }) => {
      readStartedAt ??= Date.now()
      return holdForCancel(deps.streams, deps.req.id, race, abortResearch)
    },
    /** Await one pre-dispatch step under a cancel hold: true when a cancel or a session boundary aborted the ask meanwhile. */
    held: async (pending: Promise<unknown> | undefined): Promise<boolean> => {
      const hold = holdForCancel(deps.streams, deps.req.id, undefined, abortResearch)
      let cancelled = false
      try {
        await pending
      } finally {
        cancelled = hold.release()
      }
      return cancelled
    },
    // A live suggestion re-proves under its own small cap (also on a provider retry); the rest wait as before.
    refresh: (): void | Promise<void> => {
      if (deps.req.mode !== 'suggest') return refresh()
      const lookup: Lookup = { abandoned: false }
      const proving = refresh(lookup)
      if (!proving) return
      return raceContextWait(
        proving.then(() => true),
        SUGGEST_BRAIN_REPROOF_MS
      ).then((done) => {
        if (!done) abandon(lookup)
      })
    },
    /**
     * Refresh, then run `dispatch`; skipped when the ask was cancelled while the proof was in flight. With
     * `maxWaitMs` (see contextWaitCapMs) the dispatch goes out with what is there once that long has passed, and a
     * late result is never attached to a request that already left. Time the brain read already spent under `hold`
     * is deducted, so the read and this wait together stay within one cap. A later attempt starts a wait of its own:
     * the time an AI took before it failed was no wait for the context.
     */
    dispatch: (
      race: { addCleanup(fn: () => void): void } | undefined,
      dispatch: () => void,
      maxWaitMs?: number
    ): void => {
      if (refusedByGate()) return
      cutOff = false
      const waited = sent || readStartedAt === undefined ? 0 : Date.now() - readStartedAt
      const waitMs = maxWaitMs === undefined ? undefined : dispatchWaitMs(deps.req.mode, maxWaitMs, waited)
      const lookup: Lookup = { abandoned: false, noTime: waitMs !== undefined && waitMs <= 0 }
      const refreshing = refresh(lookup)
      const send = (): void => {
        sent = true
        dispatch()
      }
      if (!refreshing) return send()
      const hold = holdForCancel(deps.streams, deps.req.id, race, abortResearch)
      waiting.add(lookup)
      const go = (): void => {
        if (!hold.release() && !refusedByGate()) send()
      }
      const stopWaiting =
        waitMs === undefined
          ? (): void => {}
          : scheduleTimeout(() => {
              abandon(lookup)
              try {
                go()
              } catch (err) {
                deps.onError(err)
              }
            }, waitMs)
      void refreshing
        .then(() => {
          stopWaiting()
          waiting.delete(lookup)
          if (!lookup.abandoned) go()
        })
        .catch((err) => {
          waiting.delete(lookup)
          if (!lookup.abandoned) deps.onError(err)
        })
    }
  }
}
