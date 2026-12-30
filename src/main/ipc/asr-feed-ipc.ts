/**
 * Live ASR feed handlers. Decode and speaker embedding start together. A final system-audio
 * window waits at most SEPARATION_BUDGET_MS for a label, so a cold model cannot hold the
 * transcript. Partial windows skip the embedding. Operator observation never delays the reply.
 * Echo defense is unchanged: a THEM window labeled echo returns no text.
 */
import { voiceNamesAfterStop } from '../speaker-after-stop'
import { wordsUnlessCancelled } from '../parakeet-cancelled'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { resolveFrenchLanguageHint } from '@shared/asr-decode-bias'
import { IPC } from '@shared/ipc'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { isSessionSpeakerLabel, systemSpeakerFeed } from '@shared/speaker-names'

interface FeedPayload {
  samples?: unknown
  speaker?: unknown
  startedAt?: unknown
  partial?: unknown
  labelToken?: unknown
  language?: unknown
}

interface SpeakerLabel {
  name?: string
  displayName?: string
  echo?: boolean
}

interface FeedSettings {
  asrLanguage?: string
  speakerId?: { enabled?: boolean }
}

export interface AsrFeedIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  takeHotPath(bucket: 'asr-feed'): boolean
  parakeetTranscribe(samples: Float32Array, options?: { language?: 'fr' }): Promise<string>
  appleSpeechTranscribe(samples: Float32Array, locale?: string): Promise<string>
  appleSpeechLocale(language: string | undefined): string | undefined
  getSettings(): FeedSettings
  captureLiveSpeakerKey(startedAt: unknown): string | null
  labelThemAudio(samples: Float32Array, key: string | null, owner: 'live'): Promise<SpeakerLabel | null>
  observeOperatorAudio(samples: Float32Array, key: string | null): Promise<void>
}

/** Shorter than the renderer's 5s feed budget, so a cold model returns text plus a notice. */
const SEPARATION_BUDGET_MS = 1_500
const RETAINED_LABEL_CAP = 32
const RETAINED_LABEL_MS = 60_000

const retainedLabels = new Map<number, Promise<SpeakerLabel | null>>()
let retainedLabelSerial = 0

/** Keep the in-flight label so a late result can be applied without embedding again. */
function retainLabel(task: Promise<SpeakerLabel | null>): number {
  retainedLabelSerial += 1
  const token = retainedLabelSerial
  retainedLabels.set(token, task)
  while (retainedLabels.size > RETAINED_LABEL_CAP) {
    const oldest = retainedLabels.keys().next().value
    if (oldest === undefined) break
    retainedLabels.delete(oldest)
  }
  const timer = setTimeout(() => {
    if (retainedLabels.get(token) === task) retainedLabels.delete(token)
  }, RETAINED_LABEL_MS)
  if (typeof timer.unref === 'function') timer.unref()
  return token
}

function takeRetainedLabel(token: number): Promise<SpeakerLabel | null> {
  const task = retainedLabels.get(token)
  if (!task) return Promise.resolve(null)
  retainedLabels.delete(token)
  return task
}

function separationEnabled(settings: FeedSettings): boolean {
  // Named after Stop: no live label, and no notice that there is none.
  const later = typeof voiceNamesAfterStop === 'function' && voiceNamesAfterStop()
  return settings.speakerId?.enabled === true && !later
}

/** Voice key for a real name or a session face such as Speaker A. You, Them, and notices stay unlabeled. */
function voiceCluster(label: SpeakerLabel | null, visible: string): { cluster?: string } {
  const cluster = typeof label?.name === 'string' ? label.name.trim() : ''
  if (!isSessionSpeakerLabel(cluster) || cluster === visible) return {}
  if (isAnonymousSpeakerName(visible) && !isSessionSpeakerLabel(visible)) return {}
  return { cluster }
}

async function withinBudget(
  task: Promise<SpeakerLabel | null>
): Promise<{ label: SpeakerLabel | null; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ label: null; timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ label: null, timedOut: true }), SEPARATION_BUDGET_MS)
  })
  try {
    return await Promise.race([task.then((label) => ({ label, timedOut: false as const })), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function finishFeed(
  text: string,
  raced: { label: SpeakerLabel | null; timedOut: boolean },
  labeling: boolean,
  enabled: boolean,
  pending: Promise<SpeakerLabel | null> | null
): {
  text: string
  name?: string
  echo?: true
  separation?: 'warming' | 'unavailable'
  pending?: Promise<SpeakerLabel | null>
  labelToken?: number
} {
  const label = raced.label
  if (label?.echo) return { text: '', echo: true }
  if (labeling && enabled && text) {
    const visible = systemSpeakerFeed(label, raced.timedOut)
    if (visible.kind === 'name') return { text, name: visible.name, ...voiceCluster(label, visible.name) }
    if (visible.separation === 'warming' && pending) {
      const result = {
        text,
        name: visible.name,
        separation: 'warming' as const,
        labelToken: retainLabel(pending)
      }
      // A Promise cannot cross IPC. The in-process handle stays non-enumerable; the preload
      // reattaches the same label through labelToken.
      Object.defineProperty(result, 'pending', { value: pending })
      return result
    }
    return { text, name: visible.name, separation: visible.separation }
  }
  if (text && label) return { text, name: label.name }
  return { text }
}

/** Register parakeet, Apple Speech, and the Whisper speaker-embed tap. */
export function registerAsrFeedIpc(deps: AsrFeedIpcDependencies): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    takeHotPath,
    parakeetTranscribe,
    appleSpeechTranscribe,
    appleSpeechLocale,
    getSettings,
    captureLiveSpeakerKey,
    labelThemAudio,
    observeOperatorAudio
  } = deps

  ipcMain.handle(IPC.parakeetFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as FeedPayload
    if (!(p?.samples instanceof Float32Array)) return ''
    // 16kHz mono, 30s. Same cap as every other renderer-supplied PCM blob.
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const labeling = !partial && p.speaker === 'them'
    const hint = resolveFrenchLanguageHint({
      session: getSettings().asrLanguage,
      detected: typeof p.language === 'string' ? p.language : undefined
    })
    const decode = wordsUnlessCancelled(parakeetTranscribe(p.samples, hint ? { language: hint } : undefined), p)
    const labelTask = (labeling ? labelThemAudio(p.samples, speakerKey, 'live') : Promise.resolve(null)).catch(
      () => null
    )
    if (!partial && p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    const [text, raced] = await Promise.all([
      decode,
      labeling ? withinBudget(labelTask) : Promise.resolve({ label: null, timedOut: false })
    ])
    const label = raced.label
    if (label?.echo) return { text: '', echo: true }
    return finishFeed(text, raced, labeling, separationEnabled(getSettings()), raced.timedOut ? labelTask : null)
  })

  ipcMain.handle(IPC.appleSpeechFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as FeedPayload
    if (!(p?.samples instanceof Float32Array)) return ''
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const labeling = !partial && p.speaker === 'them'
    const sessionLang = getSettings().asrLanguage
    const effectiveLang =
      sessionLang && sessionLang !== 'auto'
        ? sessionLang
        : typeof p.language === 'string' && p.language.trim() && p.language.trim() !== 'auto'
          ? p.language.trim()
          : sessionLang
    const decode = appleSpeechTranscribe(p.samples, appleSpeechLocale(effectiveLang))
    const labelTask = (labeling ? labelThemAudio(p.samples, speakerKey, 'live') : Promise.resolve(null)).catch(
      () => null
    )
    if (!partial && p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    const [text, raced] = await Promise.all([
      decode,
      labeling ? withinBudget(labelTask) : Promise.resolve({ label: null, timedOut: false })
    ])
    const label = raced.label
    if (label?.echo) return { text: '', echo: true }
    return finishFeed(text, raced, labeling, separationEnabled(getSettings()), raced.timedOut ? labelTask : null)
  })

  ipcMain.handle(IPC.speakerEmbed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return {}
    const p = payload as FeedPayload
    if (typeof p?.labelToken === 'number' && !(p.samples instanceof Float32Array)) {
      return takeRetainedLabel(p.labelToken)
    }
    if (!(p?.samples instanceof Float32Array)) return {}
    if (p.samples.length > 16_000 * 30) return {}
    if (p.partial === true) return {}
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    if (p.speaker === 'them') {
      const label = await labelThemAudio(p.samples, speakerKey, 'live').catch(() => null)
      if (label?.echo) return { echo: true as const }
      if (separationEnabled(getSettings())) {
        const visible = systemSpeakerFeed(label, false)
        if (visible.kind === 'name') return { name: visible.name, ...voiceCluster(label, visible.name) }
        return { name: visible.name, separation: visible.separation }
      }
      if (label) return { name: label.name }
    } else if (p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    return {}
  })
}
