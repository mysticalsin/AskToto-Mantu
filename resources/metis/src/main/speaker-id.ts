/**
 * speaker-id.ts — live "who's speaking" for the THEM loopback channel (SPEAKER-INTELLIGENCE-PLAN §3).
 *
 * Glue between three parts, each independently replaceable:
 *  - a sherpa-onnx SpeakerEmbeddingExtractor (same N-API addon Parakeet already ships — no new native
 *    dependency, identical on macOS and Windows) turning each ≤6s VAD turn into a voice embedding;
 *  - the persistent voiceprint store (userData/voiceprints.bin, sealed at rest; an old clear voiceprints.json is
 *    migrated and removed at start): named profiles from explicit enrollment and
 *    the Teams-VTT auto-enrollment flywheel, written only under the user's opt-in (SpeakerIdDeps.canSaveVoiceprints);
 *  - the pure session clusterer (speaker-cluster.ts) labelling un-enrolled voices "Speaker N".
 *
 * Resolution order per THEM window: echo-bleed check against the operator's own voiceprint (see
 * isEchoBleed below) → enrolled profile match (cosine ≥ ID_THRESHOLD) → session cluster label. Everything
 * degrades to null (no label) when the model is missing, sherpa fails to load, or the embedding is
 * degenerate — a missing label must never break transcription, exactly like the OCR helper.
 *
 * P2 additions (SPEAKER-INTELLIGENCE-PLAN §3.3/§3.4):
 *  - Echo defense: the loopback ('them') channel plays back whatever the mic just captured, so a THEM
 *    window that is actually the operator's own voice bleeding through must not be mislabeled as the
 *    other person. observeOperatorWindow buffers embeddings from 'you' windows (mic side) into a rolling
 *    per-session profile of the operator's own voice, cosine-matched against every THEM window before
 *    anything else runs.
 *  - Auto-enrollment flywheel: labelWindow buffers the last few embeddings behind each live SESSION
 *    cluster label ("Speaker N"). When the Teams-VTT backfill (main/index.ts's backfillSpeakerNames)
 *    later resolves one of those cluster labels to a real name, autoEnrollFromLabeledWindows folds that
 *    buffer into a permanent voiceprint under the real name — zero user effort, the "push further" loop
 *    from the plan's §1. The buffer lives only in memory for the ONE session that produced it (cleared by
 *    resetSession at the next meeting's start boundary — see MQA-043's wiring), so the backfill must run
 *    before the next meeting starts to catch it; a missed window just means no auto-enrollment that time,
 *    never a wrong one.
 *
 * Privacy: embeddings and profiles never leave the machine. Nothing is added to the store unless
 * canSaveVoiceprints() is true at the moment of the write, so without the opt-in every label is session-local.
 * Profiles already on disk are never removed by that gate and are still matched; deleteProfile removes one
 * regardless of it. PLAN §3.6. The operator's own voiceprint is stored under a reserved name (see
 * OPERATOR_PROFILE_NAME) that listProfiles() never surfaces — it exists purely for echo defense, never as a
 * "person" a user could see or delete from a future enrollment UI by mistake.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { mainLog } from './logger'
import { decryptSecret, encryptSecret } from './secrets'
import { analyzeSpeakerWindow, computeSpeakerEmbedding, speakerEmbeddingAvailable } from './speaker-embedding-client'
import { registerVoiceprintCache } from './speaker-id-cache'
import type { SpeakerEmbeddingOwner } from './speaker-embedding-protocol'
import { createSpeakerClusterer, cosineSimilarity, meanEmbedding, type SpeakerClusterer } from './speaker-cluster'
import { dominantSpeaker, labelConfidence, type SpeakerWindowAnalysis } from './speaker-turns'

/** Minimum cosine similarity for an enrolled-profile match. Deliberately above the session-cluster
 *  threshold (0.5): claiming "this is Jane" needs more evidence than "same unnamed voice as before". */
const ID_THRESHOLD = 0.55
/** The session clusterer's join threshold (speaker-cluster.ts default), used to judge how safe a cluster match is. */
const CLUSTER_THRESHOLD = 0.5
/** Backward-compatible unkeyed API only: this silence gap infers a new meeting. Explicit keyed sessions
 *  use their create/dispose boundary instead, so transcript labels can never be recycled mid-session. */
const SESSION_GAP_MS = 30 * 60_000
/** Cosine similarity above which a THEM window is treated as the operator's OWN voice leaking through
 *  the loopback rather than the other person speaking. Deliberately higher than ID_THRESHOLD — this is
 *  claiming "you just heard yourself", the strongest claim speaker-id.ts makes, so it needs the strongest
 *  evidence. ~0.7 per SPEAKER-INTELLIGENCE-PLAN §3.3. */
const ECHO_THRESHOLD = 0.7
/** Reserved voiceprint name for the operator's own echo-defense profile (see observeOperatorWindow).
 *  Double-underscore so it can never collide with a real enrolled person's name (enroll() trims/validates
 *  user-typed names, none of which would ever produce this), and listProfiles() filters it out on sight. */
const OPERATOR_PROFILE_NAME = '__operator__'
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
  source: 'profile' | 'cluster'
  similarity: number
  /** True when this window was the operator's OWN voice bleeding through the loopback (see
   *  isEchoBleed) — `name`/`source` are meaningless in this case; the caller should suppress or relabel
   *  the line rather than attribute the operator's own words to "the other person". */
  echo?: boolean
  /** 'low' when more than one voice shared the window, there was little speech, or the match was thin. */
  confidence: 'high' | 'low'
  /** Milliseconds of speech behind this label (the whole window when no analysis was available). */
  speechMs: number
  /** Other voices heard in the same window, already known to this session or to a saved profile. */
  others?: Array<{ name: string; speechMs: number }>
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

interface PickedVoice {
  embedding: Float32Array
  /** Its share of all speech in the window. */
  share: number
  speechMs: number
  /** Other voices with their own audio, not the operator. */
  heard: Array<{ embedding: Float32Array; speechMs: number }>
  /** True when the operator's own voice dominated and another voice was used instead. */
  forceLow: boolean
}

/** The voice that names an analysed window: the dominant one. When that is the operator's own voice bleeding
 *  through the loopback, another voice with speech of its own keeps the line (low confidence); with none the
 *  window is an echo and null comes back. */
function pickVoice(
  analysis: SpeakerWindowAnalysis,
  dominantLocal: number,
  operator: Float32Array | null
): PickedVoice | null {
  const total = analysis.speakers.reduce((sum, s) => sum + s.speechMs, 0)
  const voices = analysis.speakers
    .filter((s): s is typeof s & { embedding: Float32Array } => s.embedding !== null)
    .sort((a, b) => Number(b.local === dominantLocal) - Number(a.local === dominantLocal) || b.speechMs - a.speechMs)
  const echoing = voices[0] !== undefined && isEchoBleed(voices[0].embedding, operator)
  const primary = echoing ? voices.slice(1).find((s) => !isEchoBleed(s.embedding, operator)) : voices[0]
  if (!primary) return null
  return {
    embedding: primary.embedding,
    share: total > 0 ? primary.speechMs / total : 1,
    speechMs: primary.speechMs,
    heard: voices.filter((s) => s !== primary && !isEchoBleed(s.embedding, operator)),
    forceLow: echoing
  }
}

interface VoiceProfile {
  name: string
  centroid: number[]
  samples: number
}

interface EmbeddingExtractor {
  compute: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Float32Array | null | Promise<Float32Array | null>
  /** Who speaks when in one window, with one embedding per voice. Absent when the segmentation model is missing. */
  analyze?: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<SpeakerWindowAnalysis | null>
  available?: (owner?: SpeakerEmbeddingOwner) => boolean | Promise<boolean>
}

export interface SpeakerIdDeps {
  /** Injected extractor factory (tests). Default builds a lazy facade over the isolated native child. */
  createExtractor?: () => EmbeddingExtractor | null
  /** Injected path of the LEGACY clear-JSON store (tests). The sealed store sits beside it as voiceprints.bin. */
  storePath?: () => string
  /** At-rest cipher for the voiceprint store (tests). Default: the app's file-key AES-GCM (secrets.ts), the same
   *  mechanism as the encrypted desktop-task store. */
  seal?: { encrypt: (text: string) => Buffer; decrypt: (buf: Buffer) => string }
  /** True only while the user has opted in to saving voiceprints (Settings → Save voiceprints). Asked at every
   *  write, so turning it off stops the next one. Absent means never, so a caller cannot persist a voiceprint by
   *  omission. Matching against profiles already on disk does not depend on it. */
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
  return {
    compute: (samples, owner = 'live') => computeSpeakerEmbedding(modelPath, samples, owner),
    analyze: async (samples, owner = 'live') =>
      (await hasSegmentation()) ? analyzeSpeakerWindow(modelPath, segmentationPath, samples, owner) : null,
    available: (owner = 'live') => speakerEmbeddingAvailable(modelPath, owner)
  }
}

export interface SpeakerId {
  /** Label one THEM window. Returns null when unavailable/degenerate (caller attaches no name); returns
   *  a label with `echo: true` (see isEchoBleed) when this is the operator's own voice leaking through
   *  the loopback rather than a real THEM utterance — `name`/`source` carry no information in that case. */
  labelWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<SpeakerLabel | null>
  /** Enroll (or reinforce) a named voice profile from one or more turn embeddings' raw audio. False without the save opt-in. */
  enroll: (name: string, sampleWindows: readonly Float32Array[]) => Promise<boolean>
  /** Echo defense + operator profile upkeep (SPEAKER-INTELLIGENCE-PLAN §3.3): feed a 'you' (mic) window's
   *  raw audio so the operator's own voiceprint keeps improving across the session. Same degrade-to-noop
   *  contract as everything else here — never throws, never blocks the ASR path that calls it. */
  observeOperatorWindow: (samples: Float32Array, owner?: SpeakerEmbeddingOwner) => Promise<void>
  /** Auto-enrollment flywheel (SPEAKER-INTELLIGENCE-PLAN §3.4): fold each `clusterLabel`'s buffered
   *  session embeddings into a permanent voiceprint under `name`, once that cluster has accumulated at
   *  least AUTO_ENROLL_MIN_WINDOWS windows (quality gate — see its own comment). Called by
   *  main/index.ts's backfillSpeakerNames right after the Teams-VTT alignment resolves a live session
   *  cluster label to a real name. Returns the number of names actually enrolled (0 is a normal outcome,
   *  not a failure — e.g. every candidate cluster was below the quality gate, or saving voiceprints is off).*/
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
}

export function createSpeakerId(deps: SpeakerIdDeps = {}): SpeakerId {
  const now = deps.now ?? (() => Date.now())
  const storePath = deps.storePath ?? (() => join(app.getPath('userData'), 'voiceprints.json'))
  const canSaveVoiceprints = deps.canSaveVoiceprints ?? (() => false)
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

  const newSessionState = (clusterer: SpeakerClusterer = createSpeakerClusterer()): SpeakerSessionState => ({
    clusterer,
    clusterEmbeddings: new Map(),
    operatorBuffer: [],
    lastWindowAt: 0
  })
  let legacySession = newSessionState(legacyClusterer)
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

  const matchProfile = (embedding: Float32Array): Pick<SpeakerLabel, 'name' | 'source' | 'similarity'> | null => {
    let best: Pick<SpeakerLabel, 'name' | 'source' | 'similarity'> | null = null
    for (const profile of loadProfiles()) {
      if (profile.name === OPERATOR_PROFILE_NAME) continue // never a candidate for a THEM label
      const sim = cosineSimilarity(embedding, Float32Array.from(profile.centroid))
      if (sim >= ID_THRESHOLD && (!best || sim > best.similarity)) {
        best = { name: profile.name, source: 'profile', similarity: sim }
      }
    }
    return best
  }

  /** Read-only: the saved profile or session cluster this voice already belongs to. Never opens a cluster. */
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

  // Shared centroid-merge logic behind enroll() (raw audio, the public/manual-enrollment API) and
  // autoEnrollFromLabeledWindows() (already-computed embeddings, the flywheel's internal API) — both
  // ultimately do the same "average this batch into the stored profile, weighted by sample counts" work.
  // Every write that adds a voiceprint (enroll, the flywheel, both operator flushes, enrollFromSnapshot) passes
  // through here, so this is the one place the save opt-in is enforced.
  const enrollEmbeddings = (name: string, embeddings: readonly Float32Array[]): boolean => {
    if (!canSaveVoiceprints() || !name.trim() || embeddings.length === 0) return false
    const centroid = meanEmbedding(embeddings)
    if (!centroid) return false
    const list = loadProfiles()
    const existing = list.find((p) => p.name === name)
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
      list.push({ name, centroid: Array.from(centroid), samples: embeddings.length })
    }
    saveProfiles()
    return true
  }

  // Rolling per-session buffers, capped at EMBED_BUFFER_K each (FIFO — oldest embedding drops first).
  // Every keyed session owns its own clusterer and buffers; the native extractor and stored profiles are
  // deliberately shared once per SpeakerId instance.
  const pushCapped = (buf: Float32Array[], embedding: Float32Array): void => {
    buf.push(embedding)
    if (buf.length > EMBED_BUFFER_K) buf.shift()
  }
  const operatorCentroid = (session: SpeakerSessionState): Float32Array | null => {
    // Prefer this SESSION's own operator samples (freshest — codec/mic conditions can drift) blended
    // with the persisted long-term profile when both exist; fall back to whichever one is available.
    const persisted = loadProfiles().find((p) => p.name === OPERATOR_PROFILE_NAME)
    const live = session.operatorBuffer.length ? meanEmbedding(session.operatorBuffer) : null
    if (persisted && live) return meanEmbedding([Float32Array.from(persisted.centroid), live])
    if (live) return live
    return persisted ? Float32Array.from(persisted.centroid) : null
  }

  const clearSessionState = (session: SpeakerSessionState): void => {
    session.operatorBuffer = []
    session.clusterEmbeddings.clear()
    session.clusterer.reset()
    session.lastWindowAt = 0
  }

  const flushOperatorProfile = (session: SpeakerSessionState): void => {
    if (session.operatorBuffer.length >= AUTO_ENROLL_MIN_WINDOWS) {
      enrollEmbeddings(OPERATOR_PROFILE_NAME, session.operatorBuffer)
    }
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
    if ((!whole && !(analysis && dominant)) || epoch !== policyEpoch || !isCurrent()) return null
    if (resetAfterGap && session.lastWindowAt && t - session.lastWindowAt > SESSION_GAP_MS) {
      session.clusterer.reset()
    }
    session.lastWindowAt = t
    const operator = operatorCentroid(session)

    const windowMs = Math.round(samples.length / 16)
    const picked: PickedVoice | null =
      analysis && dominant
        ? pickVoice(analysis, dominant.local, operator)
        : whole && !isEchoBleed(whole, operator)
          ? { embedding: whole, share: 1, speechMs: windowMs, heard: [], forceLow: false }
          : null
    if (!picked)
      return { name: '', source: 'cluster', similarity: 1, echo: true, confidence: 'low', speechMs: windowMs }
    const voice = picked
    const others = voice.heard.flatMap((s) => {
      const name = knownVoiceName(session, s.embedding)
      return name ? [{ name, speechMs: s.speechMs }] : []
    })
    const enrolled = matchProfile(voice.embedding)
    let named: { name: string; source: 'profile' | 'cluster'; similarity: number; isNew: boolean }
    if (enrolled) {
      named = { ...enrolled, isNew: false }
    } else {
      const assigned = session.clusterer.assign(voice.embedding)
      let buf = session.clusterEmbeddings.get(assigned.label)
      if (!buf) {
        buf = []
        session.clusterEmbeddings.set(assigned.label, buf)
      }
      pushCapped(buf, voice.embedding)
      named = { name: assigned.label, source: 'cluster', similarity: assigned.similarity, isNew: assigned.isNew }
    }
    const confidence = voice.forceLow
      ? 'low'
      : labelConfidence({
          share: voice.share,
          speechMs: voice.speechMs,
          similarity: named.similarity,
          threshold: named.source === 'profile' ? ID_THRESHOLD : CLUSTER_THRESHOLD,
          source: named.source,
          isNew: named.isNew,
          forced: false
        })
    return {
      name: named.name,
      source: named.source,
      similarity: named.similarity,
      confidence,
      speechMs: voice.speechMs,
      ...(others.length > 0 ? { others } : {})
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
      if (!name.trim()) continue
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

  return {
    labelWindow: (samples, owner = 'live') => {
      const session = legacySession
      return labelInSession(session, () => legacySession === session, samples, owner, true)
    },
    enroll: async (name, sampleWindows) => {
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
    finalizeSession: () => legacySession.clusterer.mergePass(),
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
    finalizeSessionByKey: (sessionKey) => {
      if (!validSessionKey(sessionKey)) return new Map()
      return sessions.get(sessionKey)?.clusterer.mergePass() ?? new Map()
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
    }
  }
}

export { resetVoiceprintCaches } from './speaker-id-cache'
