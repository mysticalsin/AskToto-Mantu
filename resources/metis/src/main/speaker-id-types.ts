/** The public shapes of speaker-id.ts, in their own file so the implementation stays under its size cap. */
import type { SpeakerEmbeddingOwner } from './speaker-embedding-protocol'
import type { OwnerChange } from './speaker-mic-owner'

export interface SpeakerLabel {
  name: string
  source: 'profile' | 'cluster'
  similarity: number
  /** True when this window was the operator's OWN voice bleeding through the loopback (see
   *  isEchoBleed): `name`/`source` are meaningless in this case; the caller should suppress or relabel
   *  the line rather than attribute the operator's own words to "the other person". */
  echo?: boolean
  /** With `echo`: the voice also matched the owner's saved voiceprint, not only this meeting's microphone samples. */
  isOwner?: boolean
  /** 'low' when more than one voice shared the window, there was little speech, or the match was thin. */
  confidence: 'high' | 'low'
  /** Milliseconds of speech behind this label (the whole window when no analysis was available). */
  speechMs: number
  /** Other voices heard in the same window, already known to this session or to a saved profile. */
  others?: Array<{ name: string; speechMs: number }>
  /** Absorbed label -> surviving label for clusters the session merged since the last label it returned. */
  relabel?: Record<string, string>
  /** A microphone window that fixed who the owner is: the lines already shown must move (see OwnerChange). */
  ownerChange?: OwnerChange
}

declare const speakerEnrollmentSnapshotBrand: unique symbol
/** Opaque, in-process capability for one delayed enrollment attempt. Runtime acceptance is by exact
 *  object identity; this type brand only prevents accidental construction by TypeScript callers. */
export interface SpeakerEnrollmentSnapshot {
  readonly [speakerEnrollmentSnapshotBrand]: true
}

/** The voice embeddings one session heard behind one label (copies; the caller may keep them). */
export interface SpeakerSessionPrint {
  label: string
  windows: number
  embeddings: Float32Array[]
}

export type SpeakerOwnerOutcome = { ok: true; change: OwnerChange } | { ok: false; reason: 'unknown-speaker' }

export interface SpeakerRenameOutcome {
  ok: boolean
  remembered: boolean
  reason?: 'unknown-speaker' | 'invalid-name' | 'others-not-remembered'
}

/** One voice kept from an earlier version. `usable` is true only while it is kept, Voice memory is on and the
 *  voice model is the one that made it. */
export interface LegacyVoice {
  id: string
  label: string
  decision: 'pending' | 'keep'
  usable: boolean
}

export interface SpeakerId {
  /** Label one THEM window. Returns null when unavailable/degenerate (caller attaches no name); returns
   *  a label with `echo: true` (see isEchoBleed) when this is the operator's own voice leaking through
   *  the loopback rather than a real THEM utterance: `name`/`source` carry no information in that case. */
  labelWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<SpeakerLabel | null>
  /** Refuses every name, the owner's included: only the owner's own mic voice is ever learned, at close, with consent. */
  enroll: (name: string, sampleWindows: readonly Float32Array[]) => Promise<boolean>
  /** Echo defense + owner voice: feed a 'you' (mic) window's raw audio. The session clusters the mic voices; the
   *  owner's print is learned at close from a confirmed owner cluster, and only with consent. Same degrade-to-noop
   *  contract as everything else here: never throws, never blocks the ASR path that calls it. */
  observeOperatorWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<void>
  /** Refuses every name and returns 0: a name resolved from a transcript never becomes a voiceprint. */
  autoEnrollFromLabeledWindows: (pairs: readonly { clusterLabel: string; name: string }[]) => number
  /** The voices kept from earlier versions, by label. The owner's own earlier voice is not listed. */
  listProfiles: () => Array<{ name: string; samples: number }>
  /** Delete one voice from an earlier version by label. */
  deleteProfile: (name: string) => boolean
  /** Delete the user's own voiceprint and their own voice from an earlier version. True when there was one. */
  deleteOwnProfile: () => boolean
  /** 'learned' while the owner's print exists and matches the installed model, 'model-changed' when it does not. */
  ownerVoiceStatus: () => 'none' | 'learned' | 'model-changed'
  /** Delete the owner's learned voiceprint. True when there was one. */
  deleteOwnerVoice: () => boolean
  listLegacyPrints: () => LegacyVoice[]
  /** Keep or delete one voice from an earlier version. False for an unknown id. */
  decideLegacyPrint: (id: string, decision: 'keep' | 'delete') => boolean
  /** True when the extractor is loadable (model present + addon healthy). */
  available: (owner?: SpeakerEmbeddingOwner) => Promise<boolean>
  /** MQA-238: whole-session cluster merge at import end, see SpeakerClusterer.mergePass. Returns the
   *  old->final label mapping so already-emitted lines can be relabeled. Profile-matched names are
   *  untouched (they never came from the clusterer). */
  finalizeSession: () => Map<string, string>
  /** Invalidate pending work and discard transient session buffers without enrolling or persisting them.
   *  Used by the hard privacy off-switch; unlike resetSession, this never flushes the operator buffer. */
  discardSession: () => void
  resetSession: () => void
  /** Create or replace one explicitly keyed transient session. A fifth distinct active key is rejected;
   *  keyed operations never create sessions implicitly. */
  createSession: (sessionKey: string) => boolean
  labelSessionWindow: (
    sessionKey: string,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ) => Promise<SpeakerLabel | null>
  observeSessionOperatorWindow: (
    sessionKey: string,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ) => Promise<void>
  /** One microphone window of a live meeting. Null for the owner's own voice and for the loopback bleeding through;
   *  a label (with `echo` unset) for another voice in the room, carrying `ownerChange` when this window fixed who the
   *  owner is and earlier lines must move. */
  labelSessionMicWindow: (
    sessionKey: string,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ) => Promise<SpeakerLabel | null>
  /** "This is me" on a room voice (by the label the lines show) of a live meeting. */
  markSessionOwner: (sessionKey: string, label: string) => SpeakerOwnerOutcome
  /** "Not me" on the owner's lines of a live meeting. */
  markSessionNotOwner: (sessionKey: string) => SpeakerOwnerOutcome
  finalizeSessionByKey: (sessionKey: string) => Map<string, string>
  /** Close-time merge of a live meeting at the first-pass threshold. Never renumbers: returns every absorbed ->
   *  surviving label the session produced (live merges included), empty for an unknown key. */
  finalizeLiveSessionByKey: (sessionKey: string) => Map<string, string>
  /** Name one voice of a live meeting. Later windows of that voice come back under the new name. `remember` is
   *  ignored: another person is never saved, so it answers `remembered: false` with 'others-not-remembered'.
   *  Never throws. */
  renameSessionSpeaker: (sessionKey: string, from: string, to: string, remember: boolean) => SpeakerRenameOutcome
  /** Copies of the embeddings a live session heard behind each label, under the names the saved transcript will carry.
   *  Empty for an unknown key. Call before snapshotSession, which clears the session. */
  exportSessionPrints: (sessionKey: string) => SpeakerSessionPrint[]
  /** Refuses every name and returns false: voices kept from an earlier meeting are never enrolled. */
  enrollFromPrints: (name: string, embeddings: readonly Float32Array[]) => boolean
  /** Dispose transient state without persistence. Returns false for an invalid or unknown key. */
  disposeSession: (sessionKey: string) => boolean
  /** Close an enabled session: learn the owner's print when consent is granted and the owner cluster is confirmed,
   *  and return a one-shot token for the delayed name backfill. */
  snapshotSession: (sessionKey: string) => SpeakerEnrollmentSnapshot | null
  /** Consumes the token and returns 0: nobody is enrolled from a resolved name. */
  enrollFromSnapshot: (
    snapshot: SpeakerEnrollmentSnapshot,
    pairs: readonly { clusterLabel: string; name: string }[]
  ) => number
}
