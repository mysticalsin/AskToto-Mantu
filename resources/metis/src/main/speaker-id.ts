/**
 * speaker-id.ts: live "who's speaking" for the THEM loopback channel (SPEAKER-INTELLIGENCE-PLAN §3).
 *
 * Glue between three parts, each independently replaceable:
 *  - a speaker embedding extractor (the same N-API addon the speech engine already ships, so no new native
 *    dependency, identical on macOS and Windows) turning each ≤6s VAD turn into a voice embedding;
 *  - the sealed voiceprint store (speaker-voiceprint-store.ts): at most the owner's own print, plus the voices kept
 *    from earlier versions as per-person legacy entries;
 *  - the pure session clusterer (speaker-cluster.ts) labelling un-enrolled voices "Speaker N".
 *
 * Resolution order per THEM window: echo-bleed check against the owner's own voice (see isEchoBleed below) → a
 * kept legacy voice (cosine ≥ ID_THRESHOLD) → session cluster label. Everything degrades to null (no label) when the
 * model is missing, the addon fails to load, or the embedding is degenerate: a missing label must never break
 * transcription, exactly like the OCR helper.
 *
 * Voiceprint policy (docs/design/SPEAKER-ID-DESIGN.md):
 *  - Only the owner's print is ever learned, never anyone else's. It is written at the end of a meeting, only while
 *    the owner's consent is granted (SpeakerIdDeps.ownerVoiceConsented) and only from the mic voice that was confirmed
 *    as the owner (one voice held 90% or more of the mic speech), through the quality gate below.
 *  - Every print carries the stamp of the voice model that made it and is used only while the stamp matches the
 *    installed, pinned model (speaker-model-stamp.ts).
 *  - A voice from an earlier version is dormant: it names people only when the user marked it Keep and Voice memory is
 *    on. Voice memory never adds anyone.
 *  - A rename, a transcript backfill or a kept meeting never enrols a voice.
 * Embeddings and prints never leave the machine. The owner's print doubles as echo defense: the loopback ('them')
 * channel plays back whatever the mic just captured, so a THEM window that is the owner's own voice must not be
 * labelled as the other person.
 */
import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { mainLog } from './logger'
import { decryptSecret, encryptSecret } from './secrets'
import { analyzeSpeakerWindow, computeSpeakerEmbedding, speakerEmbeddingAvailable } from './speaker-embedding-client'
import { registerVoiceprintCache } from './speaker-id-cache'
import { SPEAKER_SAMPLE_RATE, SpeakerHelperLostError, type SpeakerEmbeddingOwner } from './speaker-embedding-protocol'
import {
  CLUSTER_THRESHOLD,
  createSpeakerClusterer,
  cosineSimilarity,
  meanEmbedding,
  type SpeakerClusterer
} from './speaker-cluster'
import { modelStamp } from './speaker-model-stamp'
import { dominantSpeaker, labelConfidence, UNSURE, type SpeakerWindowAnalysis } from './speaker-turns'
import { isEchoBleed, pickVoice, type PickedVoice } from './speaker-voice-pick'
import { createMicOwnerTracker, type ActiveSystemVoice, type MicOwnerTracker, type OwnerChange } from './speaker-mic-owner'
import {
  MIC_ACTIVE_MS,
  MIC_BLEED_THRESHOLD,
  assignRoomVoice,
  clusterLabelShown,
  micSpeechMs,
  micVerdictLabel,
  rememberSystemVoice,
  shownOwnerChange
} from './speaker-mic-session'
import {
  LIVE_MERGE_EVERY,
  LIVE_MERGE_THRESHOLD,
  mergeSessionClusters,
  type MergeableSession
} from './speaker-session-merge'
import {
  createVoiceprintStore,
  LEGACY_OPERATOR_ID,
  type LegacyPrint,
  type StoredPrint,
  type VoiceprintStoreDeps
} from './speaker-voiceprint-store'
import type { SpeakerEnrollmentSnapshot, SpeakerId, SpeakerLabel } from './speaker-id-types'
import {
  carryNamesOver,
  clearRenameState,
  displayName,
  exportPrints,
  newRenameState,
  renameSpeaker,
  type RenamableSession
} from './speaker-rename'

/** Minimum cosine similarity for a kept-voice match. Deliberately above the session-cluster
 *  threshold (0.5): claiming "this is Jane" needs more evidence than "same unnamed voice as before". */
const ID_THRESHOLD = 0.55
/** Backward-compatible unkeyed API only: this silence gap infers a new meeting. Explicit keyed sessions
 *  use their create/dispose boundary instead, so transcript labels can never be recycled mid-session. */
const SESSION_GAP_MS = 30 * 60_000
/** Rolling per-cluster / per-operator embedding buffer size (the owner's voice and echo defense both use
 *  this). Small on purpose: more than a handful of same-voice embeddings adds no useful signal to a cosine centroid. */
const EMBED_BUFFER_K = 8
/** Quality gate for learning the owner's print: the confirmed owner cluster must have accumulated this many
 *  windows. A cluster with 1-2 stray windows is exactly the drift/fragment noise speaker-cluster.ts's own
 *  mergePass exists to mop up, not real evidence about a person's voice. */
const OWNER_MIN_WINDOWS = 3
/** Solo rule: one mic voice that held at least this share of the mic speech is the confirmed owner. */
const OWNER_SOLO_SHARE = 0.9
/** Hard caps for transient, identity-bound state. Refusing a fifth active session is safer than
 *  silently evicting a live meeting; closed snapshots may evict their oldest predecessor because a
 *  missed enrichment is safer than attributing a voiceprint to the wrong meeting. */
const MAX_TRANSIENT_SESSIONS = 4
const MAX_ENROLLMENT_SNAPSHOTS = 4
const ENROLLMENT_SNAPSHOT_TTL_MS = SESSION_GAP_MS

export type {
  LegacyVoice,
  SpeakerEnrollmentSnapshot,
  SpeakerId,
  SpeakerLabel,
  SpeakerRenameOutcome,
  SpeakerSessionPrint
} from './speaker-id-types'

interface EmbeddingExtractor {
  compute: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Float32Array | null | Promise<Float32Array | null>
  /** Who speaks when in one window, with one embedding per voice. Absent when the segmentation model is missing. */
  analyze?: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<SpeakerWindowAnalysis | null>
  available?: (owner?: SpeakerEmbeddingOwner) => boolean | Promise<boolean>
  /** A new meeting starts: forget that the helper was lost, so window analysis is tried again. */
  startSession?: () => void
}

export interface SpeakerIdDeps {
  /** Injected extractor factory (tests). Default builds a lazy facade over the isolated native child. */
  createExtractor?: () => EmbeddingExtractor | null
  /** Injected path of the LEGACY clear-JSON store (tests). The sealed store sits beside it as voiceprints.bin. */
  storePath?: () => string
  /** At-rest cipher for the voiceprint store (tests). Default: the app's file-key AES-GCM (secrets.ts), the same
   *  mechanism as the encrypted desktop-task store. */
  seal?: { encrypt: (text: string) => Buffer; decrypt: (buf: Buffer) => string }
  /** True only while the owner has consented to Métis learning their voice. Asked at every read and write. Absent
   *  means never, so a caller cannot learn a print by omission. */
  ownerVoiceConsented?: () => boolean
  /** True while Voice memory is on: voices kept from earlier versions may then name people. Absent means off. */
  voiceMemoryOn?: () => boolean
  /** The stamp of the installed voice model, null when it is missing or not the pinned one. Default: the checksum of
   *  the installed embedding.onnx. */
  modelSha?: () => Promise<string | null>
  audit?: VoiceprintStoreDeps['audit']
  now?: () => number
  clusterer?: SpeakerClusterer
}

/** The mic voices of one meeting, clustered on their own: which one is the owner is decided from these. */
interface MicState extends MergeableSession {
  /** Samples of mic speech per cluster label. */
  weight: Map<string, number>
}

interface SpeakerSessionState extends RenamableSession {
  operatorBuffer: Float32Array[]
  mic: MicState
  /** Loopback voices heard lately, so a microphone window of one of them is bleed. */
  systemActive: ActiveSystemVoice[]
  micOwner: MicOwnerTracker
  lastWindowAt: number
  /** Labelled THEM windows so far, for the live merge cadence. */
  windows: number
}

interface EnrollmentSnapshotState {
  sessionKey: string
  createdAt: number
  policyEpoch: number
}

function speakerModelFile(name: string): string {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'models')
    : join(findRepoRoot(__dirname), 'resources', 'models')
  return join(base, 'speaker', name)
}

export function speakerModelPath(): string {
  return speakerModelFile('embedding.onnx')
}

export function speakerSegmentationPath(): string {
  return speakerModelFile('segmentation.onnx')
}

function findRepoRoot(startDir: string): string {
  let dir = startDir
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return startDir
}

/** Build a lightweight facade over the child-owned native extractor. The parent checks only whether the
 *  model file exists; addon load, constructor, warmup and compute happen exclusively in the utility process. */
function buildSherpaExtractor(): EmbeddingExtractor | null {
  const modelPath = speakerModelPath()
  if (!existsSync(modelPath)) return null
  // Window analysis needs the segmentation model too. Without it analyze() answers null and the caller keeps
  // today's whole-window embedding. Async probe, remembered once found, retried while absent.
  const segmentationPath = speakerSegmentationPath()
  let segmentationFound = false
  const hasSegmentation = async (): Promise<boolean> => {
    if (segmentationFound) return true
    segmentationFound = await access(segmentationPath).then(
      () => true,
      () => false
    )
    return segmentationFound
  }
  // One timed-out or crashed analysis ends window analysis for this extractor: every later window would wait the
  // full budget again on a helper restarted with cold models. Labels fall back to the whole-window embedding.
  // The next meeting starts with a fresh try (startSession).
  let helperLost = false
  return {
    startSession: () => {
      helperLost = false
    },
    compute: (samples, owner = 'live') => computeSpeakerEmbedding(modelPath, samples, owner),
    analyze: async (samples, owner = 'live') => {
      if (helperLost || !(await hasSegmentation())) return null
      try {
        return await analyzeSpeakerWindow(modelPath, segmentationPath, samples, owner)
      } catch (error) {
        if (error instanceof SpeakerHelperLostError) helperLost = true
        throw error
      }
    },
    available: (owner = 'live') => speakerEmbeddingAvailable(modelPath, owner)
  }
}

export function createSpeakerId(deps: SpeakerIdDeps = {}): SpeakerId {
  const now = deps.now ?? (() => Date.now())
  const storePath = deps.storePath ?? (() => join(app.getPath('userData'), 'voiceprints.json'))
  const ownerVoiceConsented = deps.ownerVoiceConsented ?? (() => false)
  const voiceMemoryOn = deps.voiceMemoryOn ?? (() => false)
  const modelSha = deps.modelSha ?? (() => modelStamp(speakerModelPath()))
  const legacyClusterer = deps.clusterer ?? createSpeakerClusterer()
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

  const newSessionState = (clusterer: SpeakerClusterer = createSpeakerClusterer()): SpeakerSessionState => {
    const session: SpeakerSessionState = {
      clusterer,
      clusterEmbeddings: new Map(),
      merged: new Map(),
      ...newRenameState(),
      operatorBuffer: [],
      mic: { clusterer: createSpeakerClusterer(), clusterEmbeddings: new Map(), merged: new Map(), weight: new Map() },
      systemActive: [],
      micOwner: null as unknown as MicOwnerTracker,
      lastWindowAt: 0,
      windows: 0
    }
    session.micOwner = createMicOwnerTracker({
      threshold: ID_THRESHOLD,
      bleedThreshold: MIC_BLEED_THRESHOLD,
      activeMs: MIC_ACTIVE_MS,
      now,
      roomLabel: (embedding) => assignRoomVoice(session, embedding, EMBED_BUFFER_K)
    })
    return session
  }
  let legacySession = newSessionState(legacyClusterer)
  const sessions = new Map<string, SpeakerSessionState>()
  const snapshots = new Map<SpeakerEnrollmentSnapshot, EnrollmentSnapshotState>()
  let policyEpoch = 0

  const store = createVoiceprintStore({
    path: storePath,
    seal: deps.seal ?? { encrypt: encryptSecret, decrypt: decryptSecret },
    modelSha,
    audit: deps.audit ?? (() => undefined),
    warn: (message, e) => mainLog.warn(`[speaker-id] ${message}`, e instanceof Error ? e.message : String(e))
  })
  registerVoiceprintCache(() => store.invalidate())

  // The stamp of the installed model, asked again at every meeting start so a model provisioned later is seen.
  let stamp: string | null | undefined
  let stampPending: Promise<void> = Promise.resolve()
  const refreshStamp = (): void => {
    stampPending = modelSha().then(
      (sha) => void (stamp = sha),
      () => void (stamp = null)
    )
  }
  refreshStamp()
  void store.ready().catch(() => undefined) // moves a store of an earlier version at start, not at the first voice
  const usable = (print: StoredPrint): boolean => stamp != null && print.modelSha === stamp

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

  /** Window analysis, or null when the extractor has none, declines, or throws (the caller then embeds the whole window). */
  const analyse = async (
    ex: EmbeddingExtractor,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner
  ): Promise<SpeakerWindowAnalysis | null> => {
    if (!ex.analyze) return null
    try {
      return await ex.analyze(samples, owner)
    } catch (e) {
      mainLog.warn('[speaker-id] window analysis failed', e instanceof Error ? e.message : String(e))
      return null
    }
  }

  /** The owner's print: only while consent is granted and the print was made by the installed model. */
  const ownerPrint = (): Float32Array | null => {
    const owner = ownerVoiceConsented() ? store.load().owner : null
    return owner && usable(owner) ? Float32Array.from(owner.centroid) : null
  }
  /** Voices from earlier versions that may name people now: kept, Voice memory on, same model. */
  const keptLegacy = (): LegacyPrint[] =>
    voiceMemoryOn() ? store.load().legacy.filter((p) => p.decision === 'keep' && usable(p)) : []

  const matchProfile = (embedding: Float32Array): Pick<SpeakerLabel, 'name' | 'source' | 'similarity'> | null => {
    let best: Pick<SpeakerLabel, 'name' | 'source' | 'similarity'> | null = null
    for (const profile of keptLegacy()) {
      if (profile.id === LEGACY_OPERATOR_ID) continue // never a candidate for a THEM label
      const sim = cosineSimilarity(embedding, Float32Array.from(profile.centroid))
      if (sim >= ID_THRESHOLD && (!best || sim > best.similarity)) {
        best = { name: profile.label, source: 'profile', similarity: sim }
      }
    }
    return best
  }

  /** Read-only: the kept voice or session cluster this voice already belongs to. Never opens a cluster. */
  const knownVoiceName = (session: SpeakerSessionState, embedding: Float32Array): string | null => {
    const profile = matchProfile(embedding)
    if (profile) return profile.name
    let best: { label: string; similarity: number } | null = null
    for (const label of session.clusterEmbeddings.keys()) {
      const centroid = session.clusterer.centroid(label)
      const similarity = centroid ? cosineSimilarity(embedding, centroid) : 0
      if (similarity >= CLUSTER_THRESHOLD && (!best || similarity > best.similarity)) best = { label, similarity }
    }
    return best?.label ?? null
  }

  // Rolling per-session buffers, capped at EMBED_BUFFER_K each (FIFO — oldest embedding drops first).
  // Every keyed session owns its own clusterer and buffers; the native extractor and the voiceprint store are
  // deliberately shared once per SpeakerId instance.
  const pushCapped = (buf: Float32Array[], embedding: Float32Array): void => {
    buf.push(embedding)
    if (buf.length > EMBED_BUFFER_K) buf.shift()
  }
  const operatorCentroid = (session: SpeakerSessionState): Float32Array | null => {
    // Prefer this SESSION's own mic samples (freshest, as codec/mic conditions can drift) blended with the owner's
    // stored print when both exist; fall back to whichever one is available. A voice kept from an earlier version
    // guards the echo only when it was kept and Voice memory is on.
    const legacy = keptLegacy().find((p) => p.id === LEGACY_OPERATOR_ID)
    const stored = ownerPrint() ?? (legacy ? Float32Array.from(legacy.centroid) : null)
    const live = session.operatorBuffer.length ? meanEmbedding(session.operatorBuffer) : null
    if (stored && live) return meanEmbedding([stored, live])
    return live ?? stored
  }

  const clearSessionState = (session: SpeakerSessionState): void => {
    session.operatorBuffer = []
    session.clusterEmbeddings.clear()
    session.clusterer.reset()
    session.merged.clear()
    clearRenameState(session)
    session.mic.clusterer.reset()
    session.mic.clusterEmbeddings.clear()
    session.mic.merged.clear()
    session.mic.weight.clear()
    session.systemActive.length = 0
    session.micOwner.reset()
    session.lastWindowAt = 0
    session.windows = 0
  }

  /** The windows of the one mic voice that held OWNER_SOLO_SHARE or more of the meeting's mic speech, or null. */
  const soloOwnerWindows = (session: SpeakerSessionState): Float32Array[] | null => {
    const { mic } = session
    for (const [from, into] of mergeSessionClusters(mic, CLUSTER_THRESHOLD, EMBED_BUFFER_K)) {
      mic.weight.set(into, (mic.weight.get(into) ?? 0) + (mic.weight.get(from) ?? 0))
      mic.weight.delete(from)
    }
    const total = [...mic.weight.values()].reduce((sum, w) => sum + w, 0)
    for (const [label, weight] of mic.weight) {
      const windows = mic.clusterEmbeddings.get(label) ?? []
      if (total > 0 && weight / total >= OWNER_SOLO_SHARE) return windows.length >= OWNER_MIN_WINDOWS ? windows : null
    }
    return null
  }

  /** The one way a voiceprint is learned: at the end of a meeting, with consent, from the confirmed owner voice only. */
  const learnOwner = (session: SpeakerSessionState): void => {
    if (!ownerVoiceConsented() || !stamp) return
    const windows = session.micOwner.ownerWindows() ?? soloOwnerWindows(session)
    const centroid = windows ? meanEmbedding(windows) : null
    if (!windows || !centroid) return
    const prior = store.load().owner
    const same = prior !== null && usable(prior) && prior.centroid.length === centroid.length
    // A voice that does not match the owner's saved print is someone else on the mic: nothing is learned from it.
    if (same && cosineSimilarity(centroid, Float32Array.from(prior.centroid)) < ID_THRESHOLD) return
    const merged = same ? weightedMean(prior, centroid, windows.length) : centroid
    store.setOwner({
      centroid: Array.from(merged),
      samples: (same ? prior.samples : 0) + windows.length,
      modelSha: stamp,
      dim: merged.length
    })
  }
  const weightedMean = (prior: StoredPrint, centroid: Float32Array, count: number): Float32Array => {
    const total = prior.samples + count
    return centroid.map((v, i) => (prior.centroid[i] * prior.samples + v * count) / total)
  }

  const labelInSession = async (
    session: SpeakerSessionState,
    isCurrent: () => boolean,
    samples: Float32Array,
    owner: SpeakerEmbeddingOwner,
    resetAfterGap: boolean
  ): Promise<SpeakerLabel | null> => {
    const ex = getExtractor()
    if (!ex) return null
    const epoch = policyEpoch
    const t = now()
    const analysis = ex.analyze ? await analyse(ex, samples, owner) : null // no await at all without analyze
    const dominant = analysis ? dominantSpeaker(analysis) : null
    // Without a usable analysis the whole window is one voice, exactly as before the segmentation model.
    const whole = analysis && dominant ? null : await compute(ex, samples, owner)
    await stampPending // the stored prints below count only once the model stamp is known
    if ((!whole && !(analysis && dominant)) || epoch !== policyEpoch || !isCurrent()) return null
    if (resetAfterGap && session.lastWindowAt && t - session.lastWindowAt > SESSION_GAP_MS) {
      session.clusterer.reset()
    }
    session.lastWindowAt = t
    const operator = operatorCentroid(session)
    const liveMerge = !resetAfterGap && owner === 'live' // keyed live meetings only, never imports or the legacy API

    const windowMs = Math.round((samples.length * 1000) / SPEAKER_SAMPLE_RATE)
    const picked: PickedVoice | null =
      analysis && dominant
        ? pickVoice(analysis, dominant.local, operator)
        : whole && !isEchoBleed(whole, operator)
          ? { embedding: whole, share: 1, speechMs: windowMs, heard: [], forceLow: false }
          : null
    if (!picked) {
      const print = ownerPrint()
      const heard = whole ? [whole] : (analysis?.speakers.flatMap((s) => (s.embedding ? [s.embedding] : [])) ?? [])
      const isOwner = print !== null && heard.some((e) => cosineSimilarity(e, print) >= ID_THRESHOLD)
      return {
        name: '',
        source: 'cluster',
        similarity: 1,
        echo: true,
        confidence: 'low',
        speechMs: windowMs,
        ...(isOwner ? { isOwner } : {})
      }
    }
    const voice = picked
    const others = voice.heard.flatMap((s) => {
      const name = knownVoiceName(session, s.embedding)
      return name ? [{ name: displayName(session, name), speechMs: s.speechMs }] : []
    })
    const enrolled = matchProfile(voice.embedding)
    let named: { name: string; source: 'profile' | 'cluster'; similarity: number; isNew: boolean; forced: boolean }
    if (enrolled) {
      named = { ...enrolled, isNew: false, forced: false }
    } else {
      // A brief or echo-adjacent voice may join a cluster it matches but never opens a new label.
      const brief = analysis !== null && (voice.forceLow || voice.speechMs < UNSURE.minSpeechMs)
      const assigned = session.clusterer.assign(voice.embedding, { open: !brief })
      // A forced guess (the clusterer is full) must not feed the cluster it was pinned to.
      if (!assigned.forced) {
        let buf = session.clusterEmbeddings.get(assigned.label)
        if (!buf) {
          buf = []
          session.clusterEmbeddings.set(assigned.label, buf)
        }
        pushCapped(buf, voice.embedding)
      }
      named = {
        name: assigned.label,
        source: 'cluster',
        similarity: assigned.similarity,
        isNew: assigned.isNew,
        forced: assigned.forced === true
      }
    }
    // Live meeting only: merge clusters that proved to be one voice, and carry the news on this label.
    const absorbed =
      liveMerge && ++session.windows % LIVE_MERGE_EVERY === 0
        ? mergeSessionClusters(session, LIVE_MERGE_THRESHOLD, EMBED_BUFFER_K)
        : new Map<string, string>()
    const moves = carryNamesOver(session, absorbed) // a name the user gave an absorbed voice moves with it
    rememberSystemVoice(session.systemActive, named.name, voice.embedding, t)
    const confidence = voice.forceLow
      ? 'low'
      : labelConfidence({
          share: voice.share,
          speechMs: voice.speechMs,
          similarity: named.similarity,
          threshold: named.source === 'profile' ? ID_THRESHOLD : CLUSTER_THRESHOLD,
          source: named.source,
          isNew: named.isNew,
          forced: named.forced
        })
    return {
      name: displayName(session, absorbed.get(named.name) ?? named.name),
      source: named.source,
      similarity: named.similarity,
      confidence,
      speechMs: voice.speechMs,
      ...(others.length > 0 ? { others } : {}),
      ...(moves.size > 0 ? { relabel: Object.fromEntries(moves) } : {})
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
    // The same window also feeds the mic clusterer, which decides at close which voice is the owner's.
    const { mic } = session
    const assigned = mic.clusterer.assign(embedding)
    mic.weight.set(assigned.label, (mic.weight.get(assigned.label) ?? 0) + samples.length)
    if (assigned.forced) return
    const buf = mic.clusterEmbeddings.get(assigned.label) ?? []
    mic.clusterEmbeddings.set(assigned.label, buf)
    pushCapped(buf, embedding)
  }

  const validSessionKey = (sessionKey: string): boolean =>
    sessionKey.length > 0 &&
    sessionKey.length <= 160 &&
    sessionKey.trim().length > 0 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(sessionKey)

  const keyed = (sessionKey: string): SpeakerSessionState | undefined =>
    validSessionKey(sessionKey) ? sessions.get(sessionKey) : undefined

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
    legacySession = newSessionState(legacyClusterer)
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

  const legacyVoices = (): LegacyPrint[] => store.load().legacy.filter((p) => p.id !== LEGACY_OPERATOR_ID)

  return {
    labelWindow: (samples, owner = 'live') => {
      const session = legacySession
      return labelInSession(session, () => legacySession === session, samples, owner, true)
    },
    enroll: () => Promise.resolve(false),
    observeOperatorWindow: (samples, owner = 'live') => {
      const session = legacySession
      return observeInSession(session, () => legacySession === session, samples, owner)
    },
    autoEnrollFromLabeledWindows: () => 0,
    finalizeSession: () => legacySession.clusterer.mergePass(),
    listProfiles: () => legacyVoices().map((p) => ({ name: p.label, samples: p.samples })),
    deleteProfile: (name) => {
      const found = legacyVoices().find((p) => p.label === name)
      return found ? store.decideLegacy(found.id, 'delete') : false
    },
    deleteOwnProfile: () => {
      const earlier = store.decideLegacy(LEGACY_OPERATOR_ID, 'delete')
      const owner = store.load().owner !== null
      if (owner) store.setOwner(null)
      return earlier || owner
    },
    ownerVoiceStatus: () => {
      const owner = store.load().owner
      return !owner ? 'none' : stamp === undefined || usable(owner) ? 'learned' : 'model-changed'
    },
    deleteOwnerVoice: () => {
      if (!store.load().owner) return false
      store.setOwner(null)
      return true
    },
    listLegacyPrints: () =>
      store.load().legacy.map((p) => ({ id: p.id, label: p.label, decision: p.decision, usable: usable(p) })),
    decideLegacyPrint: (id, decision) => store.decideLegacy(id, decision),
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
      // The resetSession boundary is the next meeting's START (see MQA-043's wiring in index.ts), so this
      // learns from the meeting that just ended, before clearing.
      learnOwner(legacySession)
      resetLegacyState()
      extractor?.startSession?.()
      refreshStamp()
    },
    createSession: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return false
      extractor?.startSession?.()
      refreshStamp()
      const existing = sessions.get(sessionKey)
      if (!existing && sessions.size >= MAX_TRANSIENT_SESSIONS) return false
      if (existing) clearSessionState(existing)
      revokeSnapshotsForKey(sessionKey)
      sessions.set(sessionKey, newSessionState())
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
    labelSessionMicWindow: async (sessionKey, samples, owner) => {
      if (!validSessionKey(sessionKey)) return null
      const session = sessions.get(sessionKey)
      if (!session) return null
      const isCurrent = (): boolean => sessions.get(sessionKey) === session
      const ex = getExtractor()
      if (!ex) return null
      const epoch = policyEpoch
      const embedding = await compute(ex, samples, owner)
      await stampPending
      if (!embedding || epoch !== policyEpoch || !isCurrent()) return null
      let change: OwnerChange | null = null
      session.micOwner.onOwnerFixed((next) => {
        change = next
      })
      const speechMs = micSpeechMs(samples.length, SPEAKER_SAMPLE_RATE)
      const verdict = session.micOwner.observe(embedding, speechMs, session.systemActive, ownerPrint())
      if (!isCurrent()) return null
      if (verdict.kind === 'owner') pushCapped(session.operatorBuffer, embedding)
      const shown = change ? shownOwnerChange(session, change) : null
      return micVerdictLabel(verdict, shown, speechMs, (label) => displayName(session, label))
    },
    markSessionOwner: (sessionKey, label) => {
      const session = keyed(sessionKey)
      if (!session) return { ok: false, reason: 'unknown-speaker' }
      const change = session.micOwner.setOwner(clusterLabelShown(session, label))
      return change ? { ok: true, change: shownOwnerChange(session, change) } : { ok: false, reason: 'unknown-speaker' }
    },
    markSessionNotOwner: (sessionKey) => {
      const session = keyed(sessionKey)
      if (!session) return { ok: false, reason: 'unknown-speaker' }
      const change = session.micOwner.notOwner()
      return change ? { ok: true, change: shownOwnerChange(session, change) } : { ok: false, reason: 'unknown-speaker' }
    },
    finalizeSessionByKey: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return new Map()
      return sessions.get(sessionKey)?.clusterer.mergePass() ?? new Map()
    },
    finalizeLiveSessionByKey: (sessionKey) => {
      const session = keyed(sessionKey)
      if (!session) return new Map()
      const moves = carryNamesOver(session, mergeSessionClusters(session, CLUSTER_THRESHOLD, EMBED_BUFFER_K))
      const out = new Map([...session.merged].map(([from, into]) => [from, displayName(session, into)] as const))
      return new Map([...out, ...moves])
    },
    renameSessionSpeaker: (sessionKey, from, to, remember) => {
      const session = keyed(sessionKey)
      return session
        ? renameSpeaker(session, from, to, remember)
        : { ok: false, remembered: false, reason: 'unknown-speaker' }
    },
    exportSessionPrints: (sessionKey) => {
      const session = keyed(sessionKey)
      return session ? exportPrints(session) : []
    },
    enrollFromPrints: () => false,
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
      learnOwner(session)
      clearSessionState(session)

      const at = now()
      cleanupExpiredSnapshots(at)
      revokeSnapshotsForKey(sessionKey)
      if (snapshots.size >= MAX_ENROLLMENT_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value as SpeakerEnrollmentSnapshot | undefined
        if (oldest) snapshots.delete(oldest)
      }
      const token = Object.freeze({}) as SpeakerEnrollmentSnapshot
      snapshots.set(token, { sessionKey, createdAt: at, policyEpoch })
      return token
    },
    enrollFromSnapshot: (snapshot) => {
      // One attempt only: the token is consumed, and nobody is enrolled from a name the transcript resolved.
      snapshots.delete(snapshot)
      return 0
    }
  }
}

export { resetVoiceprintCaches } from './speaker-id-cache'
export { isEchoBleed }
