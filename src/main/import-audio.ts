/**
 * Import audio file → single-use file picker / drop capability.
 *
 * The renderer only needs a picked source's identity (name/size/mtime) plus an opaque token —
 * decoding (import-demux + the hidden WebCodecs decoder window), transcription, checkpointing, saving, and recap generation are all owned
 * by the main-process import job queue (see ./import-jobs.ts) once consumePickedAudio hands it a
 * verified ImportJobSource. This module's only remaining job is the native file picker, dropped-path
 * offer, and the single-use capability tokens that bridge those → import-jobs, plus the pure filename
 * humanizer import-jobs' own title derivation is based on.
 */
import { app, BrowserWindow, dialog } from 'electron'
import { markOverlayDialogSteppedDown } from './features/overlay-state/overlay-reconciler'
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { ImportAudioPickResult, ImportAudioPickedFile, ImportAudioSkippedFile } from '@shared/ipc'
import { windowPolicy, type NativeWindowId } from '@shared/window-layering'
import type { ImportJobSource } from './import-jobs'
import { IMPORT_NOT_MEDIA, sniffMediaFile } from './import-magic'

// Chromium's WebCodecs and AudioContext handle decoding (MEETINGS-FR-26). Keep the picker broad enough for every
// common and niche audio or video-with-audio recording format (Voice Memos, QuickTime, OBS, Zoom,
// Teams, dictation recorders, lossless archives) instead of silently greying them out on macOS.
export const AUDIO_EXTENSIONS = [
  'wav',
  'mp3',
  'm4a',
  'm4b',
  'm4p',
  'aac',
  'ogg',
  'oga',
  'flac',
  'aiff',
  'aif',
  'aifc',
  'caf',
  'alac',
  'webm',
  'opus',
  'wma',
  'amr',
  '3gp',
  '3ga',
  '3gpp',
  '3g2',
  'spx',
  'ac3',
  'eac3',
  'dts',
  'mka',
  'mp2',
  'mpga',
  'mpa',
  'wv',
  'ape',
  'mpc',
  'au',
  'snd',
  'gsm',
  'dss',
  'ds2',
  'qcp',
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'avi',
  'wmv',
  'mpeg',
  'mpg',
  'ts',
  'mts',
  'm2ts',
  'flv',
  'f4v',
  'asf',
  'mxf'
]
export const MAX_SOURCE_BYTES = 500 * 1024 * 1024 // spec: cap source files at 500 MB, with a clear error
export const MAX_IMPORT_SELECTION = 50

// ── File picker ───────────────────────────────────────────────────────────────

const pendingPicks = new Map<string, ImportJobSource & { pickedAt: number }>()
const PICK_TOKEN_TTL_MS = 5 * 60_000

function clearExpiredPicks(now = Date.now()): void {
  for (const [token, pick] of pendingPicks) {
    if (now - pick.pickedAt > PICK_TOKEN_TTL_MS) pendingPicks.delete(token)
  }
}

export function audioPickerDialogOptions(): Electron.OpenDialogOptions {
  return {
    title: 'Import meetings',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All audio and video recordings', extensions: AUDIO_EXTENSIONS },
      // The decoder performs the authoritative format check. Keep an all-files path for recorder exports
      // with uncommon extensions rather than forcing the user to rename a valid interview recording.
      { name: 'All files', extensions: ['*'] }
    ],
    message: 'Choose audio or video recordings to import'
  }
}

async function lookAt(path: string): Promise<{ source?: ImportJobSource; skipped?: ImportAudioSkippedFile }> {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(path)
  } catch {
    return { skipped: { name: basename(path), error: 'Could not read the selected file.' } }
  }
  if (!stat.isFile()) {
    return { skipped: { name: basename(path), error: 'Choose a recording file, not a folder.' } }
  }
  if (stat.size > MAX_SOURCE_BYTES) {
    return { skipped: { name: basename(path), error: 'That file is larger than 500 MB. Choose a smaller recording.' } }
  }
  // Said here, where each file gets its own reason: a batch start would only count it as dropped.
  const media = await sniffMediaFile(path).catch(() => null)
  if (!media) {
    const error = media === null ? 'Could not read the selected file.' : IMPORT_NOT_MEDIA
    return { skipped: { name: basename(path), error } }
  }
  return { source: { path, name: basename(path), sizeBytes: stat.size, mtimeMs: stat.mtimeMs } }
}

function assemblePickResult(files: ImportAudioPickedFile[], skipped: ImportAudioSkippedFile[]): ImportAudioPickResult {
  if (!files.length) {
    return {
      error: skipped[0]?.error || 'Could not prepare the selected recordings.',
      skipped: skipped.length ? skipped : undefined
    }
  }
  return {
    token: files[0].token,
    name: files[0].name,
    sizeBytes: files[0].sizeBytes,
    mtimeMs: files[0].mtimeMs,
    files,
    skipped: skipped.length ? skipped : undefined
  }
}

/** Stage one or more already-chosen absolute paths (native picker or preload drop). Never returns paths. */
export async function offerAudioPaths(paths: string[]): Promise<ImportAudioPickResult> {
  clearExpiredPicks()
  const unique = [...new Set(paths.filter((p) => typeof p === 'string' && p.length > 0))].slice(0, MAX_IMPORT_SELECTION)
  if (!unique.length) return { cancelled: true }
  const sources: ImportJobSource[] = []
  const skipped: ImportAudioSkippedFile[] = []
  for (const path of unique) {
    const seen = await lookAt(path) // one at a time, so the files keep the order of the pick
    if (seen.source) sources.push(seen.source)
    else if (seen.skipped) skipped.push(seen.skipped)
  }
  // Their time begins after the last look: a cloud file that downloads for minutes takes nothing off the others.
  const pickedAt = Date.now()
  const files = sources.map((source): ImportAudioPickedFile => {
    const token = randomBytes(24).toString('base64url')
    pendingPicks.set(token, { ...source, pickedAt })
    return { token, name: source.name, sizeBytes: source.sizeBytes, mtimeMs: source.mtimeMs }
  })
  return assemblePickResult(files, skipped)
}

/** The window the picker may sit on: only one the person can actually see and that is big enough to hold a sheet.
 *  A hidden, minimized or tiny overlay would swallow the dialog, so the picker then opens unparented. */
export function audioPickerParent(win: BrowserWindow | null): BrowserWindow | null {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return null
  const { width, height } = win.getBounds()
  return width >= 400 && height >= 300 ? win : null
}

function windowLayerPolicyFor(candidate: BrowserWindow): { level: 'screen-saver' | 'floating'; relativeLevel: number } {
  let pathname = ''
  try {
    const rawUrl = candidate.webContents?.getURL?.() ?? ''
    if (rawUrl) pathname = new URL(rawUrl).pathname
  } catch {
    /* headless or mock window */
  }
  let title = ''
  try {
    title = candidate.getTitle?.() ?? ''
  } catch {
    /* headless or mock window */
  }
  let policyId: NativeWindowId = 'overlay'
  if (pathname.endsWith('/dictation-hud.html')) policyId = 'dictation-hud'
  else if (pathname.endsWith('/confirm-window.html') || title === 'Métis confirm') policyId = 'connector-confirm'
  else if (pathname.endsWith('/coach.html') || title === 'Métis Coach') policyId = 'coach'
  else if (pathname.endsWith('/permission-helper.html')) policyId = 'permission-helper'
  const policy = windowPolicy(policyId)
  return {
    level: policy.alwaysOnTop ?? 'screen-saver',
    relativeLevel: policy.relativeLevel ?? 0
  }
}

/**
 * Present a native open dialog strictly OVER Metis on macOS and Windows.
 * On macOS the overlay (and companion HUD/coach windows) sit at screen-saver level, so we step down
 * every always-on-top window, blur the overlay, let WindowServer commit the lowered level, and focus
 * the app so the modal NSOpenPanel renders cleanly in front of Metis. Everything restores in finally
 * with each window's layering policy preserved.
 */
export async function presentOpenDialogOverOverlay(
  win: BrowserWindow | null,
  opts: Electron.OpenDialogOptions,
  platform: NodeJS.Platform = process.platform
): Promise<Electron.OpenDialogReturnValue> {
  const parent = platform === 'darwin' ? null : audioPickerParent(win)
  const steppedDown: Array<{ window: BrowserWindow; level: 'screen-saver' | 'floating'; relativeLevel: number }> = []
  const seen = new Set<BrowserWindow>()
  const candidates: BrowserWindow[] = []
  if (win) candidates.push(win)
  try {
    if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
      for (const w of BrowserWindow.getAllWindows()) candidates.push(w)
    }
  } catch {
    /* test environments may omit BrowserWindow.getAllWindows */
  }
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    try {
      if (!candidate.isDestroyed() && candidate.isAlwaysOnTop()) {
        const layer = windowLayerPolicyFor(candidate)
        markOverlayDialogSteppedDown(candidate, true)
        candidate.setAlwaysOnTop(false)
        steppedDown.push({ window: candidate, ...layer })
      }
    } catch {
      /* the dialog still opens */
    }
  }
  if (platform === 'darwin' && win) {
    try {
      if (!win.isDestroyed() && typeof win.blur === 'function') win.blur()
    } catch {
      /* optional in tests */
    }
    if (steppedDown.length > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 40))
    }
  }
  try {
    app.focus({ steal: true })
  } catch {
    /* focusing is a nicety; the dialog still opens */
  }
  let refocusTimer: ReturnType<typeof setTimeout> | null = null
  if (platform === 'darwin') {
    refocusTimer = setTimeout(() => {
      try {
        app.focus({ steal: true })
      } catch {
        /* best effort */
      }
    }, 100)
  }
  try {
    return parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
  } finally {
    if (refocusTimer) clearTimeout(refocusTimer)
    for (const { window: w, level, relativeLevel } of steppedDown) {
      try {
        if (!w.isDestroyed()) {
          if (relativeLevel > 0) w.setAlwaysOnTop(true, level, relativeLevel)
          else w.setAlwaysOnTop(true, level)
        }
      } catch {
        /* the overlay re-asserts its own level on the next move */
      } finally {
        markOverlayDialogSteppedDown(w, false)
      }
    }
  }
}

/** Open a native multi-file picker filtered to audio and video extensions. Stats each result so the 500 MB source
 *  cap and the mtime the saved meeting will use as startedAt are both known before any bytes are read. */
export async function pickAudioFile(
  win: BrowserWindow | null,
  platform: NodeJS.Platform = process.platform
): Promise<ImportAudioPickResult> {
  const opts = audioPickerDialogOptions()
  try {
    const r = await presentOpenDialogOverOverlay(win, opts, platform)
    if (r.canceled || !r.filePaths.length) return { cancelled: true }
    return offerAudioPaths(r.filePaths)
  } catch {
    return { error: 'Could not open the file window. Try again.' }
  }
}

/** Consume a single-use pick capability and verify the source did not change after selection. */
export async function consumePickedAudio(token: string): Promise<ImportJobSource> {
  clearExpiredPicks()
  const pick = pendingPicks.get(token)
  pendingPicks.delete(token)
  if (!pick) throw new Error('That audio selection expired. Choose the recording again.')
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(pick.path)
  } catch {
    throw new Error('The selected recording is no longer available.')
  }
  if (stat.size !== pick.sizeBytes || stat.mtimeMs !== pick.mtimeMs) {
    throw new Error('The selected recording changed after it was chosen. Choose it again.')
  }
  const media = await sniffMediaFile(pick.path).catch(() => {
    throw new Error('The selected recording is no longer available.')
  })
  if (!media) throw new Error(IMPORT_NOT_MEDIA)
  return { path: pick.path, name: pick.name, sizeBytes: pick.sizeBytes, mtimeMs: pick.mtimeMs }
}

// ── Pure helpers (testable without Electron) ─────────────────────────────────

/** "q3-budget_review.wav" → "Q3 Budget Review". Strips the extension, turns dash/underscore word
 *  separators into spaces, and capitalizes each word's first letter — existing capitalization further
 *  into a word (an acronym like "NASA") is left alone. Falls back to a generic title when the name is
 *  empty or made up entirely of separators. */
export function humanizeFilename(filename: string): string {
  const base = filename.replace(/\.[^./\\]+$/, '')
  const words = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!words) return 'Imported audio'
  return words
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
}
