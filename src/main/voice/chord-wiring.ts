/**
 * chord-wiring.ts — connects the hold-chord watcher (chord-watcher.ts) to the real app (V01).
 *
 * index.ts hands over the four things only it knows (signed in, meeting reserved, onboarding exclusive, QA build)
 * and calls start / refresh / onSignedIn / onInputSessionStop / stop at the matching moments. Everything else is
 * defaulted here: the per-platform helper, the power events, accessibility, the audit sink.
 *
 * Preview rule (owner decision, NEEDS_TONY 2026-10-21 19:30): hardware-dependent features ship ON only after Tony's
 * physical checklist passes. `enabled()` carries that rule (VOICE_ACTIONS_RELEASE_DEFAULT_ON in
 * voice-actions-settings.ts is the one flag), so with no opt-in a release build spawns no helper and monitors no keys.
 *
 * No permission prompt is raised here or anywhere on this path. Path A of the design (a polling helper) needs none.
 * If the owner spike shows it does need Input Monitoring, that is requested only when the person turns the feature
 * on, through the G10 permission kinds, and not from this module.
 */
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { app, powerMonitor } from 'electron'
import type { InputSessionStopReason } from '@shared/input-session'
import { CHORD_PLATFORM_DEFAULTS, parseModifierLine } from '@shared/voice/modifier-mask'
import { auditLog, mainLog } from '../logger'
import { macWatchModifiersSpawnSpec } from '../mac-helper'
import { QA_IDENTITY_BUILD } from '../qa-identity'
import { WINDOWS_POWERSHELL } from '../win-security'
import { createQaChordFifoSource } from '../qa-voice-hooks'
import {
  spawnLineHelper,
  type LineHelperHandle,
  type LineHelperHandlers,
  type LineHelperSpec
} from '../infra/process/line-helper-host'
import { refuseWinHelper, WIN_HELPER_ANSWER_MS, winHelperSpec } from '../infra/process/win-helper'
import {
  createChordWatcher,
  type ChordGateBlock,
  type ChordWatcherEvent,
  type ChordWatcherStatus
} from './chord-watcher'
import { createSharedLineHelperSpawner } from './shared-modifier-helper'

const WIN_KEYWATCH_INTERVAL_MS = 40
const sharedSpawnLineHelper = createSharedLineHelperSpawner((spec, handlers) => spawnLineHelper(spec, handlers))

/** The PowerShell hold-chord helper, shipped beside the dictation script (resources/win-ax, so every package profile has it). */
export const WIN_KEYWATCH_SCRIPT_RELATIVE = join('win-ax', 'metis-keywatch.ps1')

/**
 * The Windows helper `metis-keywatch.ps1` polls GetAsyncKeyState and speaks the same `m <mask> <seq>` protocol as the
 * macOS helper (src/shared/voice/modifier-mask.ts). Polling needs no hook, no elevation and no prompt. It is the
 * second way: Métis's own small program (`metis-win-helper watch-modifiers`) does the same with far less memory, and
 * this script takes over when that program is missing or fails. The launch contract is the pinned absolute System32
 * powershell.exe, `-File`, and two plain positional words (poll interval in ms, then Metis's own pid so the helper
 * exits with it). Null when the script is not in the package (without the program, the watcher is then inert and
 * Settings says so).
 */
export function winKeywatchSpawnSpec(input: {
  resourcesPath: string
  exists: (path: string) => boolean
  intervalMs?: number
  parentPid?: number
  powershell?: string
}): LineHelperSpec | null {
  if (!input.resourcesPath) return null
  const script = join(input.resourcesPath, WIN_KEYWATCH_SCRIPT_RELATIVE)
  if (!input.exists(script)) return null
  return {
    command: input.powershell ?? WINDOWS_POWERSHELL,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      String(input.intervalMs ?? WIN_KEYWATCH_INTERVAL_MS),
      String(input.parentPid ?? process.pid)
    ]
  }
}

type PowerEvent = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume'

export interface VoiceChordWiringDeps {
  /**
   * The effective voice actions setting (QA default, release Preview default and the person's or the organization's
   * choice, resolved once in voice-actions-settings.ts). There is no second default here.
   */
  enabled(): boolean
  requireAuth(): boolean
  meetingReserved(): boolean
  onboardingExclusive(): boolean
  platform?: NodeJS.Platform
  chordRecorderActive?(): boolean
  /** The configured chord as a modifier mask. Defaults to the platform default. */
  chordMask?(): number
  /** The double-press latch option. Off unless the setting says so. */
  latchEnabled?(): boolean
  /** Watcher status changes (running, paused, restarting, failed, inert, stopped). */
  onStatus?(status: ChordWatcherStatus): void
  isAccessibilitySupportEnabled?(): boolean
  power?: { on(event: PowerEvent, callback: () => void): unknown }
  helperSpec?(): LineHelperSpec | null
  spawnHelper?(spec: LineHelperSpec, handlers: LineHelperHandlers): LineHelperHandle
  audit?(event: 'voice.chord', data: Record<string, unknown>): void
  log?(message: string): void
  /** The consumer of chord events (the voice turn, V02). */
  onChordEvent?(event: ChordWatcherEvent): void
  /** The chord went down and may become a hold (`start`), or that press ended without one (`cancel`). See chord-watcher.ts. */
  onPending?(phase: 'start' | 'cancel'): void
  /**
   * Let the QA chord FIFO source (qa-voice-hooks.ts, V08) replace the helper as the line source. Only the voice hold sets
   * this: a second watcher on the same FIFO would split its lines. Honoured only by the QA-identity build.
   */
  qaFifoSource?: boolean
}

export interface VoiceChordWiring {
  /** Register the power events and reconcile once. Call after the app is ready. */
  start(): void
  refresh(): void
  onSignedIn(): void
  onInputSessionStop(reason: InputSessionStopReason): void
  stop(): void
  status(): ChordWatcherStatus
  suspendedReason(): 'assistive-technology' | null
}

export function createVoiceChordWiring(deps: VoiceChordWiringDeps): VoiceChordWiring {
  const platform = deps.platform ?? process.platform
  const defaultMask = platform === 'win32' ? CHORD_PLATFORM_DEFAULTS.win32 : CHORD_PLATFORM_DEFAULTS.darwin

  // QA-identity builds only: the guard is the compile-time literal, so shipping bytes drop the whole branch.
  const qaFifo =
    QA_IDENTITY_BUILD && deps.qaFifoSource === true
      ? createQaChordFifoSource({
          qaIdentity: QA_IDENTITY_BUILD,
          packaged: app.isPackaged,
          env: process.env,
          audit: (event, detail) => auditLog(event, detail)
        })
      : null

  const helperSpec = (): LineHelperSpec | null => {
    if (deps.helperSpec) return deps.helperSpec()
    if (qaFifo) return qaFifo.helperSpec()
    if (platform === 'darwin') return macWatchModifiersSpawnSpec()
    if (platform === 'win32') {
      return (
        winHelperSpec('watch-modifiers', [String(WIN_KEYWATCH_INTERVAL_MS), String(process.pid)]) ??
        winKeywatchSpawnSpec({ resourcesPath: process.resourcesPath ?? '', exists: existsSync })
      )
    }
    return null
  }

  const spawnLines: NonNullable<VoiceChordWiringDeps['spawnHelper']> =
    deps.spawnHelper ?? (qaFifo ? qaFifo.spawnHelper : sharedSpawnLineHelper)

  // Métis's own program gets one chance. If it does not start, ends by itself, stays silent or writes anything else,
  // it is refused and the watcher's normal restart finds the script. kill() is our own stop, so it is no failure.
  const spawnHelper: NonNullable<VoiceChordWiringDeps['spawnHelper']> = (spec, handlers) => {
    // Only the program takes the job as its first word; the script's command begins with PowerShell switches.
    if (platform !== 'win32' || spec.args[0] !== 'watch-modifiers') return spawnLines(spec, handlers)
    let child: LineHelperHandle | null = null
    let over = false
    let answerTimer: NodeJS.Timeout | null = null
    const answered = (): void => {
      if (answerTimer) clearTimeout(answerTimer)
      answerTimer = null
    }
    const end = (): void => {
      over = true
      answered()
    }
    const refuse = (reason: string): void => {
      end()
      refuseWinHelper('watch-modifiers', reason)
    }
    const drop = (reason: string): void => {
      refuse(reason)
      child?.kill()
      handlers.onExit({ code: null, signal: null })
    }
    // Set before the start, so that whatever the child does first also clears it.
    answerTimer = setTimeout(() => drop('no answer'), WIN_HELPER_ANSWER_MS)
    try {
      child = spawnLines(spec, {
        onLine: (line) => {
          if (over) return
          if (!parseModifierLine(line)) {
            drop('unexpected output')
            return
          }
          answered()
          handlers.onLine(line)
        },
        onExit: (info) => {
          if (over) return
          refuse(info.error === undefined ? `ended, exit ${info.code}` : 'start failed')
          handlers.onExit(info)
        }
      })
    } catch (error) {
      refuse('start failed')
      throw error
    }
    return {
      kill: () => {
        end()
        child?.kill()
      }
    }
  }

  const gate = (): ChordGateBlock | null => {
    if (deps.meetingReserved()) return 'meeting'
    if (deps.onboardingExclusive()) return 'onboarding'
    if (deps.chordRecorderActive?.()) return 'chord-recorder'
    return null
  }

  const watcher = createChordWatcher({
    helperSpec,
    spawnHelper,
    enabled: deps.enabled,
    signedIn: deps.requireAuth,
    gate,
    chordMask: () => deps.chordMask?.() ?? defaultMask,
    latchEnabled: deps.latchEnabled,
    assistiveTechnologyActive: () =>
      (deps.isAccessibilitySupportEnabled ?? (() => app.isAccessibilitySupportEnabled()))(),
    now: () => performance.now(),
    timers: {
      set: (callback, ms) => setTimeout(callback, ms),
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout)
    },
    onEvent: (event) => deps.onChordEvent?.(event),
    onPending: deps.onPending,
    onStatus: (status) => {
      ;(deps.log ?? ((message) => mainLog.info(message)))(`[voice-chord] ${status}`)
      deps.onStatus?.(status)
    },
    audit: deps.audit ?? ((event, data) => auditLog(event, data))
  })

  let started = false
  return {
    start() {
      if (!started) {
        started = true
        const power = deps.power ?? powerMonitor
        power.on('lock-screen', () => watcher.lifecycle('lock'))
        power.on('unlock-screen', () => watcher.lifecycle('unlock'))
        power.on('suspend', () => watcher.lifecycle('suspend'))
        power.on('resume', () => watcher.lifecycle('resume'))
      }
      watcher.refresh()
    },
    refresh: watcher.refresh,
    onSignedIn: () => watcher.lifecycle('sign-in'),
    onInputSessionStop(reason) {
      if (reason === 'sign-out' || reason === 'auth-revoked') watcher.lifecycle('sign-out')
      else if (reason === 'shutdown') watcher.lifecycle('quit')
    },
    stop: watcher.stop,
    status: watcher.status,
    suspendedReason: watcher.suspendedReason
  }
}
