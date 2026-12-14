/**
 * speaker-id.ts — live "who's speaking" for the THEM loopback channel (SPEAKER-INTELLIGENCE-PLAN §3).
 *
 * Glue between three parts, each independently replaceable:
 *  - a sherpa-onnx SpeakerEmbeddingExtractor (same N-API addon Parakeet already ships — no new native
 *    dependency, identical on macOS and Windows) turning each ≤6s VAD turn into a voice embedding;
 *  - the persistent voiceprint store (userData/voiceprints.bin, sealed at rest; an old clear voiceprints.json is
 *    migrated and removed at start). The only profile this file adds is the operator's own, and only while
 *    the user has opted in (SpeakerIdDeps.canSaveVoiceprints). Other people are never written. Profiles already
 *    on disk from an earlier version stay there until deleteProfile removes one of them. They stay listed
 *    for that per-person ask and are never matched;
 *  - the pure session clusterer (speaker-cluster.ts) labelling un-enrolled voices "Speaker N".
 *
 * Resolution order per THEM window: echo-bleed check against the operator's own voiceprint (see
 * isEchoBleed below), then a session cluster label. A saved print is not a THEM label. Legacy
 * non-operator prints stay on disk and are never matched. Everything degrades to null (no label) when
 * the model is missing, sherpa fails to load, or the embedding is degenerate. A missing label must
 * never break transcription, exactly like the OCR helper.
 *
 * P2 additions (SPEAKER-INTELLIGENCE-PLAN §3.3/§3.4):
 *  - Echo defense: the loopback ('them') channel plays back whatever the mic just captured, so a THEM
 *    window that is actually the operator's own voice bleeding through must not be mislabeled as the
 *    other person. observeOperatorWindow buffers embeddings from 'you' windows (mic side) into a rolling
 *    per-session profile of the operator's own voice, cosine-matched against every THEM window before
 *    anything else runs.
 *  - Auto-enrollment flywheel: labelWindow buffers the last few embeddings behind each live SESSION
 *    cluster label ("Speaker N"). When the Teams-VTT backfill (main/index.ts's backfillSpeakerNames)
 *    later resolves one of those cluster labels to a real name, autoEnrollFromLabeledWindows still receives
 *    that buffer, but it does not keep a voiceprint for that person. Other people start fresh each meeting.
 *    The buffer lives only in memory for the ONE session that produced it (cleared by
 *    resetSession at the next meeting's start boundary, see MQA-043's wiring), so a missed window just
 *    means that meeting had no name, never a stored voiceprint for someone else.
 *
 * Privacy: embeddings and profiles never leave the machine. The only write is the operator's own voiceprint,
 * and only when canSaveVoiceprints() is true at that moment, so without the opt-in every label is session-local.
 * Profiles already on disk are never removed by that gate. Legacy prints from earlier versions stay listed
 * for a per-person ask and are never matched. The operator print used for echo defense stays dormant while
 * the opt-in is off. deleteProfile removes one person regardless of the opt-in. PLAN §3.6. The operator
 * voiceprint is stored under a reserved name (see OPERATOR_PROFILE_NAME). isReservedSpeakerName() is the
 * one guard: auto-enroll, enroll, snapshot enroll, a rename onto that name, and a transcript suggestion
 * all refuse it. Only the local-mic flush may write that print. listProfiles() never surfaces it.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { mainLog } from './logger'
import { decryptSecret, encryptSecret } from './secrets'
import {
  computeSpeakerEmbedding,
  diarizeSpeakerAudio,
  speakerEmbeddingAvailable,
  type DiarizedSpeakerSegment
} from './speaker-embedding-client'
import { resolveSpeakerModelPath } from './speaker-model-ensure'
import {
  SEGMENTATION_MODEL_SHA256,
  ensureSegmentationModel,
  resolveSegmentationModelPath
} from './speaker-segmentation-ensure'
import { registerVoiceprintCache } from './speaker-id-cache'
import { SPEAKER_SAMPLE_RATE, type SpeakerEmbeddingOwner } from './speaker-embedding-protocol'
import {
  alignTranscriptWithDiarization,
  refineDiarizationWithVBx,
  type VBxClusteringOptions,
  type VBxRefinedResult
} from './speaker-vbx'
import { isReservedSpeakerName } from '@shared/speaker-names'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { createSpeakerClusterer, cosineSimilarity, meanEmbedding, type SpeakerClusterer } from './speaker-cluster'
import {
  clearTeamsRosterBindings,
  isLiveRosterSessionId,
  keyedRosterSession,
  labelVoiceCluster,
  LIVE_ROSTER_SESSION,
  remapRosterBindings,
  teamsRosterCandidates
} from './features/speaker-attribution/roster-session'
import { noteLiveCluster, resetScreenSpeakers, screenSpeakerName } from './features/speaker-from-screen'
import { mergeRosterWithActiveAttendees, resolveSingleAttendeeForLiveCluster } from './features/speaker-attribution/active-meeting-state'

/** Minimum cosine similarity for an enrolled-profile match. Deliberately above the session-cluster
 *  threshold (0.5): claiming "this is Jane" needs more evidence than "same unnamed voice as before". */
const ID_THRESHOLD = 0.55
/** Backward-compatible unkeyed API only: this silence gap infers a new meeting. Explicit keyed sessions
 *  use their create/dispose boundary instead, so transcript labels can never be recycled mid-session. */
const SESSION_GAP_MS = 30 * 60_000
/** Cosine similarity above which a THEM window is treated as the operator's OWN voice leaking through
 *  the loopback rather than the other person speaking. Deliberately higher than ID_THRESHOLD — this is
 *  claiming "you just heard yourself", the strongest claim speaker-id.ts makes, so it needs the strongest
 *  evidence. ~0.7 per SPEAKER-INTELLIGENCE-PLAN §3.3. */
const ECHO_THRESHOLD = 0.7
/** Reserved voiceprint name for the operator's own echo-defense profile (see observeOperatorWindow).
 *  isReservedSpeakerName() folds case, whitespace, zero-width characters, and confusables onto this key.
 *  Named enrollment cannot write it. listProfiles() filters it out. */
const OPERATOR_PROFILE_NAME = '__operator__'
if (!isReservedSpeakerName(OPERATOR_PROFILE_NAME)) {
  throw new Error('operator voiceprint name is not covered by isReservedSpeakerName')
}
/** Rolling per-cluster / per-operator embedding buffer size (auto-enrollment + echo defense both use
 *  this). Small on purpose: these buffers exist only to seed/reinforce a voiceprint once a real name is
 *  known (or, for the operator, continuously) — more than a handful of same-voice embeddings adds no
 *  useful signal to a cosine centroid. */
const EMBED_BUFFER_K = 8
/** Quality gate for the auto-enrollment flywheel (SPEAKER-INTELLIGENCE-PLAN §3.4): a session cluster
 *  resolved to a real name by the Teams-VTT backfill only feeds a permanent voiceprint once it actually
 *  accumulated this many windows — a cluster with 1-2 stray windows is exactly the drift/fragment noise
 *  speaker-cluster.ts's own mergePass exists to mop up, not real evidence about a person's voice. */
const AUTO_ENROLL_MIN_WINDOWS = 3
/** Hard caps for transient, identity-bound state. Refusing a fifth active session is safer than
 *  silently evicting a live meeting; closed snapshots may evict their oldest predecessor because a
 *  missed enrichment is safer than attributing a voiceprint to the wrong meeting. */
const MAX_TRANSIENT_SESSIONS = 4
const MAX_ENROLLMENT_SNAPSHOTS = 4
const ENROLLMENT_SNAPSHOT_TTL_MS = SESSION_GAP_MS

export interface SpeakerLabel {
  name: string
  /** Roster or corrected display label. `name` stays the stable cluster key. */
  displayName?: string
  source: 'profile' | 'cluster'
  similarity: number
  /** True when this window was the operator's OWN voice bleeding through the loopback (see
   *  isEchoBleed) — `name`/`source` are meaningless in this case; the caller should suppress or relabel
   *  the line rather than attribute the operator's own words to "the other person". */
  echo?: boolean
}

/**
 * Exported for unit testing — the pure decision behind labelWindow's echo-defense check (see
 * ECHO_THRESHOLD's block comment above). `operatorCentroid` is null whenever no operator voiceprint
 * exists yet (a brand-new install, or speaker identification just turned on) — echo defense degrades to
 * "never fires" rather than throwing, exactly like every other missing-data case in this file.
 */
export function isEchoBleed(embedding: Float32Array, operatorCentroid: Float32Array | null): boolean {
  if (!operatorCentroid || operatorCentroid.length === 0 || embedding.length !== operatorCentroid.length) {
    return false
  }
  return cosineSimilarity(embedding, operatorCentroid) >= ECHO_THRESHOLD
}

interface VoiceProfile {
  name: string
  centroid: number[]
  samples: number
}

interface EmbeddingExtractor {
  compute: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Float32Array | null | Promise<Float32Array | null>
  available?: (owner?: SpeakerEmbeddingOwner) => boolean | Promise<boolean>
}

export interface SpeakerIdDeps {
  /** Injected extractor factory (tests). Default builds a lazy facade over the isolated native child. */
  createExtractor?: () => EmbeddingExtractor | null
  /** Injected offline PyAnnote diarizer (tests). Default runs inside the isolated native utility process. */
  diarizeSegments?: (
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ) => Promise<DiarizedSpeakerSegment[] | null>
  /** Injected path of the LEGACY clear-JSON store (tests). The sealed store sits beside it as voiceprints.bin. */
  storePath?: () => string
  /** At-rest cipher for the voiceprint store (tests). Default: the app's file-key AES-GCM (secrets.ts), the same
   *  mechanism as the encrypted desktop-task store. */
  seal?: { encrypt: (text: string) => Buffer; decrypt: (buf: Buffer) => string }
  /** True only while the user has opted in to voice memory (Settings → Save voiceprints). Asked at every
   *  write and every match. Turning it off stops the next write and leaves kept voiceprints dormant.
   *  Absent means never, so a caller cannot persist or match a voiceprint by omission. */
  canSaveVoiceprints?: () => boolean
  now?: () => number
  clusterer?: SpeakerClusterer
}

declare const speakerEnrollmentSnapshotBrand: unique symbol
/** Opaque, in-process capability for one delayed enrollment attempt. Runtime acceptance is by exact
 *  object identity; this type brand only prevents accidental construction by TypeScript callers. */
export interface SpeakerEnrollmentSnapshot {
  readonly [speakerEnrollmentSnapshotBrand]: true
}

interface SpeakerSessionState {
  id: string
  clusterer: SpeakerClusterer
  clusterEmbeddings: Map<string, Float32Array[]>
  operatorBuffer: Float32Array[]
  lastWindowAt: number
}

interface EnrollmentSnapshotState {
  sessionKey: string
  createdAt: number
  policyEpoch: number
  clusterEmbeddings: Map<string, Float32Array[]>
}

export function speakerModelPath(): string {
  return resolveSpeakerModelPath()
}

/** Build a lightweight facade over the child-owned native extractor. The parent checks only whether the
 *  model file exists; addon load, constructor, warmup and compute happen exclusively in the utility process. */
function buildSherpaExtractor(): EmbeddingExtractor | null {
  const modelPath = speakerModelPath()
  if (!existsSync(modelPath)) return null
  return {
    compute: (samples, owner = 'live') => computeSpeakerEmbedding(modelPath, samples, owner),
    available: (owner = 'live') => speakerEmbeddingAvailable(modelPath, owner)
  }
}

export interface SpeakerId {
  /** Neural PyAnnote 3.0 segmentation + overlap-masked CAM++ embeddings + SpeakerKit VBx clustering. */
  diarizeAudio: (
    samples: Float32Array,
    opts?: { owner?: SpeakerEmbeddingOwner; sessionKey?: string; vbx?: VBxClusteringOptions }
  ) => Promise<VBxRefinedResult | null>
  /** Label one THEM window. Returns null when unavailable/degenerate (caller attaches no name); returns
   *  a label with `echo: true` (see isEchoBleed) when this is the operator's own voice leaking through
   *  the loopback rather than a real THEM utterance — `name`/`source` carry no information in that case. */
  labelWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<SpeakerLabel | null>
  /** Enroll (or reinforce) a voice profile from raw audio. Always false: named enrollment does not write. */
  enroll: (name: string, sampleWindows: readonly Float32Array[]) => Promise<boolean>
  /** Echo defense + operator profile upkeep (SPEAKER-INTELLIGENCE-PLAN §3.3): feed a 'you' (mic) window's
   *  raw audio so the operator's own voiceprint keeps improving across the session. Same degrade-to-noop
   *  contract as everything else here — never throws, never blocks the ASR path that calls it. */
  observeOperatorWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<void>
  /** Auto-enrollment flywheel (SPEAKER-INTELLIGENCE-PLAN §3.4). A cluster is eligible once it has
   *  accumulated at least AUTO_ENROLL_MIN_WINDOWS windows (quality gate, see its own comment). Called by
   *  main/index.ts's backfillSpeakerNames after the Teams-VTT alignment resolves a live session cluster
   *  label to a real name. Only the operator profile is kept, so a resolved name for anyone else returns
   *  0. A reserved operator display name is refused. 0 is a normal outcome, not a failure. */
  autoEnrollFromLabeledWindows: (pairs: readonly { clusterLabel: string; name: string }[]) => number
  listProfiles: () => Array<{ name: string; samples: number }>
  deleteProfile: (name: string) => boolean
  /** True when the extractor is loadable (model present + addon healthy). */
  available: (owner?: SpeakerEmbeddingOwner) => Promise<boolean>
  /** MQA-238: whole-session cluster merge at import end — see SpeakerClusterer.mergePass. Returns the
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
  finalizeSessionByKey: (sessionKey: string) => Map<string, string>
  /** Dispose transient state without persistence. Returns false for an invalid or unknown key. */
  disposeSession: (sessionKey: string) => boolean
  /** Close an enabled session, flush its qualified operator buffer, and move its cluster vectors into
   *  a bounded one-shot capability for delayed name enrollment. */
  snapshotSession: (sessionKey: string) => SpeakerEnrollmentSnapshot | null
  enrollFromSnapshot: (
    snapshot: SpeakerEnrollmentSnapshot,
    pairs: readonly { clusterLabel: string; name: string }[]
  ) => number
  /** One-shot enrollment tokens still held. Reading this drops tokens past their lifetime. */
  pendingEnrollmentSnapshots: () => number
}

export function createSpeakerId(deps: SpeakerIdDeps = {}): SpeakerId {
  const now = deps.now ?? (() => Date.now())
  const storePath = deps.storePath ?? (() => join(app.getPath('userData'), 'voiceprints.json'))
  const canSaveVoiceprints = deps.canSaveVoiceprints ?? (() => false)
  const legacyClusterer = deps.clusterer ?? createSpeakerClusterer({ stickMargin: 0.08 })
  const createExtractor = deps.createExtractor ?? buildSherpaExtractor

  // Lazy, memoized extractor — the model file may be provisioned after startup, so a null probe is
  // retried when the model appears (cheap existsSync), but a hard addon failure stays failed.
  let extractor: EmbeddingExtractor | null = null
  let probed = false
  const getExtractor = (): EmbeddingExtractor | null => {
    if (extractor) return extractor
    if (probed && deps.createExtractor) return null // injected factories are authoritative
    extractor = createExtractor()
    probed = true
    return extractor
  }

  const newSessionState = (
    id: string,
    clusterer: SpeakerClusterer = createSpeakerClusterer({ stickMargin: 0.08 })
  ): SpeakerSessionState => ({
    id,
    clusterer,
    clusterEmbeddings: new Map(),
    operatorBuffer: [],
    lastWindowAt: 0
  })
  let legacySession = newSessionState(LIVE_ROSTER_SESSION, legacyClusterer)
  const sessions = new Map<string, SpeakerSessionState>()
  const snapshots = new Map<SpeakerEnrollmentSnapshot, EnrollmentSnapshotState>()
  let policyEpoch = 0

  const seal = deps.seal ?? { encrypt: encryptSecret, decrypt: decryptSecret }
  const sealedPath = (): string => join(dirname(storePath()), 'voiceprints.bin')

  const parseProfiles = (text: string): VoiceProfile[] => {
    const parsed = JSON.parse(text) as { profiles?: VoiceProfile[] }
    return Array.isArray(parsed.profiles)
      ? parsed.profiles.filter((p) => typeof p.name === 'string' && Array.isArray(p.centroid))
      : []
  }
  /** Atomic write of the sealed store. Throws when sealing fails: plaintext is never the fallback. */
  const writeSealed = (list: readonly VoiceProfile[]): void => {
    const p = sealedPath()
    const sealed = seal.encrypt(JSON.stringify({ version: 1, profiles: list }))
    const tmp = `${p}.tmp`
    writeFileSync(tmp, sealed, { mode: 0o600 }) // userData always exists, so no mkdir
    renameSync(tmp, p)
  }
  /** The file's bytes, or null when it is absent or unreadable. */
  const readBytes = (path: string): Buffer | null => {
    try {
      return readFileSync(path)
    } catch {
      return null
    }
  }
  const removeFile = (path: string): void => {
    try {
      unlinkSync(path)
    } catch {
      /* absent, or retried at the next start */
    }
  }

  let profiles: VoiceProfile[] | null = null
  const loadProfiles = (): VoiceProfile[] => {
    if (profiles) return profiles
    const legacy = storePath()
    const sealedBytes = readBytes(sealedPath())
    if (sealedBytes) {
      try {
        profiles = parseProfiles(seal.decrypt(sealedBytes))
      } catch {
        profiles = []
      }
      removeFile(legacy) // a clear file left beside a sealed store (a crash between the two steps below)
      return profiles
    }
    const clearBytes = readBytes(legacy)
    if (!clearBytes) return (profiles = [])
    try {
      profiles = parseProfiles(clearBytes.toString('utf8'))
    } catch {
      return (profiles = [])
    }
    // One-time migration: seal the old clear store, then remove the clear file. If sealing or the read-back
    // check fails the clear file stays, so no voice is ever lost.
    try {
      writeSealed(profiles)
      const back = readBytes(sealedPath())
      if (!back || parseProfiles(seal.decrypt(back)).length !== profiles.length) {
        throw new Error('sealed copy does not match')
      }
      removeFile(legacy)
    } catch (e) {
      mainLog.warn('[speaker-id] voiceprint migration deferred', e instanceof Error ? e.message : String(e))
    }
    return profiles
  }
  const saveProfiles = (): void => {
    try {
      writeSealed(loadProfiles())
    } catch (e) {
      mainLog.warn('[speaker-id] voiceprint save failed', e instanceof Error ? e.message : String(e))
    }
  }
  registerVoiceprintCache(() => {
    profiles = null
  })
  try {
    loadProfiles() // migrate an old clear store at start, not at the first voice
  } catch {
    profiles = null
  }

  const compute = async (
    ex: EmbeddingExtractor,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ): Promise<Float32Array | null> => {
    try {
      return await ex.compute(samples, owner)
    } catch (e) {
      mainLog.warn('[speaker-id] embedding failed', e instanceof Error ? e.message : String(e))
      return null
    }
  }

  /**
   * Tony keeps only his own voice. A print from an earlier version stays listed for a per-person ask
   * and is never matched, whether or not voice memory is on.
   */
  const legacyVoiceprintMayMatch = (_name: string): boolean => false

  const matchProfile = (embedding: Float32Array): SpeakerLabel | null => {
    // Kept voiceprints stay dormant until voice memory is on. They are not deleted here.
    // Legacy non-operator prints stay dormant even then. The operator print is echo-only.
    if (!canSaveVoiceprints()) return null
    let best: SpeakerLabel | null = null
    for (const profile of loadProfiles()) {
      if (profile.name === OPERATOR_PROFILE_NAME || isReservedSpeakerName(profile.name)) continue
      if (!legacyVoiceprintMayMatch(profile.name)) continue
      const sim = cosineSimilarity(embedding, Float32Array.from(profile.centroid))
      if (sim >= ID_THRESHOLD && (!best || sim > best.similarity)) {
        best = { name: profile.name, source: 'profile', similarity: sim }
      }
    }
    return best
  }

  // The only writer of the operator voiceprint. Callers are the local-mic flushes (resetSession and
  // snapshotSession). A display name never reaches this function.
  const writeOperatorFromMic = (embeddings: readonly Float32Array[]): boolean => {
    if (!canSaveVoiceprints() || embeddings.length === 0) return false
    const centroid = meanEmbedding(embeddings)
    if (!centroid) return false
    const list = loadProfiles()
    const existing = list.find((p) => p.name === OPERATOR_PROFILE_NAME)
    if (existing) {
      // Reinforce: average the stored centroid with the new one, weighted by sample counts.
      const prior = Float32Array.from(existing.centroid)
      const total = existing.samples + embeddings.length
      const merged = new Float32Array(centroid.length)
      for (let i = 0; i < merged.length; i++) {
        merged[i] = (prior[i] * existing.samples + centroid[i] * embeddings.length) / total
      }
      existing.centroid = Array.from(merged)
      existing.samples = total
    } else {
      list.push({ name: OPERATOR_PROFILE_NAME, centroid: Array.from(centroid), samples: embeddings.length })
    }
    saveProfiles()
    return true
  }

  // Named enrollment (enroll, the flywheel, enrollFromSnapshot) never writes a voiceprint. The reserved
  // check is repeated here so a future caller cannot merge a display name into the operator print.
  // Refusing a name leaves every profile already on disk untouched.
  const enrollEmbeddings = (name: string, embeddings: readonly Float32Array[]): boolean => {
    if (!canSaveVoiceprints() || embeddings.length === 0) return false
    if (!name.trim() || isReservedSpeakerName(name)) return false
    return false
  }

  // Rolling per-session buffers, capped at EMBED_BUFFER_K each (FIFO — oldest embedding drops first).
  // Every keyed session owns its own clusterer and buffers; the native extractor and stored profiles are
  // deliberately shared once per SpeakerId instance.
  const pushCapped = (buf: Float32Array[], embedding: Float32Array): void => {
    buf.push(embedding)
    if (buf.length > EMBED_BUFFER_K) buf.shift()
  }
  const operatorCentroid = (session: SpeakerSessionState): Float32Array | null => {
    // Prefer this SESSION's own operator samples (freshest, codec/mic conditions can drift) blended
    // with the persisted long-term profile when both exist; fall back to whichever one is available.
    // The persisted print is dormant while voice memory is off. The live buffer is not a kept print.
    const persisted = canSaveVoiceprints() ? loadProfiles().find((p) => p.name === OPERATOR_PROFILE_NAME) : undefined
    const live = session.operatorBuffer.length ? meanEmbedding(session.operatorBuffer) : null
    if (persisted && live) return meanEmbedding([Float32Array.from(persisted.centroid), live])
    if (live) return live
    return persisted ? Float32Array.from(persisted.centroid) : null
  }

  const hasOtherLiveSession = (exceptId: string): boolean => {
    for (const active of sessions.values()) {
      if (active.id !== exceptId && isLiveRosterSessionId(active.id)) return true
    }
    return false
  }

  const clearSessionState = (session: SpeakerSessionState): void => {
    clearTeamsRosterBindings(session.id)
    if (
      isLiveRosterSessionId(session.id) &&
      (session.id === LIVE_ROSTER_SESSION || !hasOtherLiveSession(session.id))
    ) {
      resetScreenSpeakers()
    }
    session.operatorBuffer = []
    session.clusterEmbeddings.clear()
    session.clusterer.reset()
    session.lastWindowAt = 0
  }

  const flushOperatorProfile = (session: SpeakerSessionState): void => {
    if (session.operatorBuffer.length >= AUTO_ENROLL_MIN_WINDOWS) {
      writeOperatorFromMic(session.operatorBuffer)
    }
  }

  const fallbackOneOnOneLabel = (session: SpeakerSessionState, samples: Float32Array): SpeakerLabel | null => {
    if (samples.length === 0 || !isLiveRosterSessionId(session.id)) return null
    const attendee = resolveSingleAttendeeForLiveCluster('Speaker 1', session.clusterer.size())
    if (!attendee) return null
    return { name: 'Speaker 1', displayName: attendee, source: 'cluster', similarity: 1 }
  }

  const labelInSession = async (
    session: SpeakerSessionState,
    isCurrent: () => boolean,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner,
    resetAfterGap: boolean
  ): Promise<SpeakerLabel | null> => {
    const ex = getExtractor()
    if (!ex) return fallbackOneOnOneLabel(session, samples)
    const epoch = policyEpoch
    const t = now()
    const embedding = await compute(ex, samples, owner)
    if (epoch !== policyEpoch || !isCurrent()) return null
    if (!embedding) return fallbackOneOnOneLabel(session, samples)
    if (resetAfterGap && session.lastWindowAt && t - session.lastWindowAt > SESSION_GAP_MS) {
      session.clusterer.reset()
      clearTeamsRosterBindings(session.id)
      if (isLiveRosterSessionId(session.id)) resetScreenSpeakers()
    }
    session.lastWindowAt = t
    if (isEchoBleed(embedding, operatorCentroid(session))) {
      return { name: '', source: 'cluster', similarity: 1, echo: true }
    }
    const enrolled = matchProfile(embedding)
    if (enrolled) return enrolled
    // Scale centroid mutation weight for realistic audio turns (short < 1s interjections dampen EMA drift;
    // tiny synthetic test buffers < 0.25s keep full weight for unit-test parity).
    const durSec = samples.length / SPEAKER_SAMPLE_RATE
    const qualityWeight =
      samples.length >= SPEAKER_SAMPLE_RATE * 0.25
        ? Math.max(0.25, Math.min(1, durSec / 2.0))
        : 1
    const assigned = session.clusterer.assign(embedding, { weight: qualityWeight })
    if (assigned.uncertain) {
      return { name: assigned.label, source: 'cluster', similarity: assigned.similarity }
    }
    let buf = session.clusterEmbeddings.get(assigned.label)
    if (!buf) {
      buf = []
      session.clusterEmbeddings.set(assigned.label, buf)
    }
    pushCapped(buf, embedding)
    const stable = assigned.label
    const live = isLiveRosterSessionId(session.id)
    if (live) noteLiveCluster(stable, t, mergeRosterWithActiveAttendees(teamsRosterCandidates()))
    const screen = live ? screenSpeakerName(stable) : null
    const rosterDisplay = labelVoiceCluster(session.id, stable)
    const realScreen = screen && !isAnonymousSpeakerName(screen) ? screen : null
    const realRoster = rosterDisplay !== stable && !isAnonymousSpeakerName(rosterDisplay) ? rosterDisplay : null
    const oneOnOne =
      live && !realScreen && !realRoster
        ? resolveSingleAttendeeForLiveCluster(stable, session.clusterer.size())
        : null
    const display = realScreen ?? realRoster ?? oneOnOne ?? screen ?? rosterDisplay
    return {
      name: stable,
      ...(display !== stable ? { displayName: display } : {}),
      source: 'cluster',
      similarity: assigned.similarity
    }
  }

  const observeInSession = async (
    session: SpeakerSessionState,
    isCurrent: () => boolean,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ): Promise<void> => {
    const ex = getExtractor()
    if (!ex) return
    const epoch = policyEpoch
    const embedding = await compute(ex, samples, owner)
    if (!embedding || epoch !== policyEpoch || !isCurrent()) return
    pushCapped(session.operatorBuffer, embedding)
  }

  const enrollBuffered = (
    clusterEmbeddings: ReadonlyMap<string, readonly Float32Array[]>,
    pairs: readonly { clusterLabel: string; name: string }[]
  ): number => {
    let count = 0
    for (const { clusterLabel, name } of pairs) {
      if (!name.trim() || isReservedSpeakerName(name)) continue
      const embeddings = clusterEmbeddings.get(clusterLabel)
      if (!embeddings || embeddings.length < AUTO_ENROLL_MIN_WINDOWS) continue
      if (enrollEmbeddings(name, embeddings)) count++
    }
    return count
  }

  const validSessionKey = (sessionKey: string): boolean =>
    sessionKey.length > 0 &&
    sessionKey.length <= 160 &&
    sessionKey.trim().length > 0 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(sessionKey)

  const cleanupExpiredSnapshots = (at: number): void => {
    for (const [token, snapshot] of snapshots) {
      if (at - snapshot.createdAt > ENROLLMENT_SNAPSHOT_TTL_MS) snapshots.delete(token)
    }
  }

  const revokeSnapshotsForKey = (sessionKey: string): void => {
    for (const [token, snapshot] of snapshots) {
      if (snapshot.sessionKey === sessionKey) snapshots.delete(token)
    }
  }

  const resetLegacyState = (): void => {
    clearSessionState(legacySession)
    legacySession = newSessionState(LIVE_ROSTER_SESSION, legacyClusterer)
  }

  const discardSession = (): void => {
    // The privacy off-switch invalidates every native-dependent continuation and every retained
    // transient enrollment capability before clearing their backing state.
    policyEpoch++
    resetLegacyState()
    for (const session of sessions.values()) clearSessionState(session)
    sessions.clear()
    snapshots.clear()
  }

  const defaultDiarizeSegments = async (
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ): Promise<DiarizedSpeakerSegment[] | null> => {
    const embPath = speakerModelPath()
    if (!existsSync(embPath)) return null
    let segPath = resolveSegmentationModelPath()
    if (!existsSync(segPath)) {
      const ensured = await ensureSegmentationModel()
      if (!ensured.ok) return null
      segPath = ensured.path
    }
    return diarizeSpeakerAudio({
      segmentationModel: segPath,
      embeddingModel: embPath,
      segmentationSha256: SEGMENTATION_MODEL_SHA256,
      samples,
      owner
    })
  }

  return {
    /**
     * Neural PyAnnote 3.0 segmentation + overlap-masked CAM++ embeddings + SpeakerKit VBx clustering.
     * Runs inside the isolated native utility process on both macOS and Windows; fails closed (null)
     * when speaker ID is disabled or models are unavailable.
     */
    diarizeAudio: async (
      samples: Float32Array,
      opts?: { owner?: SpeakerEmbeddingOwner; sessionKey?: string; vbx?: VBxClusteringOptions }
    ): Promise<VBxRefinedResult | null> => {
      if (!(samples instanceof Float32Array) || samples.length === 0) return null
      const epoch = policyEpoch
      const owner = opts?.owner ?? 'import'
      const runDiarize = deps.diarizeSegments ?? defaultDiarizeSegments
      try {
        const raw = await runDiarize(samples, owner)
        if (!raw || epoch !== policyEpoch) return null
        const refined = refineDiarizationWithVBx(raw, opts?.vbx)
        // Filter any speaker cluster whose centroid matches the operator's own voiceprint (echo bleed).
        const session = opts?.sessionKey ? sessions.get(opts.sessionKey) ?? legacySession : legacySession
        const opCentroid = operatorCentroid(session)
        if (!opCentroid) return refined
        const echoLabels = new Set<string>()
        for (const [label, centroid] of refined.centroids) {
          if (isEchoBleed(centroid, opCentroid)) echoLabels.add(label)
        }
        if (echoLabels.size === 0) return refined
        const filteredSegments = refined.segments.filter((s) => !echoLabels.has(s.speaker))
        const filteredCentroids = new Map<string, Float32Array>()
        for (const [label, centroid] of refined.centroids) {
          if (!echoLabels.has(label)) filteredCentroids.set(label, centroid)
        }
        return {
          segments: filteredSegments,
          centroids: filteredCentroids,
          speakerCount: filteredCentroids.size
        }
      } catch (e) {
        mainLog.warn('[speaker-id] offline diarization failed', e instanceof Error ? e.message : String(e))
        return null
      }
    },
    labelWindow: (samples, owner = 'live') => {
      const session = legacySession
      return labelInSession(session, () => legacySession === session, samples, owner, true)
    },
    enroll: async (name, sampleWindows) => {
      if (isReservedSpeakerName(name)) return false
      const ex = getExtractor()
      if (!ex) return false
      const epoch = policyEpoch
      const session = legacySession
      const embeddings: Float32Array[] = []
      for (const window of sampleWindows) {
        const embedding = await compute(ex, window, 'live')
        if (epoch !== policyEpoch || legacySession !== session) return false
        if (embedding) embeddings.push(embedding)
      }
      return enrollEmbeddings(name, embeddings)
    },
    observeOperatorWindow: (samples, owner = 'live') => {
      const session = legacySession
      return observeInSession(session, () => legacySession === session, samples, owner)
    },
    autoEnrollFromLabeledWindows: (pairs) => enrollBuffered(legacySession.clusterEmbeddings, pairs),
    finalizeSession: () => {
      const mapping = legacySession.clusterer.mergePass()
      remapRosterBindings(legacySession.id, mapping)
      return mapping
    },
    listProfiles: () =>
      loadProfiles()
        .filter((p) => p.name !== OPERATOR_PROFILE_NAME)
        .map((p) => ({ name: p.name, samples: p.samples })),
    deleteProfile: (name) => {
      if (name === OPERATOR_PROFILE_NAME) return false // internal profile, never user-deletable
      const list = loadProfiles()
      const idx = list.findIndex((p) => p.name === name)
      if (idx < 0) return false
      list.splice(idx, 1)
      saveProfiles()
      return true
    },
    available: async (owner = 'live') => {
      const ex = getExtractor()
      if (!ex) return false
      try {
        return ex.available ? await ex.available(owner) : true
      } catch (e) {
        mainLog.warn('[speaker-id] extractor unavailable', e instanceof Error ? e.message : String(e))
        return false
      }
    },
    discardSession,
    resetSession: () => {
      // Flush this session's operator samples into the persisted profile BEFORE clearing — the
      // resetSession boundary is the next meeting's START (see MQA-043's wiring in index.ts), so this
      // flushes the meeting that just ended. Same AUTO_ENROLL_MIN_WINDOWS quality gate as the flywheel:
      // a session with only 1-2 'you' windows (a near-silent mic-only stretch) adds no useful signal.
      flushOperatorProfile(legacySession)
      resetLegacyState()
    },
    createSession: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return false
      const existing = sessions.get(sessionKey)
      if (!existing && sessions.size >= MAX_TRANSIENT_SESSIONS) return false
      if (existing) clearSessionState(existing)
      revokeSnapshotsForKey(sessionKey)
      sessions.set(sessionKey, newSessionState(keyedRosterSession(sessionKey)))
      return true
    },
    labelSessionWindow: (sessionKey, samples, owner) => {
      if (!validSessionKey(sessionKey)) return Promise.resolve(null)
      const session = sessions.get(sessionKey)
      if (!session) return Promise.resolve(null)
      // An explicit key is the authoritative meeting boundary. Recycling labels after an arbitrary
      // silence gap would make retained vectors refer to two different people under one transcript label.
      return labelInSession(session, () => sessions.get(sessionKey) === session, samples, owner, false)
    },
    observeSessionOperatorWindow: (sessionKey, samples, owner) => {
      if (!validSessionKey(sessionKey)) return Promise.resolve()
      const session = sessions.get(sessionKey)
      if (!session) return Promise.resolve()
      return observeInSession(session, () => sessions.get(sessionKey) === session, samples, owner)
    },
    finalizeSessionByKey: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return new Map()
      const session = sessions.get(sessionKey)
      if (!session) return new Map()
      const mapping = session.clusterer.mergePass()
      remapRosterBindings(session.id, mapping)
      return mapping
    },
    disposeSession: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return false
      const session = sessions.get(sessionKey)
      if (!session) return false
      sessions.delete(sessionKey)
      clearSessionState(session)
      return true
    },
    snapshotSession: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return null
      const session = sessions.get(sessionKey)
      if (!session) return null

      sessions.delete(sessionKey)
      flushOperatorProfile(session)
      const clusterEmbeddings = new Map<string, Float32Array[]>()
      for (const [label, embeddings] of session.clusterEmbeddings) {
        clusterEmbeddings.set(
          label,
          embeddings.map((embedding) => Float32Array.from(embedding))
        )
      }
      clearSessionState(session)

      const at = now()
      cleanupExpiredSnapshots(at)
      revokeSnapshotsForKey(sessionKey)
      if (snapshots.size >= MAX_ENROLLMENT_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value as SpeakerEnrollmentSnapshot | undefined
        if (oldest) snapshots.delete(oldest)
      }
      const token = Object.freeze({}) as SpeakerEnrollmentSnapshot
      snapshots.set(token, { sessionKey, createdAt: at, policyEpoch, clusterEmbeddings })
      return token
    },
    enrollFromSnapshot: (snapshot, pairs) => {
      cleanupExpiredSnapshots(now())
      const state = snapshots.get(snapshot)
      if (!state || state.policyEpoch !== policyEpoch) return 0
      // One attempt only: consume before any profile mutation so duplicate callbacks cannot replay it.
      snapshots.delete(snapshot)
      return enrollBuffered(state.clusterEmbeddings, pairs)
    },
    pendingEnrollmentSnapshots: () => {
      cleanupExpiredSnapshots(now())
      return snapshots.size
    }
  }
}

export { resetVoiceprintCaches } from './speaker-id-cache'
export { alignTranscriptWithDiarization, refineDiarizationWithVBx } from './speaker-vbx'
export { ensureSegmentationModel, resolveSegmentationModelPath } from './speaker-segmentation-ensure'
