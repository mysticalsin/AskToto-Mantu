/**
 * boot-window-rendering.ts — the boot window's prewarm and its QA-only rendering variants (M2-0516, M2-0519). The
 * ST-1 window job (qa-candidate.yml st1-mac-window) launches the packaged QA-identity build once per variant and
 * chrome on one runner and reads each launch's createWindow.prewarm and createWindow.construct cost, with the variant
 * built, off its audit trail.
 *
 * Invariants:
 * - Outside the QA-identity build the variant is always 'shipped' and METIS_QA_WINDOW_VARIANT is never read:
 *   QA_IDENTITY_BUILD is a compile-time literal, so shipping bytes carry neither that read nor that name.
 * - METIS_PERF_IDLE_ORB_OFF and METIS_PERF_ONBOARDING_COMPOSITOR_OFF are read in every build.
 *   Only the exact value `1` adds that flag's launch argument.
 * - The device tier launch argument (004 FR-002) is appended in every variant and build on Windows only (none on
 *   other platforms, see rendererDeviceTier); it is read by the preload only and changes no window or
 *   web-preferences behaviour.
 * - 'shipped' sets no other constructor option, so the shipped window is exactly createWindow's inline options, and it
 *   prewarms one bare web contents once, in a task of its own ahead of the constructor's (M2-0519: the measured
 *   option that kept createWindow.construct under 250 ms in both chromes).
 * - Every other variant changes one thing from 'shipped': one constructor option (spellcheck-off,
 *   paint-when-hidden), or the prewarm it runs (prewarm-spellchecker).
 */
import { WebContentsView, app, session } from 'electron'
import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import { COACH_QA_ARG } from '@shared/live-coach/qa'
import { ONBOARDING_COMPOSITOR_OFF_ARG, deviceTierArg, type DeviceTier } from '@shared/perf-onboarding-compositor'
import { IDLE_ORB_OFF_ARG } from '@shared/perf-idle-orb'
import { yieldToEventLoop } from './boot-tray'
import { BOOT_WINDOW_VARIANTS, type BootWindowVariant } from './infra/observability/projection'
import { mainLog } from './logger'
import { QA_IDENTITY_BUILD } from './qa-identity'

/** The variant a QA variable value names; anything else, unset included, is 'shipped'. */
export function bootWindowVariant(value: string | undefined): BootWindowVariant {
  return BOOT_WINDOW_VARIANTS.find((name) => name === value) ?? 'shipped'
}

/** The variant this launch builds its boot window under. */
export const BOOT_WINDOW_VARIANT: BootWindowVariant = QA_IDENTITY_BUILD
  ? bootWindowVariant(process.env.METIS_QA_WINDOW_VARIANT)
  : 'shipped'

/** The tier the renderer is told about: Windows only, so other platforms keep the navigator heuristic (004 scope). */
export function rendererDeviceTier(platform: NodeJS.Platform, tier: DeviceTier): DeviceTier | undefined {
  return platform === 'win32' ? tier : undefined
}

/** The option values a variant sets over createWindow's inline constructor options (spread after them). */
export interface BootWindowOptions {
  window: { paintWhenInitiallyHidden?: boolean }
  webPreferences: { spellcheck?: boolean; additionalArguments?: string[] }
}

/** What decides the live coach QA launch argument: only an unpackaged run with the exact flag value `1` gets it. */
export interface CoachQaLaunch {
  isPackaged: boolean | undefined
  flag: string | undefined
}

export function bootWindowOptions(
  variant: BootWindowVariant,
  coach: CoachQaLaunch = { isPackaged: true, flag: undefined },
  idleOrbOff: string | undefined = undefined,
  compositorOff: string | undefined = undefined,
  deviceTier: DeviceTier | undefined = undefined
): BootWindowOptions {
  const additionalArguments: string[] = []
  if (coach.isPackaged === false && coach.flag === '1') additionalArguments.push(COACH_QA_ARG)
  if (idleOrbOff === '1') additionalArguments.push(IDLE_ORB_OFF_ARG)
  if (compositorOff === '1') additionalArguments.push(ONBOARDING_COMPOSITOR_OFF_ARG)
  // 004 FR-002: the overlay renderer reads the tier main computed instead of guessing from navigator.
  if (deviceTier) additionalArguments.push(deviceTierArg(deviceTier))
  const extra = additionalArguments.length > 0 ? { additionalArguments } : {}
  switch (variant) {
    case 'spellcheck-off':
      return { window: {}, webPreferences: { spellcheck: false, ...extra } }
    case 'paint-when-hidden':
      return { window: { paintWhenInitiallyHidden: true }, webPreferences: { ...extra } }
    default:
      return { window: {}, webPreferences: { ...extra } }
  }
}

/**
 * The option values this launch's boot window is built with. A shipping build adds nothing unless
 * METIS_PERF_IDLE_ORB_OFF or METIS_PERF_ONBOARDING_COMPOSITOR_OFF is exactly `1`, which appends that
 * kill-switch argument. An unpackaged run with METIS_COACH_HARNESS exactly `1` also appends the live
 * coach QA argument, which the preload reads first. Every Windows build appends the device tier argument (004 FR-002).
 */
export const BOOT_WINDOW_OPTIONS: BootWindowOptions = bootWindowOptions(
  BOOT_WINDOW_VARIANT,
  {
    isPackaged: app?.isPackaged,
    flag: process.env.METIS_COACH_HARNESS
  },
  process.env.METIS_PERF_IDLE_ORB_OFF,
  process.env.METIS_PERF_ONBOARDING_COMPOSITOR_OFF,
  rendererDeviceTier(
    process.platform,
    computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform).tier
  )
)

/** What a variant can run ahead of the constructor. */
export interface BootWindowPrewarms {
  spellchecker(): void
  view(): void
}

const ELECTRON_PREWARMS: BootWindowPrewarms = {
  // Creates the default session's spellcheck service, which the first web contents otherwise creates inside the
  // window constructor. The word list is dropped unread.
  spellchecker: () => void session.defaultSession.listWordsInSpellCheckerDictionary().catch(() => undefined),
  // Builds and closes one bare, never-navigated web contents, so a first-web-contents cost moves out of the constructor.
  view: () => new WebContentsView().webContents.close()
}

/** A yield before the boot window's constructor, so the constructor runs in a task of its own (M2-0422). The first
 *  call also runs the variant's prewarm, in a task of its own between the caller's and the constructor's, and
 *  hands its duration, thrown or not, to `measured`; later calls only yield. A prewarm that throws goes to `fail`
 *  and boot goes on. */
export function bootWindowYield(
  variant: BootWindowVariant,
  prewarms: BootWindowPrewarms,
  yieldTask: () => Promise<void>,
  fail: (error: unknown) => void,
  measured: (ms: number) => void = () => undefined,
  now: () => number = () => performance.now()
): () => Promise<void> {
  let prewarm: (() => void) | null = variant === 'prewarm-spellchecker' ? prewarms.spellchecker : prewarms.view
  return async () => {
    const run = prewarm
    prewarm = null
    if (run) {
      await yieldTask()
      const startedMs = now()
      try {
        run()
      } catch (error) {
        fail(error)
      }
      measured(now() - startedMs)
    }
    await yieldTask()
  }
}

let prewarmMs: number | null = null

export const yieldBeforeBootWindow = bootWindowYield(
  BOOT_WINDOW_VARIANT,
  ELECTRON_PREWARMS,
  yieldToEventLoop,
  (error) => mainLog.warn('[boot] window prewarm failed:', error),
  (ms) => {
    prewarmMs = ms
  }
)

/** The boot window prewarm's duration, once: null before it ran and after it was taken. The prewarm runs before
 *  createWindow starts run observability, so createWindow takes it and records it as a boot stage. */
export function takeBootWindowPrewarmMs(): number | null {
  const ms = prewarmMs
  prewarmMs = null
  return ms
}
