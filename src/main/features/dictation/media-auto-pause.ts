/**
 * R8: Cross-platform Media Auto-Pause for dictation.
 *
 * Opt-in via `voiceActions.dictation.mediaAutoPause`. Pauses active media playback when dictation starts
 * and resumes cleanly when dictation stops. Never opens closed media apps on macOS, never double-pauses,
 * and never throws into the dictation session.
 *
 * Process execution goes through an injected runner port (or `execFileNoShellOutput` from
 * `src/main/infra/process/exec-file.ts`) so zero `child_process` imports exist in feature code (FF-10).
 */
import { execFileNoShellOutput } from '../../infra/process/exec-file'
import { WINDOWS_POWERSHELL } from '../../win-security'

export interface MediaCommandResult {
  readonly ok: boolean
  readonly stdout: string
}

export type MediaCommandRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number
) => Promise<MediaCommandResult>

export interface MediaAutoPauseOptions {
  readonly platform?: NodeJS.Platform
  readonly runner?: MediaCommandRunner
  readonly timeoutMs?: number
  /** Opt-in check; defaults to true when constructed explicitly, or reads live settings. */
  readonly enabled?: () => boolean
}

export interface MediaPauseOutcome {
  readonly paused: boolean
  readonly targets: readonly string[]
}

export interface MediaResumeOutcome {
  readonly resumed: boolean
  readonly targets: readonly string[]
}

const DEFAULT_TIMEOUT_MS = 1_500
const MAC_MEDIA_APPS = ['Music', 'Spotify'] as const

const WIN_AS_TASK_PRELUDE = [
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null;',
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0];",
  'function Await-WinRT($op, $resultType) { $t = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op)); $t.Wait(1000) | Out-Null; return $t.Result };',
  '$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime];',
  '$mgr = Await-WinRT ($mgrType::RequestAsync()) $mgrType;',
  '$s = if ($mgr) { $mgr.GetCurrentSession() } else { $null };'
].join(' ')

const WIN_DETECT_AND_PAUSE_PS = [
  WIN_AS_TASK_PRELUDE,
  'if ($s -and $s.GetPlaybackInfo().PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing) {',
  '  $null = Await-WinRT ($s.TryPauseAsync()) ([bool]);',
  '  Write-Output "PAUSED"',
  '} else { Write-Output "IDLE" }'
].join(' ')

const WIN_RESUME_PS = [
  WIN_AS_TASK_PRELUDE,
  'if ($s -and $s.GetPlaybackInfo().PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Paused) {',
  '  $null = Await-WinRT ($s.TryPlayAsync()) ([bool]);',
  '  Write-Output "RESUMED"',
  '} else { Write-Output "IDLE" }'
].join(' ')

function macIsPlayingScript(appName: string): string {
  // Check `application "<app>" is running` BEFORE sending Apple Events so macOS never launches a closed app.
  return `if application "${appName}" is running then
  tell application "${appName}"
    if player state is playing then return "playing"
  end tell
end if
return "idle"`
}

function macPauseScript(appName: string): string {
  return `if application "${appName}" is running then
  tell application "${appName}"
    if player state is playing then
      pause
      return "paused"
    end if
  end tell
end if
return "idle"`
}

function macResumeScript(appName: string): string {
  return `if application "${appName}" is running then
  tell application "${appName}"
    if player state is paused then
      play
      return "resumed"
    end if
  end tell
end if
return "idle"`
}

export function createDefaultMediaCommandRunner(): MediaCommandRunner {
  return (file, args, timeoutMs) =>
    new Promise<MediaCommandResult>((resolve) => {
      let settled = false
      const done = (result: MediaCommandResult): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => done({ ok: false, stdout: '' }), Math.max(100, timeoutMs))
      try {
        execFileNoShellOutput(
          file,
          args,
          { shell: false, timeout: Math.max(100, timeoutMs), windowsHide: true },
          (error, stdout) => {
            done({ ok: error === null, stdout: typeof stdout === 'string' ? stdout.trim() : '' })
          }
        )
      } catch {
        done({ ok: false, stdout: '' })
      }
    })
}

export class MediaAutoPauseController {
  readonly #platform: NodeJS.Platform
  readonly #runner: MediaCommandRunner
  readonly #timeoutMs: number
  readonly #enabled: () => boolean
  #pausedTargets: string[] = []
  #inFlight = false
  #resumePending = false
  #pausedGeneration = 0
  #inFlightPause: Promise<void> | null = null
  #activeResume: Promise<MediaResumeOutcome> | null = null

  constructor(options: MediaAutoPauseOptions = {}) {
    this.#platform = options.platform ?? process.platform
    this.#runner = options.runner ?? createDefaultMediaCommandRunner()
    this.#timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.#enabled = options.enabled ?? (() => true)
  }

  isPaused(): boolean {
    return this.#pausedTargets.length > 0
  }

  pausedTargets(): readonly string[] {
    return [...this.#pausedTargets]
  }

  async pauseIfPlaying(): Promise<MediaPauseOutcome> {
    if (!this.#enabled() || this.#inFlight || this.#pausedTargets.length > 0) {
      return { paused: false, targets: [] }
    }
    const generation = ++this.#pausedGeneration
    this.#inFlight = true
    this.#resumePending = false
    let paused: string[] = []
    const work = (async (): Promise<void> => {
      try {
        if (this.#platform === 'darwin') {
          for (const appName of MAC_MEDIA_APPS) {
            const check = await this.#safeRun('osascript', ['-e', macIsPlayingScript(appName)])
            if (!check.ok || check.stdout.trim().toLowerCase() !== 'playing') continue
            const res = await this.#safeRun('osascript', ['-e', macPauseScript(appName)])
            if (res.ok && res.stdout.trim().toLowerCase() === 'paused') {
              paused.push(appName)
            }
          }
        } else if (this.#platform === 'win32') {
          const res = await this.#safeRun(WINDOWS_POWERSHELL, [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            WIN_DETECT_AND_PAUSE_PS
          ])
          if (res.ok && res.stdout.trim().toUpperCase().includes('PAUSED')) {
            paused.push('win-media')
          }
        }
        this.#pausedTargets = paused
      } finally {
        this.#inFlight = false
        this.#inFlightPause = null
      }
    })()
    this.#inFlightPause = work
    await work
    if ((this.#resumePending || this.#pausedGeneration !== generation) && this.#pausedTargets.length > 0) {
      this.#resumePending = false
      await this.#ensureResumed()
      return { paused: false, targets: [] }
    }
    this.#resumePending = false
    return { paused: paused.length > 0, targets: [...paused] }
  }

  async resumeIfPaused(): Promise<MediaResumeOutcome> {
    if (this.#inFlight && this.#inFlightPause) {
      this.#resumePending = true
      this.#pausedGeneration += 1
      await this.#inFlightPause.catch(() => undefined)
      this.#resumePending = false
      return this.#ensureResumed()
    }
    return this.#ensureResumed()
  }

  #ensureResumed(): Promise<MediaResumeOutcome> {
    if (this.#activeResume) return this.#activeResume
    if (this.#pausedTargets.length === 0) {
      return Promise.resolve({ resumed: false, targets: [] })
    }
    const work = this.#doResume().finally(() => {
      if (this.#activeResume === work) this.#activeResume = null
    })
    this.#activeResume = work
    return work
  }

  async #doResume(): Promise<MediaResumeOutcome> {
    if (this.#pausedTargets.length === 0) {
      return { resumed: false, targets: [] }
    }
    // Clear saved targets atomically first so concurrent/double resume calls are strictly idempotent.
    const targets = [...this.#pausedTargets]
    this.#pausedTargets = []
    const resumed: string[] = []
    if (this.#platform === 'darwin') {
      for (const appName of targets) {
        const res = await this.#safeRun('osascript', ['-e', macResumeScript(appName)])
        if (res.ok && res.stdout.trim().toLowerCase() === 'resumed') {
          resumed.push(appName)
        }
      }
    } else if (this.#platform === 'win32') {
      for (const target of targets) {
        if (target !== 'win-media') continue
        const res = await this.#safeRun(WINDOWS_POWERSHELL, [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          WIN_RESUME_PS
        ])
        if (res.ok && res.stdout.trim().toUpperCase().includes('RESUMED')) {
          resumed.push(target)
        }
      }
    }
    return { resumed: resumed.length > 0, targets: resumed }
  }

  async #safeRun(file: string, args: readonly string[]): Promise<MediaCommandResult> {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeoutPromise = new Promise<MediaCommandResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, stdout: '' }), this.#timeoutMs)
      })
      return await Promise.race([this.#runner(file, args, this.#timeoutMs), timeoutPromise])
    } catch {
      return { ok: false, stdout: '' }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
