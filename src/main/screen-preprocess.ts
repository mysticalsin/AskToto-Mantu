/**
 * screen-preprocess.ts — background on-device reading of the user's screen.
 *
 * While the reader is enabled, a tick keeps a short in-memory ring of the latest OCR text. A screen ask is
 * answered from that text. No model is given pixels. An empty read is cached as a plain "nothing readable" line.
 * Privacy and cost, enforced here:
 *  - Private View drops the cache and the ring. A capture while it is on is refused.
 *  - Change detection is the downscaled luma print, checked before any byte hash. An unchanged frame
 *    refreshes the stamp and is not read again. A held speaking score is replayed on that tick and on a tick
 *    still inside the hash gap.
 *    A hold, never longer than 30s, keeps that text fresh while now < holdUntil + TTL. A weak PC backs off.
 *  - A thrown read is not cached, so the next look tries the same frame again. No capture when nothing can read.
 *  - One read at a time. About once a second while the screen is changing, and a hash at least every 6s when
 *    idle. A held Teams score is still fed once a second, without a new capture. The timer pauses when the
 *    screen is locked or asleep, the app is hidden, screen context is off, the front app is excluded, a private
 *    window is up, battery saver is on, the machine is busy, or a meeting is decoded on this machine.
 *  - Failure backoff (M2-0429): a capture that keeps failing backs off and stops after 5 permission failures.
 *  - Gated: a signed-in session, the `backgroundScreenContext` setting, an on-device reader or a ready local
 *    runtime, Screen Recording already granted on macOS, and a live foreground-window signal.
 *  - A lost window signal stops the engine. A cached line is only trustworthy while focus changes can drop it.
 *  - Each entry records the monitor it describes and is dropped when the user looks at a different one.
 * The tick stays on the main process and only hashes. Pixel OCR runs in the platform helper, off this thread.
 */
import { cpus, totalmem } from 'node:os'
import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import { adaptiveDeviceBudget, marketedRamGB, staticScreenHoldMs } from '../shared/device-budget'
import { createCaptureBackoff, isPermissionTypeCaptureFailure } from './capture-backoff'
import { fnv1a, tilesChanged, type FramePrint } from './features/screen-ocr/frame-fingerprint'
import type { NormalizedBox } from './features/screen-ocr/picture-regions'
import {
  appExcluded,
  createConstantReader,
  HASH_INTERVAL_MS,
  readIntervalMs,
  shouldReadRegion,
  regionPlan
} from './features/screen-ocr/constant-reader'
import {
  CHANGING_HOLD_MS,
  CHANGING_INTERVAL_MS,
  nextReadCadence,
  type ReaderGateSnapshot
} from './features/screen-ocr/read-cadence'
import { backoffHoldMs, createBusyFloor, idleWaitMs } from './features/screen-ocr/idle-backoff'
import { formatScreenText, type ScreenReading } from './features/screen-ocr/screen-layout'
import { noteScreenScores, screenSpeakerGate } from './features/speaker-from-screen'
import {
  activeScreenRing,
  createScreenRing,
  publishScreenRing,
  type ScreenSnap
} from './features/screen-ocr/screen-ring'
import { NO_SCREEN_TEXT_MESSAGE } from './features/screen-ocr/empty-screen'
import { isSensitiveScreenTarget, type LiveScreenObservation } from './features/screen-intelligence'

export { fnv1a }

export interface ScreenShot {
  image: string
  width: number
  height: number
  capturedAt: number
  /** Electron Display.id of the monitor this frame came from (the display under the cursor). */
  dispId: number
  /** main asked for one display and the OS handed back another. Never cached. */
  displayMismatch: boolean
  /** The screen-observation identity of this frame (G16). Only its generation matters here. */
  observation?: { generation: number }
  /** A sharper copy of the same frame for OCR. Main-only, never sent out. */
  ocrImage?: string
  /** Luma print computed with the encode, so the tick does not decode the frame again. */
  print?: FramePrint
  /** Dirty rectangles from a continuous capture. An empty list means nothing changed. */
  dirtyRects?: readonly { x: number; y: number; w: number; h: number }[]
}

export interface ScreenPreprocessDeps {
  /** getScreenshot() from index.ts — cached, and throws while Private View is on. */
  getScreenshot: (phase?: string) => Promise<ScreenShot>
  getSettings: () => {
    backgroundScreenContext: boolean
    localLlm: { enabled: boolean; modelId: string }
  }
  /** localBaseReady — enabled + binary provisioned + model present + org-allowed. */
  localReady: () => boolean
  /** A signed-out session must not leave a background capture loop running (MQA-154 / MQA-179). */
  authorized: () => boolean
  /** Display.id the user is looking at right now (the cursor's display). */
  currentDisplayId: () => number
  privateViewOn: () => boolean
  /** Kept on the dep list so index can still pass it. The reader does not start a local runtime. */
  ensureLocalRuntimeStarted: (modelId: string, canStartSpeculatively?: () => boolean) => Promise<void>
  /** Kept so a memory-heavy import can still pass its gate. OCR does not consult it. */
  allowSpeculativeLocalWork?: () => boolean
  /** Kept so index can pass the local runtime. OCR does not take a llama slot. */
  runtime: {
    baseURL: () => string
    sessionKey: () => string
    markActivity: () => void
    beginStream: () => void
    endStream: () => void
    activeStreams: () => number
  }
  startWatcher: (onChange: (info: ForegroundInfo) => void) => ForegroundWatcher
  /** Flat on-device text. Used when `readScreen` is absent. */
  extractScreenText?: (imageB64: string) => Promise<string | null>
  /** Structured on-device reading: lines plus picture regions. Preferred over extractScreenText. */
  readScreen?: (shot: { image: string; ocrImage?: string }) => Promise<ScreenReading | null>
  /** Crops one changed region (base64 JPEG), or null when it is too small. */
  cropImage?: (imageB64: string, region: NormalizedBox) => string | null
  /** Luma print of a frame. The same value means the pixels did not change. May be async. */
  fingerprint?: (image: string) => unknown | Promise<unknown>
  /** Lock, sleep, battery saver. Absent in tests: the reader is not paused. */
  readerGates?: () => ReaderGateSnapshot
  /** Busy share of the whole machine. Absent in tests: 0. */
  cpuSample?: () => number
  /** macOS: Screen Recording already granted. Undefined off darwin. */
  screenCaptureGranted?: () => boolean
  /** True while Métis itself is hidden. Absent: the reader stays eligible. */
  appHidden?: () => boolean
  /** Called when a tick pauses because the app is hidden, so callers can release idle OCR helpers. */
  onPausedHidden?: () => void
  /** Extra frontmost app ids that must not be read. Our own ids are always excluded. */
  excludedAppIds?: () => readonly string[]
  /** A private window that is not the Private View switch. */
  privateWindow?: () => boolean
  /** Moves when access to the screen is withdrawn (G16). Undefined: no generation to compare. */
  observationGeneration?: () => number
  platform?: NodeJS.Platform | string
  fetchImpl?: typeof fetch
  now?: () => number
  log?: (level: 'warn' | 'info', message: string) => void
  audit?: (event: string, data?: Record<string, unknown>) => void
  /** Marketed RAM in GiB. Absent: this module reads the machine. Tests inject a fixed class. */
  advertisedRamGB?: () => number
  /** Unified Live Screen Intelligence hook: records structured context deltas & SQLite events. */
  onScreenObserved?: (obs: LiveScreenObservation) => void
  /** Called whenever Private View / excluded app / revocation clears the live screen context. */
  onScreenCleared?: () => void
}

export interface ScreenContext {
  description: string
  capturedAt: number
}

export interface ScreenPreprocess {
  canRun: () => boolean
  refresh: () => void
  stop: () => void
  currentFreshContext: () => ScreenContext | null
  /** Text-only snaps, oldest first. */
  recent: () => ScreenSnap[]
  foreground: () => ForegroundInfo | null
  isActive: () => boolean
  _test: {
    describeForWindow: (windowId: string) => Promise<'unchanged' | 'updated' | 'deferred' | undefined>
    handleWindowChange: (info: ForegroundInfo) => void
    onRefreshTick: () => Promise<void>
    peekCache: () => CacheEntry | null
    readerStatus: () => string
  }
}

interface CacheEntry {
  description: string
  capturedAt: number
  windowId: string
  dispId: number
  screenHash: number
  fingerprint?: unknown
  generation: number | undefined
  visionImage?: string
}

const DESCRIBE_DEBOUNCE_MS = 250
const STARTUP_WARM_DELAY_MS = 300
const REFRESH_INTERVAL_MS = 1000
const CONTEXT_TTL_MS = 12000

/** Clicking Métis itself focuses our floating overlay on top of the user's real app — keep its OCR cache warm! */
function isSelfMetisWindow(windowId: string | null | undefined): boolean {
  return windowId === 'com.mantu.asktoto' || windowId === 'com.mantu.asktoto.qa'
}
const OPEN_GATES: ReaderGateSnapshot = {
  batterySaver: false,
  listenHeadroomLow: false,
  locked: false,
  displayAsleep: false
}

type WindowVisibility = { isVisible?: () => boolean }

/** An empty list is not a hide. Every window must be hidden (Cmd-H) before the reader pauses. */
export function windowsAllHidden(list: readonly WindowVisibility[]): boolean {
  if (list.length === 0) return false
  return list.every((win) => win.isVisible?.() === false)
}

function electronWindows(): readonly WindowVisibility[] {
  try {
    // require, not import(): the bytecode build has no dynamic import callback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { BrowserWindow?: { getAllWindows?: () => WindowVisibility[] } }
    const list = electron?.BrowserWindow?.getAllWindows?.()
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

let readWindows: () => readonly WindowVisibility[] = electronWindows

/** Tests replace the window list. Production reads Electron. Null restores that read. */
export function installWindowListForTest(read: (() => readonly WindowVisibility[]) | null): void {
  readWindows = read ?? electronWindows
}

function appIsHidden(deps: ScreenPreprocessDeps): boolean {
  try {
    return deps.appHidden ? deps.appHidden() : windowsAllHidden(readWindows())
  } catch {
    return false
  }
}

function isPrint(value: unknown): value is FramePrint {
  if (!value || typeof value !== 'object' || !Array.isArray((value as FramePrint).tiles)) return false
  return (value as FramePrint).tiles.length > 0
}

function samePrint(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return false
  if (typeof a !== 'object' || typeof b !== 'object') return a === b
  if (!isPrint(a) || !isPrint(b)) return false
  return tilesChanged(a, b).length === 0
}

const visionImageAccessors = new WeakMap<ScreenPreprocess, () => string | null>()

/** Main-only accessor for the latest ambient JPEG (never crosses IPC, cleared on app switch/Private View). */
export function latestAmbientVisionImage(sp: ScreenPreprocess): string | null {
  return visionImageAccessors.get(sp)?.() ?? null
}

export function createScreenPreprocess(deps: ScreenPreprocessDeps): ScreenPreprocess {
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? (() => {})
  const ring = createScreenRing()
  publishScreenRing(ring)

  let cache: CacheEntry | null = null
  let watcher: ForegroundWatcher | null = null
  let currentWindowId: string | null = null
  let lastNonMetisWindowId: string | null = null
  let describing = false
  let lastSuccessAt = 0
  let lastChangeAt = 0
  let force = false
  let held = false
  let started = false
  let debounceTimer: NodeJS.Timeout | null = null
  let startupTimer: NodeJS.Timeout | null = null
  let refreshTimer: NodeJS.Timeout | null = null
  let windowSignalDead = false
  const captureBackoff = createCaptureBackoff()
  let settingsKey = ''
  let unchangedPasses = 0
  let holdUntil = 0
  let lastCpu = 0
  let heldSpeakerWindow = ''
  let heldSpeakerScores: readonly { name: string; score: number }[] = []
  const platform = deps.platform ?? process.platform
  const reader = createConstantReader({ now })
  // Compute hardware OCR budget once per process instead of allocating os.cpus() on every screen tick.
  const hwBudget = adaptiveDeviceBudget(cpus().length, marketedRamGB(totalmem()))
  const adaptiveOcrOverrides =
    hwBudget.tier === 'ultra-low-end' || hwBudget.tier === 'low-end'
      ? { cpuPausePercent: hwBudget.ocrCpuPausePercent, idleIntervalMs: hwBudget.ocrIdleIntervalMs }
      : null

  const mayLook = createBusyFloor(now)
  const ocrAvailable = (): boolean => !!(deps.readScreen || deps.extractScreenText)
  const captureAllowed = (): boolean => !deps.screenCaptureGranted || deps.screenCaptureGranted()
  const eligible = (): boolean =>
    deps.authorized() &&
    deps.getSettings().backgroundScreenContext === true &&
    (deps.localReady() || ocrAvailable()) &&
    captureAllowed()
  const canRun = (): boolean => eligible() && !windowSignalDead
  const activeWindowId = (): string | null => watcher?.current()?.windowId ?? currentWindowId
  const windowSignalOk = (): boolean => watcher?.healthy() === true

  function forgetScreen(): void {
    cache = null
    ring.clear()
    heldSpeakerWindow = ''
    heldSpeakerScores = []
    deps.onScreenCleared?.()
  }

  function noteHeldSpeakers(windowId: string, scores: readonly { name: string; score: number }[], at: number): void {
    const front = watcher?.current()
    const title = front && front.windowId === windowId ? front.title : ''
    const excluded = appExcluded(windowId, deps.excludedAppIds?.() ?? [])
    const privateWindow = deps.privateViewOn() || deps.privateWindow?.() === true
    if (excluded || privateWindow) {
      forgetScreen()
      return
    }
    const gatePlatform = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'other'
    noteScreenScores({
      platform: gatePlatform,
      bundleId: platform === 'darwin' ? windowId : '',
      title,
      permission: 'granted',
      screenContextOn: true,
      excluded,
      privateWindow,
      scores,
      at
    })
  }

  /** Feed the last scores again. The caller is not reading this frame. */
  function replayHeldSpeakers(windowId: string): void {
    if (heldSpeakerWindow !== windowId || activeWindowId() !== windowId) return
    if (heldSpeakerScores.length === 0) return
    const front = watcher?.current()
    const title = front && front.windowId === windowId ? front.title : ''
    const cachedLines =
      cache && cache.windowId === windowId && cache.description !== NO_SCREEN_TEXT_MESSAGE
        ? cache.description.split('\n')
        : undefined
    const sensitive = isSensitiveScreenTarget({
      appId: windowId,
      appName: title,
      windowTitle: title,
      ocrLines: cachedLines,
      privateViewOn: deps.privateViewOn(),
      privateWindow: deps.privateWindow?.(),
      extraExcludedApps: deps.excludedAppIds?.()
    })
    if (sensitive.excluded || deps.privateViewOn()) {
      forgetScreen()
      reader.clear()
      return
    }
    noteHeldSpeakers(windowId, heldSpeakerScores, now())
  }

  function heldTeamsLive(): boolean {
    if (!heldSpeakerWindow || heldSpeakerScores.length === 0) return false
    if (activeWindowId() !== heldSpeakerWindow) return false
    try {
      const front = watcher?.current()
      const title = front && front.windowId === heldSpeakerWindow ? front.title : ''
      const gatePlatform = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'other'
      const capture = deps.screenCaptureGranted
      const excluded = appExcluded(heldSpeakerWindow, deps.excludedAppIds?.() ?? [])
      const privateWindow = deps.privateViewOn() || deps.privateWindow?.() === true
      return screenSpeakerGate({
        platform: gatePlatform,
        bundleId: platform === 'darwin' ? heldSpeakerWindow : '',
        title,
        permission: !capture || capture() ? 'granted' : 'revoked',
        screenContextOn: deps.getSettings().backgroundScreenContext === true,
        excluded,
        privateWindow
      }).ok
    } catch {
      return false
    }
  }

  function asPrint(value: unknown): FramePrint | undefined {
    if (!value || typeof value !== 'object') return undefined
    const tiles = (value as { tiles?: unknown }).tiles
    return Array.isArray(tiles) && tiles.length > 0 ? (value as FramePrint) : undefined
  }

  function stamp(text: string, hash: number, windowId: string, at: number, print?: FramePrint): void {
    const latest = ring.latest()
    if (latest && latest.windowId === windowId && latest.text === text) ring.touch(at)
    else ring.push({ text, capturedAt: at, confirmedAt: at, hash, windowId, ...(print ? { print } : {}) })
  }

  async function readFrame(
    vision: string,
    ocrImage: string
  ): Promise<{
    text: string | null
    pictures: number
    failed: boolean
    speakers: readonly { name: string; score: number }[]
  }> {
    const empty = {
      text: null as string | null,
      pictures: 0,
      failed: false,
      speakers: [] as readonly { name: string; score: number }[]
    }
    if (deps.readScreen) {
      let reading: ScreenReading | null = null
      try {
        reading = await deps.readScreen({ image: vision, ocrImage })
      } catch (err) {
        log('warn', `[screen-preprocess] read failed: ${err instanceof Error ? err.name : 'error'}`)
        return { ...empty, failed: true }
      }
      if (!reading) return empty
      return {
        text: formatScreenText(reading.text, reading.pictures),
        pictures: reading.pictures.length,
        failed: false,
        speakers: reading.speakers ?? []
      }
    }
    if (!deps.extractScreenText) return empty
    try {
      return { ...empty, text: await deps.extractScreenText(ocrImage) }
    } catch (err) {
      log('warn', `[screen-preprocess] read failed: ${err instanceof Error ? err.name : 'error'}`)
      return { ...empty, failed: true }
    }
  }

  function gatesNow(): ReaderGateSnapshot {
    try {
      return deps.readerGates?.() ?? OPEN_GATES
    } catch {
      return OPEN_GATES
    }
  }

  async function describeForWindow(forWindowId: string): Promise<'unchanged' | 'updated' | 'deferred' | undefined> {
    if (!eligible()) return
    if (deps.privateViewOn() || deps.privateWindow?.()) {
      forgetScreen()
      reader.clear()
      force = true
      return
    }
    if (appIsHidden(deps)) {
      try {
        deps.onPausedHidden?.()
      } catch {
        /* best-effort helper release */
      }
      return
    }
    const frontInfo = watcher?.current()
    const sensitive = isSensitiveScreenTarget({
      appId: forWindowId,
      appName: frontInfo?.title,
      windowTitle: frontInfo?.title,
      privateViewOn: deps.privateViewOn(),
      privateWindow: deps.privateWindow?.(),
      extraExcludedApps: deps.excludedAppIds?.()
    })
    if (isSelfMetisWindow(forWindowId)) {
      // Our overlay is in front: keep the cache of the app underneath and wait for focus to return.
      return 'deferred'
    }
    if (sensitive.excluded || appExcluded(forWindowId, deps.excludedAppIds?.() ?? [])) {
      forgetScreen()
      reader.clear()
      return
    }
    if (!ocrAvailable()) return
    if (describing) return 'deferred'
    try {
      lastCpu = deps.cpuSample?.() ?? 0
    } catch {
      lastCpu = 0
    }
    const decision = nextReadCadence({
      ...gatesNow(),
      cpuPercent: lastCpu,
      screenChanging: lastChangeAt > 0 && now() - lastChangeAt < CHANGING_HOLD_MS,
      ...(adaptiveOcrOverrides ?? {})
    })
    if (!mayLook(decision)) {
      held = true
      return
    }
    if (held) {
      held = false
      force = true
    }
    const generationNow = deps.observationGeneration?.()
    const cacheStale = cache !== null && generationNow !== undefined && cache.generation !== generationNow
    // The idle cadence can wait 8s. A change is still hashed within 6s, which is what the hold promises.
    const hashGap = decision.paused ? 6_000 : Math.min(decision.intervalMs, 6_000)
    if (!force && !cacheStale && lastSuccessAt > 0 && now() - lastSuccessAt < hashGap) {
      replayHeldSpeakers(forWindowId)
      return 'deferred'
    }
    if (!captureBackoff.canAttempt(now())) return
    if (!reader.canAttempt(now())) return
    describing = true
    force = false
    try {
      let shot: ScreenShot
      try {
        shot = await deps.getScreenshot('bg-screen')
      } catch (e) {
        noteCaptureFailure(e)
        throw e
      }
      captureBackoff.recordSuccess()
      // A meeting can begin during the screenshot. Its start released the reader; this look must not bring it back.
      if (gatesNow().listenHeadroomLow) {
        held = true
        return
      }
      const generation = shot.observation?.generation ?? deps.observationGeneration?.()
      const revokedSince = (stage: string): boolean => {
        if (generation === undefined || deps.observationGeneration === undefined) return false
        if (deps.observationGeneration() === generation) return false
        deps.audit?.('capture.dropped', { reason: 'stale_generation', phase: 'bg-screen', stage })
        return true
      }
      if (revokedSince('capture')) {
        forgetScreen()
        force = true
        return
      }
      if (shot.displayMismatch) {
        lastSuccessAt = now()
        return
      }
      // Perceptual first: the capture's luma print matches a caret blink or a clock without hashing ~200 KB of
      // JPEG base64 here. The exact byte hash is the fallback for a frame without a print, taken at most once.
      let exactHash: number | undefined
      const frameHash = (): number => (exactHash ??= fnv1a(shot.image))
      const entry = cache
      const samePlace =
        entry !== null &&
        entry.windowId === forWindowId &&
        entry.dispId === shot.dispId &&
        entry.generation === generation
      const unchanged = (held: CacheEntry, hash: number): 'unchanged' => {
        const at = now()
        cache = { ...held, capturedAt: at, screenHash: hash }
        lastSuccessAt = at
        stamp(held.description, hash, forWindowId, at)
        replayHeldSpeakers(forWindowId)
        return 'unchanged'
      }
      const shotPrint = asPrint(shot.print)
      if (samePlace && shotPrint && isPrint(entry.fingerprint)) {
        // The kept hash stays the one of the frame that was read: its text is what is being served.
        if (samePrint(entry.fingerprint, shotPrint)) return unchanged(entry, entry.screenHash)
      } else if (samePlace && entry.screenHash === frameHash()) {
        return unchanged(entry, entry.screenHash)
      }
      let print: unknown = shotPrint ?? shot.print
      if (print == null) {
        try {
          print = await Promise.resolve(deps.fingerprint?.(shot.ocrImage ?? shot.image))
        } catch {
          print = undefined
        }
      }
      if (samePlace && !shotPrint && samePrint(entry.fingerprint, print)) return unchanged(entry, frameHash())
      const plan = shot.dirtyRects ? regionPlan(shot.dirtyRects.length) : 'full'
      if (samePlace && entry && !shouldReadRegion(plan, true)) {
        const hash = frameHash()
        const at = now()
        cache = { ...entry, capturedAt: at, screenHash: hash }
        lastSuccessAt = at
        stamp(entry.description, hash, forWindowId, at)
        reader.remember({
          text: entry.description,
          capturedAt: entry.capturedAt,
          engine: deps.readScreen ? 'rust' : 'system'
        })
        reader.noteRecovered()
        replayHeldSpeakers(forWindowId)
        return 'unchanged'
      }
      const image = shot.ocrImage ?? shot.image
      const read = await readFrame(shot.image, image)
      if (revokedSince('ocr')) {
        forgetScreen()
        force = true
        return
      }
      if (read.failed) {
        reader.noteCrash(now())
        forgetScreen()
        force = true
        return
      }
      if (activeWindowId() !== forWindowId) return
      const at = now()
      const empty = !(read.text && read.text.trim())
      const ocrLines = empty ? [] : read.text!.split('\n')
      const frontNow = watcher?.current()
      const postReadSensitive = isSensitiveScreenTarget({
        appId: forWindowId,
        appName: frontNow?.title ?? '',
        windowTitle: frontNow?.title ?? '',
        ocrLines,
        privateViewOn: deps.privateViewOn(),
        privateWindow: deps.privateWindow?.(),
        extraExcludedApps: deps.excludedAppIds?.()
      })
      if (postReadSensitive.excluded || deps.privateViewOn()) {
        forgetScreen()
        reader.clear()
        return undefined
      }
      heldSpeakerWindow = forWindowId
      heldSpeakerScores = read.speakers.slice(0, 16)
      if (heldSpeakerScores.length > 0) noteHeldSpeakers(forWindowId, heldSpeakerScores, at)
      const description = empty ? NO_SCREEN_TEXT_MESSAGE : read.text!
      cache = {
        description,
        capturedAt: at,
        windowId: forWindowId,
        dispId: shot.dispId,
        screenHash: frameHash(),
        fingerprint: print,
        generation,
        visionImage: shot.image
      }
      if (!isSelfMetisWindow(forWindowId)) lastNonMetisWindowId = forWindowId
      // The audit log persists to disk, so it never carries the window or app id.
      if (!empty || entry?.description !== description) lastChangeAt = at
      lastSuccessAt = at
      reader.noteRecovered()
      reader.remember({ text: description, capturedAt: at, engine: deps.readScreen ? 'rust' : 'system' })
      stamp(description, frameHash(), forWindowId, at, asPrint(print))
      if (!empty) {
        deps.onScreenObserved?.({
          timestamp: at,
          appId: forWindowId,
          appName: frontNow?.title ?? '',
          windowTitle: frontNow?.title ?? '',
          visualHash: frameHash().toString(16),
          ocrLines,
          privateViewOn: deps.privateViewOn(),
          privateWindow: deps.privateWindow?.(),
          extraExcludedApps: deps.excludedAppIds?.()
        })
      }
      deps.audit?.('screen.preprocess.describe', {
        chars: description.length,
        mode: 'ocr',
        ...(read.pictures ? { pictures: read.pictures } : {})
      })
      return empty ? undefined : 'updated'
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/private view/i.test(msg)) forgetScreen()
      else log('warn', `[screen-preprocess] describe failed: ${msg}`)
    } finally {
      describing = false
    }
  }

  function noteCaptureFailure(e: unknown): void {
    const msg = e instanceof Error ? e.message : String(e)
    if (/private view/i.test(msg)) return
    if (e instanceof Error && e.name === 'ScreenObservationRefusedError') return
    const permission = isPermissionTypeCaptureFailure(msg, platform)
    const failure = captureBackoff.recordFailure(now(), permission)
    if (failure.suspended) {
      deps.audit?.('screen.preprocess.suspended', {
        failures: failure.failures,
        reason: permission ? 'permission' : 'error',
        latched: failure.latched
      })
    }
  }

  function handleWindowChange(info: ForegroundInfo): void {
    currentWindowId = info.windowId
    // Clicking the Métis overlay focuses Métis itself. Keep the cache of the app underneath, so a screen
    // ask is served from it instead of forcing a slow live recapture.
    if (isSelfMetisWindow(info.windowId)) {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      return
    }
    const returningToSameWindow =
      lastNonMetisWindowId !== null && info.windowId === lastNonMetisWindowId && cache?.windowId === info.windowId
    lastNonMetisWindowId = info.windowId
    if (!returningToSameWindow) {
      const stretched = adaptiveOcrOverrides !== null && unchangedPasses > 0
      unchangedPasses = 0
      holdUntil = 0
      if (stretched && refreshTimer) arm() // the pending wait may be a minute: look at the base pace again
      forgetScreen()
      reader.clear()
      force = true
    }
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void describeForWindow(info.windowId)
    }, DESCRIBE_DEBOUNCE_MS)
  }

  function waitMs(): number {
    const changing = lastChangeAt > 0 && now() - lastChangeAt < CHANGING_HOLD_MS
    const gates = gatesNow()
    const granted = deps.screenCaptureGranted
    const interval = readIntervalMs({
      locked: gates.locked,
      asleep: gates.displayAsleep,
      hidden: appIsHidden(deps),
      screenContextOn: deps.getSettings().backgroundScreenContext === true,
      permission: !granted ? 'unknown' : granted() ? 'granted' : 'revoked',
      excluded: false,
      privateWindow: deps.privateViewOn() || deps.privateWindow?.() === true,
      batterySaver: gates.batterySaver,
      listenHeadroomLow: gates.listenHeadroomLow,
      cpuPercent: lastCpu,
      screenChanging: changing,
      ...(adaptiveOcrOverrides ?? {})
    })
    // The hash stays on the idle wait. The score tick does not, or a held ring never reaches three samples.
    if (interval === HASH_INTERVAL_MS && heldTeamsLive()) return CHANGING_INTERVAL_MS
    const stretch = adaptiveOcrOverrides && interval !== CHANGING_INTERVAL_MS
    return stretch ? idleWaitMs(interval, unchangedPasses) : interval
  }

  function arm(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void onRefreshTick().finally(() => {
        if (started) arm()
      })
    }, waitMs())
    refreshTimer.unref?.()
  }

  async function onRefreshTick(): Promise<void> {
    if (deps.screenCaptureGranted && !deps.screenCaptureGranted()) {
      reader.notePermissionRevoked()
      deps.audit?.('screen.preprocess.suspended', { failures: 0, reason: 'permission', latched: true })
      stop()
      return
    }
    // A dead watcher can no longer drop the cache when the user switches apps, so stop.
    if (!windowSignalOk()) {
      forgetScreen()
      stop()
      windowSignalDead = true
      log('warn', '[screen-preprocess] foreground-window signal lost — stopping (screen asks capture live)')
      return
    }
    const wid = activeWindowId()
    if (wid === null) return
    // The hold does not skip this tick. The hash is the cheap check; a full read runs only when it changes.
    const pass = await describeForWindow(wid)
    if (pass === 'unchanged') {
      unchangedPasses += 1
      const hold = staticScreenHoldMs(unchangedPasses)
      holdUntil = now() + backoffHoldMs(hold, adaptiveOcrOverrides?.idleIntervalMs ?? Infinity, CONTEXT_TTL_MS)
    } else if (pass === 'updated') {
      unchangedPasses = 0
      holdUntil = now() + REFRESH_INTERVAL_MS
    } else if (pass !== 'deferred') {
      // A failed or skipped capture must not keep serving text that is already past the 12s cache.
      // A tick that only waits out the hash gap is not a capture, so the hold stays.
      holdUntil = 0
      unchangedPasses = 0
    }
  }

  function start(): void {
    if (started) return
    started = true
    publishScreenRing(ring)
    watcher = deps.startWatcher(handleWindowChange)
    if (!windowSignalOk()) {
      stop()
      windowSignalDead = true
      log('warn', '[screen-preprocess] no foreground-window signal — background screen context stays off')
      return
    }
    reader.notePermissionRestored()
    reader.markRunning(true)
    arm()
    // Warm the ring soon after start, not at the first idle tick.
    startupTimer = setTimeout(() => {
      startupTimer = null
      if (started && !cache) void onRefreshTick()
    }, STARTUP_WARM_DELAY_MS)
    startupTimer.unref?.()
    log('info', '[screen-preprocess] started (on-device background screen context)')
  }

  function stop(): void {
    started = false
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (startupTimer) {
      clearTimeout(startupTimer)
      startupTimer = null
    }
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    reader.markRunning(false)
    if (watcher) {
      watcher.stop()
      watcher = null
    }
    currentWindowId = null
    lastNonMetisWindowId = null
    forgetScreen()
    reader.clear()
    unchangedPasses = 0
    holdUntil = 0
    if (activeScreenRing() === ring) publishScreenRing(null)
  }

  const readLatestVisionImage = (): string | null => {
    if (deps.privateViewOn() || deps.privateWindow?.() || !windowSignalOk()) return null
    const c = cache
    if (!c?.visionImage) return null
    if (deps.observationGeneration && c.generation !== deps.observationGeneration()) return null
    const heldFresh = holdUntil > 0 && now() < holdUntil + CONTEXT_TTL_MS
    if (!heldFresh && now() - c.capturedAt > CONTEXT_TTL_MS) return null
    const wid = activeWindowId()
    const matchesMetisUnderlying =
      isSelfMetisWindow(wid) && lastNonMetisWindowId !== null && c.windowId === lastNonMetisWindowId
    if (wid === null || (wid !== c.windowId && !matchesMetisUnderlying)) return null
    if (deps.currentDisplayId() !== c.dispId) return null
    return c.visionImage
  }

  const api: ScreenPreprocess = {
    canRun,
    refresh: () => {
      const key = JSON.stringify(deps.getSettings())
      if (key !== settingsKey) {
        settingsKey = key
        captureBackoff.reset()
      }
      if (canRun()) start()
      else if (started) stop()
    },
    stop,
    isActive: () => started,
    foreground: () => watcher?.current() ?? null,
    recent: () => ring.recent(),
    currentFreshContext: () => {
      if (deps.privateViewOn() || deps.privateWindow?.()) {
        forgetScreen()
        reader.clear()
        force = true
        return null
      }
      if (!windowSignalOk()) {
        forgetScreen()
        return null
      }
      const c = cache
      if (!c || !c.description) {
        if (!reader.canAttempt(now())) {
          const stale = reader.serve(now())
          // A blank read stores the canned line. Serving it skips a live capture and fails the ask.
          if (stale && stale.text.trim() && stale.text !== NO_SCREEN_TEXT_MESSAGE && activeWindowId()) {
            return { description: stale.text, capturedAt: stale.capturedAt }
          }
        }
        return null
      }
      if (deps.observationGeneration && c.generation !== deps.observationGeneration()) {
        forgetScreen()
        force = true
        return null
      }
      const heldFresh = holdUntil > 0 && now() < holdUntil + CONTEXT_TTL_MS
      if (!heldFresh && now() - c.capturedAt > CONTEXT_TTL_MS) return null
      const wid = activeWindowId()
      const matchesMetisUnderlying =
        isSelfMetisWindow(wid) && lastNonMetisWindowId !== null && c.windowId === lastNonMetisWindowId
      if (wid !== null && wid !== c.windowId && !matchesMetisUnderlying) {
        forgetScreen()
        force = true
        return null
      }
      if (wid === null || (wid !== c.windowId && !matchesMetisUnderlying)) return null
      if (deps.currentDisplayId() !== c.dispId) {
        forgetScreen()
        force = true
        return null
      }
      // The cache keeps the canned line for the background loop. A screen ask must capture live.
      if (c.description === NO_SCREEN_TEXT_MESSAGE) return null
      return { description: c.description, capturedAt: c.capturedAt }
    },
    _test: {
      describeForWindow,
      handleWindowChange,
      onRefreshTick,
      peekCache: () => cache,
      readerStatus: () => reader.settingsState()
    }
  }
  visionImageAccessors.set(api, readLatestVisionImage)
  return api
}
