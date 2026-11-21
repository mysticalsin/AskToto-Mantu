/**
 * Who is speaking on the microphone: the owner, another voice in the room, or the loopback bleeding through the
 * speakers. Pure over embeddings, no Electron. See docs/design/SPEAKER-ID-DESIGN.md (Owner identity).
 *
 * The mic voices of one meeting are clustered on their own. The owner is, in order: the voice the user marked with
 * "This is me", the voice that matches the owner's saved print, the voice that spoke most once 20 seconds of mic speech
 * have been heard. Until then the first voice is provisionally the owner. A voice that is not the owner is a room
 * voice and takes the next "Speaker N" label.
 */
import { CLUSTER_THRESHOLD, cosineSimilarity, createSpeakerClusterer } from './speaker-cluster'
import { LIVE_MERGE_THRESHOLD, mergeSessionClusters, type MergeableSession } from './speaker-session-merge'

/** The owner is fixed after this much mic speech. */
const FIX_AFTER_MS = 20_000
/** One voice holding this share of the mic speech is confirmed as the owner without being told. */
const SOLO_SHARE = 0.9
/** The owner's voice is learned only from this many windows or more. */
const MIN_OWNER_WINDOWS = 3
/** Windows kept per voice: more than a handful adds nothing to a cosine centroid. */
const EMBED_CAP = 8

/** A voice heard on the loopback lately: what the microphone may be picking up from the speakers. */
export interface ActiveSystemVoice {
  label: string
  centroid: Float32Array
  lastAt: number
}

export type MicVerdict = { kind: 'owner' } | { kind: 'room'; label: string } | { kind: 'bleed' }

/** Lines of the meeting that must now read differently: the room voice `toOwner` becomes the owner, and the lines the
 *  owner had so far become `former`. Labels are the session labels ("Speaker 3") the lines carry. */
export interface OwnerChange {
  toOwner: string | null
  former: string | null
}

/** The `relabel` map a screen applies for an owner change, given the label the owner's lines carry. The empty string
 *  stands for an owner line with no name; the owner's own label is the other way they can read. */
export function ownerChangeRelabel(change: OwnerChange, owner: string): Record<string, string> {
  return {
    ...(change.toOwner ? { [change.toOwner]: owner } : {}),
    ...(change.former ? { '': change.former, [owner]: change.former } : {})
  }
}

export interface MicOwnerOptions {
  /** Cosine at or above which a microphone window matches the owner's saved print. */
  threshold: number
  /** Cosine at or above which a microphone window is a loopback voice heard again through the speakers. */
  bleedThreshold: number
  /** A loopback voice counts as playing while it was heard within this many milliseconds. */
  activeMs: number
  now: () => number
  /** The session label a new room voice takes, in the loopback's numbering. Defaults to a counter of its own. */
  roomLabel?: (embedding: Float32Array) => string
}

export interface MicOwnerTracker {
  observe: (
    embedding: Float32Array,
    speechMs: number,
    systemActive: readonly ActiveSystemVoice[],
    ownerPrint: Float32Array | null
  ) => MicVerdict
  /** "This is me" on a room voice's label, or `'owner'` to confirm the current owner. Null when there is nothing to
   *  move (an unknown label, or the owner confirmed as it stands). */
  setOwner: (label: string | 'owner') => OwnerChange | null
  /** "Not me" on the owner's lines. Null when nobody is the owner yet. */
  notOwner: () => OwnerChange | null
  /** True once "This is me" was clicked or the owner's voice holds 90% or more of the microphone speech. */
  ownerConfirmed: () => boolean
  /** The owner's voice windows when the owner is confirmed and there are enough of them, else null. */
  ownerWindows: () => Float32Array[] | null
  /** The owner's windows so far, confirmed or not. */
  ownerEmbeddings: () => Float32Array[]
  /** Called when the owner is fixed (after 20 s of speech or on a print match) and earlier lines must move. */
  onOwnerFixed: (cb: (change: OwnerChange) => void) => void
  reset: () => void
}

export function createMicOwnerTracker(opts: MicOwnerOptions): MicOwnerTracker {
  const clusterer = createSpeakerClusterer()
  const mic: MergeableSession = { clusterer, clusterEmbeddings: new Map(), merged: new Map() }
  /** Mic speech in milliseconds per voice. */
  const weight = new Map<string, number>()
  /** The session label of each voice that is not the owner. */
  const rooms = new Map<string, string>()
  /** Voices the user said are not them. */
  const rejected = new Set<string>()
  let owner: string | null = null
  let fixed = false
  let userSet = false
  let ignorePrint = false
  let totalMs = 0
  let counter = 0
  let onFixed: ((change: OwnerChange) => void) | null = null

  const roomLabelFor = (id: string): string => {
    let label = rooms.get(id)
    if (!label) {
      label = opts.roomLabel ? opts.roomLabel(clusterer.centroid(id) ?? new Float32Array(0)) : `Speaker ${++counter}`
      rooms.set(id, label)
    }
    return label
  }

  const record = (id: string, embedding: Float32Array, speechMs: number, forced: boolean): void => {
    weight.set(id, (weight.get(id) ?? 0) + speechMs)
    totalMs += speechMs
    if (forced) return
    const buf = mic.clusterEmbeddings.get(id) ?? []
    mic.clusterEmbeddings.set(id, buf)
    buf.push(embedding)
    if (buf.length > EMBED_CAP) buf.shift()
  }

  /** Fold the voices that proved to be one into the earlier-numbered one. */
  const fold = (threshold: number): void => {
    for (const [from, into] of mergeSessionClusters(mic, threshold, EMBED_CAP)) {
      weight.set(into, (weight.get(into) ?? 0) + (weight.get(from) ?? 0))
      weight.delete(from)
      rooms.delete(from)
      if (owner === from) owner = into
      if (rejected.delete(from)) rejected.add(into)
    }
  }

  const heaviest = (): string | null => {
    let best: string | null = null
    for (const [id, ms] of weight) if (!rejected.has(id) && (best === null || ms > (weight.get(best) ?? 0))) best = id
    return best
  }

  /** Make `to` the owner. The change says which room voice it was and what the owner so far is now called. */
  const moveOwner = (to: string): OwnerChange | null => {
    const from = owner
    owner = to
    fixed = true
    if (from === to) return null
    const toOwner = rooms.get(to) ?? null
    rooms.delete(to)
    const former = from === null ? null : roomLabelFor(from)
    return toOwner || former ? { toOwner, former } : null
  }

  const announce = (change: OwnerChange | null): void => {
    if (change) onFixed?.(change)
  }

  const effectiveOwner = (): string | null => {
    fold(CLUSTER_THRESHOLD)
    return fixed ? owner : heaviest()
  }

  const ownerConfirmed = (): boolean => {
    const id = effectiveOwner()
    return userSet || (id !== null && totalMs > 0 && (weight.get(id) ?? 0) / totalMs >= SOLO_SHARE)
  }

  return {
    observe(embedding, speechMs, systemActive, ownerPrint) {
      if (ownerPrint && !userSet && !ignorePrint && cosineSimilarity(embedding, ownerPrint) >= opts.threshold) {
        if (!fixed || owner === null) {
          const assigned = clusterer.assign(embedding)
          record(assigned.label, embedding, speechMs, assigned.forced === true)
          announce(moveOwner(assigned.label))
        } else {
          record(owner, embedding, speechMs, false)
        }
        return { kind: 'owner' }
      }
      const at = opts.now()
      for (const voice of systemActive) {
        if (at - voice.lastAt <= opts.activeMs && cosineSimilarity(embedding, voice.centroid) >= opts.bleedThreshold) {
          return { kind: 'bleed' }
        }
      }
      const assigned = clusterer.assign(embedding)
      let id = assigned.label
      record(id, embedding, speechMs, assigned.forced === true)
      if (!fixed) {
        if (owner === null) owner = id
        if (totalMs >= FIX_AFTER_MS) {
          fold(LIVE_MERGE_THRESHOLD)
          id = mic.merged.get(id) ?? id
          const next = heaviest()
          fixed = true
          if (next && next !== owner) announce(moveOwner(next))
        }
      } else if (owner === null && !rejected.has(id)) {
        owner = id
      }
      return id === owner ? { kind: 'owner' } : { kind: 'room', label: roomLabelFor(id) }
    },

    setOwner(label) {
      if (label === 'owner') {
        if (owner !== null) {
          userSet = true
          fixed = true
        }
        return null
      }
      const id = [...rooms].find(([, shown]) => shown === label)?.[0]
      if (!id) return null
      userSet = true
      rejected.delete(id)
      return moveOwner(id)
    },

    notOwner() {
      if (owner === null) return null
      const from = owner
      rejected.add(from)
      ignorePrint = true
      userSet = false
      fixed = true
      const former = roomLabelFor(from)
      owner = heaviest()
      const toOwner = owner === null ? null : (rooms.get(owner) ?? null)
      if (owner !== null) rooms.delete(owner)
      return { toOwner, former }
    },

    ownerConfirmed,

    ownerWindows() {
      if (!ownerConfirmed()) return null
      const id = effectiveOwner()
      const windows = id === null ? [] : (mic.clusterEmbeddings.get(id) ?? [])
      return windows.length >= MIN_OWNER_WINDOWS ? windows : null
    },

    ownerEmbeddings: () => (owner === null ? [] : (mic.clusterEmbeddings.get(owner) ?? [])),

    onOwnerFixed(cb) {
      onFixed = cb
    },

    reset() {
      clusterer.reset()
      mic.clusterEmbeddings.clear()
      mic.merged.clear()
      weight.clear()
      rooms.clear()
      rejected.clear()
      owner = null
      fixed = false
      userSet = false
      ignorePrint = false
      totalMs = 0
      counter = 0
    }
  }
}
