/**
 * Lets a person download, use and remove any speech model. Downloads go through the pinned, hash-checking
 * downloader into the folders the device provisioners already read. Pure of Electron: see lifecycle/.
 */
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SpeechModelAction, SpeechModelCard, SpeechModelCardState } from '@shared/speech-model-cards'
import {
  chooseSpeechModel,
  speechModelProblems,
  type SpeechPcFacts,
  type SpeechSpeed
} from '@shared/speech-model-choice'
import { SPEECH_MODELS, type SpeechModelId, type SpeechModelRow } from '@shared/speech-model-table'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import { resolveSpeechSlot } from '@shared/speech-slot'
import { downloadPinnedComponent } from './asr-pinned-download'
import { chosenTierFirst, readChosenTier, writeChosenTier } from './speech-chosen-tier'

const DISK_HEADROOM_BYTES = 512 * 1024 * 1024

export interface SpeechModelTier {
  /** The engine's model folder; each model sits in `<root>/<id>/`. */
  readonly root: string
  readonly baseUrl: string
  readonly files: readonly { filename: string; bytes: number; sha256: string }[]
}

interface ParakeetState {
  ready: boolean
  included: boolean
  update: boolean
  progress?: number
  error?: string
}

export interface SpeechModelLibraryDeps {
  settings: () => { asrEngine: string; asrLanguage: string } & Parameters<typeof resolveSpeechSlot>[0]
  setEngine: (engine: SpeechModelRow['engine']) => void
  /** The engine an organization chose, or null. */
  lockedEngine: () => SpeechModelRow['engine'] | 'apple' | null
  /** The models on this computer changed: live speech must stop using the one it resolved before. */
  changed: () => void
  /** Why nothing may be downloaded here, or null. */
  blocked: () => string | null
  pc: () => SpeechPcFacts
  osLocale: () => string | null
  speed: () => Promise<SpeechSpeed | null>
  /** False for a model whose engine cannot run on this computer: meetings then run on Whisper. */
  runnable?: (row: SpeechModelRow) => Promise<boolean>
  /** Null for Parakeet, which has its own pack. */
  tier: (row: SpeechModelRow) => SpeechModelTier | null
  /** Progress or failure of a download the app started by itself. */
  automatic?: (row: SpeechModelRow) => Promise<{ progress?: number; error?: string } | undefined>
  /**
   * The installer the app fetches this model with by itself, so that one downloader writes it and a cut download goes
   * on where it stopped. Null when that one cannot install it here.
   */
  own?: (row: SpeechModelRow) => Promise<{ install: () => Promise<unknown>; stop: () => unknown } | null>
  fetchImpl: typeof globalThis.fetch
  releaseHost: () => Promise<void>
  stopAutomatic: (engine: SpeechModelRow['engine']) => Promise<void>
  parakeet: {
    state: () => ParakeetState | Promise<ParakeetState>
    download: () => void
    cancel: () => void
  }
}

async function installed(tier: SpeechModelTier, id: SpeechModelId): Promise<boolean> {
  for (const file of tier.files) {
    const found = await stat(join(tier.root, id, file.filename)).catch(() => null)
    if (found?.size !== file.bytes) return false
  }
  return true
}

interface SpeechModelJob {
  stop: AbortController
  /** The files this job fetches, and whether another set was asked for while it ran. */
  files: string
  again: boolean
  progress: number
  done?: Promise<unknown>
}

export function createSpeechModelLibrary(deps: SpeechModelLibraryDeps) {
  const running = new Map<SpeechModelId, SpeechModelJob>()
  const failed = new Map<SpeechModelId, string>()

  const rowOf = (id: SpeechModelId): SpeechModelRow | undefined => SPEECH_MODELS.find((row) => row.id === id)

  /** The installed model an engine loads. */
  async function loaded(engine: string): Promise<SpeechModelId | undefined> {
    const rows = SPEECH_MODELS.filter((row) => row.engine === engine).sort((a, b) => b.quality - a.quality)
    if (engine === 'parakeet') return rows[0]?.id
    const found: SpeechModelId[] = []
    let root: string | undefined
    for (const row of rows) {
      const tier = deps.tier(row)
      if (!tier || !(await installed(tier, row.id))) continue
      found.push(row.id)
      root = tier.root
    }
    return root ? (await chosenTierFirst(found, root))[0] : undefined
  }

  async function list(): Promise<SpeechModelCard[]> {
    const locked = deps.lockedEngine()
    const input = {
      pc: deps.pc(),
      language: deps.settings().asrLanguage,
      osLocale: deps.osLocale(),
      speed: await deps.speed().catch(() => null),
      ...(locked ? { lockedEngine: locked } : {})
    }
    const picked = chooseSpeechModel(input).model?.id
    const { asrEngine, asrLanguage } = deps.settings()
    const chosen = await loaded(asrEngine)
    // What a meeting would run: none under cloud speech, Whisper for a language Parakeet lacks.
    const dead = await Promise.all(SPEECH_MODELS.map(async (row) => (await deps.runnable?.(row)) === false))
    const wanted = liveEngineForLanguage(asrEngine, asrLanguage)
    const live = SPEECH_MODELS.some((row, index) => dead[index] && row.engine === wanted) ? 'whisper' : wanted
    const cloud = resolveSpeechSlot(deps.settings()) === 'cloud'
    const inUse = cloud ? undefined : live === asrEngine ? chosen : await loaded(live)
    const pack = await deps.parakeet.state()
    const automatic = await Promise.all(
      SPEECH_MODELS.map((row) => (deps.tier(row) ? deps.automatic?.(row) : undefined))
    )
    const onDisk = await Promise.all(
      SPEECH_MODELS.map(async (row) => {
        const tier = deps.tier(row)
        return tier ? installed(tier, row.id) : pack.ready
      })
    )
    return SPEECH_MODELS.map((row, index) => {
      const tier = deps.tier(row)
      const parakeet = tier ? null : pack
      // The app's own installer reports its progress itself, also while a card is waiting for it.
      const progress = automatic[index]?.progress ?? running.get(row.id)?.progress ?? parakeet?.progress
      const error = failed.get(row.id) ?? parakeet?.error ?? automatic[index]?.error
      const ready = onDisk[index]
      let state: SpeechModelCardState = 'not-downloaded'
      if (locked && row.engine !== locked) state = 'blocked'
      else if (progress !== undefined) state = 'downloading'
      else if (ready && row.id === inUse) state = 'in-use'
      else if (ready && row.id === chosen) state = 'selected'
      else if (ready) state = parakeet?.included ? 'included' : 'ready'
      else if (error) state = 'failed'
      return {
        id: row.id,
        label: row.label,
        // TinyASR's files depend on the meeting language, so its size does too.
        downloadBytes:
          row.engine === 'tinyasr' && tier ? tier.files.reduce((sum, file) => sum + file.bytes, 0) : row.downloadBytes,
        languages: row.languages,
        state,
        progress: progress ?? 0,
        picked: row.id === picked,
        problem: dead[index] ? 'component' : speechModelProblems(row, input)[0],
        ...(dead[index] && !cloud && row.engine === wanted ? { whisperStandsIn: true } : {}),
        ...(error ? { error } : {}),
        ...(parakeet?.update ? { update: true } : {})
      }
    })
  }

  function download(row: SpeechModelRow): void {
    const reason = deps.blocked()
    if (reason) return void failed.set(row.id, reason)
    failed.delete(row.id)
    const tier = deps.tier(row)
    if (!tier) return deps.parakeet.download()
    const files = tier.files.map((file) => file.filename).join()
    const current = running.get(row.id)
    // TinyASR's files follow the meeting language: a second set is fetched after the first.
    if (current) return void (current.again ||= current.files !== files)
    const job: SpeechModelJob = { stop: new AbortController(), files, again: false, progress: 0 }
    running.set(row.id, job)
    job.done = fetchModel(row, tier, job)
      .then(() => deps.changed())
      .catch((error: unknown) => {
        if (!job.stop.signal.aborted) {
          failed.set(row.id, error instanceof Error ? error.message.slice(0, 200) : 'Try again')
        }
      })
      .finally(() => {
        running.delete(row.id)
        if (!job.again || job.stop.signal.aborted) return undefined
        download(row)
        return running.get(row.id)?.done
      })
  }

  async function fetchModel(row: SpeechModelRow, tier: SpeechModelTier, job: SpeechModelJob): Promise<void> {
    // Asking for a model ends an earlier "removed by me" for its engine.
    await rm(join(tier.root, '.user-removed'), { force: true })
    const own = await deps.own?.(row)
    const dir = join(tier.root, row.id)
    // One downloader writes this model from here on: what the other one left would only take up room.
    const leftSuffixes = own ? ['.partial', '.partial.json'] : ['.part']
    const left = tier.files.flatMap((file) => leftSuffixes.map((suffix) => join(dir, file.filename + suffix)))
    if (!own) {
      // What is about to be removed comes back as room, and what this downloader goes on from needs none. Too little
      // even then, and everything stays.
      const sizeOf = (path: string): Promise<number> =>
        stat(path).then(
          (item) => item.size,
          () => 0
        )
      const removed = await Promise.all(left.map(sizeOf))
      const kept = await Promise.all(
        tier.files.map(async (file) => {
          const path = join(dir, file.filename)
          if ((await sizeOf(path)) === file.bytes) return file.bytes
          return Math.min(await sizeOf(`${path}.partial`), file.bytes)
        })
      )
      const free = deps.pc().freeDiskBytes
      const room = typeof free === 'number' ? [...removed, ...kept].reduce((sum, size) => sum + size, free) : null
      if (room !== null && room < row.downloadBytes + DISK_HEADROOM_BYTES) {
        throw new Error('Not enough free disk space')
      }
    }
    for (const path of left) await rm(path, { force: true })
    const signal = job.stop.signal
    if (own) {
      if (signal.aborted) return void (await own.stop())
      signal.addEventListener('abort', () => void own.stop(), { once: true })
      await own.install()
      return
    }
    await downloadPinnedComponent({
      component: {
        id: 'asr.whisper-base-q8',
        version: row.id,
        source: { kind: 'files', baseUrl: tier.baseUrl },
        files: tier.files.map((file) => ({ path: file.filename, bytes: file.bytes, sha256: file.sha256 }))
      },
      destRoot: dir,
      fetchImpl: deps.fetchImpl,
      signal,
      onProgress: (fraction) => {
        job.progress = fraction
      }
    })
  }

  async function remove(row: SpeechModelRow): Promise<void> {
    const tier = deps.tier(row)
    if (!tier) return
    const job = running.get(row.id)
    job?.stop.abort()
    // The folder goes only once nothing writes into it.
    await job?.done
    await deps.releaseHost().catch(() => undefined)
    await rm(join(tier.root, row.id), { recursive: true, force: true })
    await mkdir(tier.root, { recursive: true })
    // Or the next start would download it again.
    await writeFile(join(tier.root, '.user-removed'), '1\n', 'utf8')
    if ((await readChosenTier(tier.root)) === row.id) await writeChosenTier(tier.root, null)
    deps.changed()
  }

  async function act(action: SpeechModelAction, id: SpeechModelId): Promise<void> {
    const row = rowOf(id)
    if (!row) return
    const locked = deps.lockedEngine()
    if (locked && row.engine !== locked) return
    const tier = deps.tier(row)
    // Nothing is fetched or selected for a model that cannot run here.
    if ((action === 'download' || action === 'use') && (await deps.runnable?.(row)) === false) return
    if (action === 'download') return download(row)
    if (action === 'remove') return remove(row)
    if (action === 'cancel') {
      if (!tier) return deps.parakeet.cancel()
      const job = running.get(id)
      // Stopping an automatic download removes the engine's models.
      return job ? job.stop.abort() : deps.stopAutomatic(row.engine).then(() => deps.changed())
    }
    const ready = tier ? await installed(tier, id) : (await deps.parakeet.state()).ready
    if (!ready) return
    if (tier && row.engine === 'whisper') {
      await writeChosenTier(tier.root, id)
      deps.changed()
    }
    if (deps.settings().asrEngine !== row.engine) deps.setEngine(row.engine)
  }

  /** For the automatic step down: a model already being fetched or on disk. */
  const present = async (id: SpeechModelId): Promise<boolean> => {
    const row = rowOf(id)
    const tier = row && deps.tier(row)
    return tier ? installed(tier, id) : false
  }
  const finished = async (id: SpeechModelId): Promise<void> => void (await running.get(id)?.done)

  /** A download asked for on a card is running. */
  const busy = (): boolean => running.size > 0

  return { list, act, present, finished, busy }
}

export type SpeechModelLibrary = ReturnType<typeof createSpeechModelLibrary>
