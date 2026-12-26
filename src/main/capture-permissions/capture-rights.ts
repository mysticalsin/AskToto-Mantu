/**
 * capture-rights.ts: the main-side half of the one guided permissions flow (see @shared/capture-rights).
 *
 * ask(kind) does the right next thing for one right: raise the system prompt when the OS has never been asked,
 * otherwise open the exact pane, and say nothing at all when the right is held by an organisation. testScreen()
 * grabs ONE small frame and answers only passed / failed / blocked; the pixels never leave this function and
 * nothing is written, logged or audited from them.
 *
 * Dependency-injected (no Electron import) so every platform and OS version is unit-tested with fakes.
 */
import {
  CAPTURE_RIGHT_KINDS,
  captureRightPaneUrls,
  type AskResult,
  type CaptureRightKind,
  type ScreenTestResult
} from '@shared/capture-rights'
import type { PlatformPermissions } from '@shared/screen-permission'

export interface CaptureRightsDeps {
  platform: NodeJS.Platform | string
  /** The OS version string (macOS "14.4.1", Windows "10.0.22631"). */
  systemVersion: string
  systemPreferences: {
    getMediaAccessStatus(kind: 'microphone' | 'screen'): string
    askForMediaAccess(kind: 'microphone'): Promise<boolean>
  }
  desktopCapturer: {
    getSources(options: {
      types: Array<'screen'>
      thumbnailSize: { width: number; height: number }
    }): Promise<Array<{ thumbnail: { isEmpty(): boolean; toBitmap(): Uint8Array } }>>
  }
  shell: { openExternal(url: string): Promise<void> | void }
  /** A capture probe that registers the app with the OS and raises the Screen Recording prompt (macOS). */
  probeScreen: () => Promise<boolean>
  readPerms: () => PlatformPermissions
  audit: (event: 'permission.ask' | 'permission.test', data: Record<string, unknown>) => void
}

const TEST_FRAME = { width: 64, height: 64 }

/** True for an empty, all-black or single-colour frame (BGRA bytes): what macOS returns without a working grant. */
export function isBlankFrame(bitmap: Uint8Array): boolean {
  if (bitmap.length < 4) return true
  const b = bitmap[0]
  const g = bitmap[1]
  const r = bitmap[2]
  for (let i = 4; i + 2 < bitmap.length; i += 4) {
    if (bitmap[i] !== b || bitmap[i + 1] !== g || bitmap[i + 2] !== r) return false
  }
  return true
}

export function createCaptureRights(deps: CaptureRightsDeps) {
  const mac = deps.platform === 'darwin'
  const win = deps.platform === 'win32'
  let screenProbed = false // the registering capture request is made once per run; the pane opens after it
  const open = async (kind: CaptureRightKind, screenGranted = false): Promise<AskResult> => {
    const urls = captureRightPaneUrls(deps.platform, deps.systemVersion, kind, { screenGranted })
    // The exact pane first; if this macOS refuses that address, the next variant, then the Privacy & Security page.
    for (const url of urls) {
      try {
        await deps.shell.openExternal(url)
        return { outcome: 'opened-settings' }
      } catch {
        /* try the next address */
      }
    }
    return { outcome: 'none' }
  }

  const macScreenOrAudio = async (kind: 'screen' | 'meetingAudio'): Promise<AskResult> => {
    const perms = deps.readPerms()
    const state = perms.screenDiagnosis?.state ?? (perms.screenRecording === 'granted' ? 'granted' : 'not-asked')
    if (state === 'restricted') return { outcome: 'blocked' }
    if (state === 'not-asked') {
      await deps.probeScreen()
      screenProbed = true
      return { outcome: 'prompted' }
    }
    // macOS lists an app under Screen & System Audio Recording only after the app has made a real capture request.
    // A build the OS reports as denied may never have made one (it reads denied until asked), so opening the pane
    // first leaves nothing to switch on. Make the request once, then open the pane only if it is still refused.
    if ((state === 'denied' || state === 'not-effective') && !screenProbed) {
      screenProbed = true
      await deps.probeScreen().catch(() => false)
      const after = deps.readPerms()
      const next = after.screenDiagnosis?.state ?? (after.screenRecording === 'granted' ? 'granted' : 'denied')
      if (next !== 'denied' && next !== 'not-effective') return { outcome: 'prompted' }
      return await open(kind)
    }
    return await open(kind, kind === 'meetingAudio' && state === 'granted')
  }

  const decide = async (kind: CaptureRightKind): Promise<AskResult> => {
    if (!CAPTURE_RIGHT_KINDS.includes(kind)) return { outcome: 'none' }
    if (kind === 'microphone') {
      const status = deps.systemPreferences.getMediaAccessStatus('microphone')
      if (status === 'restricted') return { outcome: 'blocked' }
      if (status === 'denied') return await open(kind)
      if (mac) {
        if (status === 'not-determined') {
          await deps.systemPreferences.askForMediaAccess('microphone').catch(() => false)
          return { outcome: 'prompted' }
        }
        // Any other status (an unreadable `unknown` included): no prompt can help, so open the pane, never nothing.
        return await open(kind)
      }
      // Windows has no ask API: the renderer's own capture raises its consent.
      return win ? { outcome: 'renderer-prompt' } : { outcome: 'none' }
    }
    if (mac) {
      if (kind === 'accessibility') return await open(kind)
      return await macScreenOrAudio(kind)
    }
    if (win && kind === 'screen' && deps.readPerms().screenRecording === 'denied') return await open(kind)
    return { outcome: 'none' }
  }

  return {
    async ask(kind: CaptureRightKind): Promise<AskResult> {
      const result = await decide(kind)
      if (CAPTURE_RIGHT_KINDS.includes(kind)) deps.audit('permission.ask', { kind, outcome: result.outcome })
      return result
    },
    async testScreen(): Promise<ScreenTestResult> {
      let result: ScreenTestResult = { state: 'blocked', reason: 'unavailable' }
      try {
        const sources = await deps.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: TEST_FRAME })
        const thumbnail = sources[0]?.thumbnail
        // No source at all: nothing to capture. An empty frame or a refused capture is what an OS refusal looks like.
        if (thumbnail) {
          result = thumbnail.isEmpty()
            ? { state: 'blocked', reason: 'permission' }
            : { state: isBlankFrame(thumbnail.toBitmap()) ? 'failed' : 'passed' }
        }
      } catch {
        result = { state: 'blocked', reason: 'permission' }
      }
      deps.audit('permission.test', { kind: 'screen', state: result.state })
      return result
    }
  }
}

export type CaptureRights = ReturnType<typeof createCaptureRights>
