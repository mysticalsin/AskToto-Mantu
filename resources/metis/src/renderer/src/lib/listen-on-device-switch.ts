import { CLOUD_SPEECH_DISCLOSURE_VERSION, type CloudSpeechEngine } from '@shared/cloud-speech'
import type { Track } from '@shared/contracts/speech'
import { assertCloudOnlyAllowsEngine, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  SPEECH_ROUTE_FALLBACK_OBSERVER_REASON,
  speechRouteAfterSwitch,
  type SpeechRouteSwitched
} from '@shared/speech-route'
import {
  fallbackEligible,
  isFallbackEligibleCode,
  type FallbackEligibleCode,
  type SpeechRouteFallbackPhase
} from '@shared/speech-route-fallback'
import { liveSpeechRoute } from './speech-route-live'
import { ON_DEVICE_FALLBACK_NOTE, cloudSpeechStartMessage, type SpeechBackupCopy } from './listen-notes'

/**
 * Continuing a meeting on the on-device Parakeet backup when cloud speech cannot serve it (LS-2, S8).
 *
 * `useListen` owns the capture; this module owns the decision and the order of steps. It reads two facts (the backup is
 * verified `ready`, local speech is permitted), asks the pure `fallbackEligible`, and only then asks the host to retire
 * the cloud route, restart the audio channels for the SAME meeting on Parakeet, and boot the engine. A meeting switches
 * at most once and never back. Nothing here inserts a transcript line: the switch is metadata and a live note.
 */

export interface FallbackFacts {
  /** The renderer snapshot `backup.state === 'ready'`. */
  backupReady: boolean
  /** Copy facts only; null on a package that bundles Parakeet (no backup exists). */
  backup: SpeechBackupCopy
  /** Admin policy for the on-device pack, when readable. */
  localSpeechPack: 'required' | 'offered' | 'blocked' | null
  /** The package bundles Parakeet, so a cloud failure can continue without a download. */
  residentModel?: boolean
}

/** A package with no backup, or a bridge that cannot say: exactly today's behaviour. */
export const NO_BACKUP_FACTS: FallbackFacts = { backupReady: false, backup: null, localSpeechPack: null }

export interface FallbackFactsBridge {
  speechPackState?: () => Promise<{
    profile?: string | null
    packageProfile?: { profile?: string | null } | null
    backup?: { state: string; bytesDone: number; bytesTotal: number }
  }>
  getSettings?: () => Promise<{ localSpeechPack?: string }>
}

function bundledProfile(profile: string | null | undefined): boolean {
  return profile === 'full' || profile === 'development'
}

const hasFactsBridge = (bridge: FallbackFactsBridge | undefined): boolean =>
  typeof bridge?.speechPackState === 'function'

async function settled<T>(read: (() => Promise<T>) | undefined): Promise<T | null> {
  try {
    return read ? await read() : null
  } catch {
    return null
  }
}

/** Reads the facts; never throws. Anything unreadable means "no usable backup", the safe default. */
export async function readFallbackFacts(bridge: FallbackFactsBridge | undefined): Promise<FallbackFacts> {
  if (!hasFactsBridge(bridge)) return NO_BACKUP_FACTS
  const pack = await settled(() => bridge!.speechPackState!())
  const backup = pack?.backup
  // A full or development package omits backup. A lean package that bundles the model says not-applicable.
  const bundled = !!pack && pack.backup === undefined && bundledProfile(pack.packageProfile?.profile)
  // Policy matters for a ready backup and for a resident model. A download in progress has nothing to run.
  const policyApplies = backup?.state === 'ready' || backup?.state === 'not-applicable' || bundled
  let settings: { localSpeechPack?: string } | null = null
  let settingsUnreadable = false
  if (policyApplies && bridge?.getSettings) {
    try {
      settings = await bridge.getSettings()
    } catch {
      // An unreadable pack policy is not a usable resident model.
      settingsUnreadable = true
    }
  }
  const policy = settings?.localSpeechPack
  const facts: FallbackFacts = {
    backupReady: backup?.state === 'ready',
    backup:
      backup && backup.state !== 'not-applicable'
        ? { state: backup.state, pct: backup.bytesTotal > 0 ? (backup.bytesDone * 100) / backup.bytesTotal : null }
        : null,
    localSpeechPack: policy === 'required' || policy === 'offered' || policy === 'blocked' ? policy : null
  }
  const resident = !settingsUnreadable && (backup?.state === 'not-applicable' || bundled)
  return resident ? { ...facts, residentModel: true } : facts
}

/** Local speech is allowed when the profile permits Parakeet and the pack is not blocked. */
export function onDeviceFallbackAllowed(input: {
  code: string | null | undefined
  phase: SpeechRouteFallbackPhase
  enterpriseLive: unknown
  facts: FallbackFacts
}): boolean {
  const profile = resolveEnterpriseLiveProfile(input.enterpriseLive ?? {})
  return fallbackEligible({
    code: input.code,
    phase: input.phase,
    backupReady: input.facts.backupReady,
    residentModel: input.facts.residentModel === true,
    localAllowed: assertCloudOnlyAllowsEngine(profile, 'parakeet').ok && input.facts.localSpeechPack !== 'blocked'
  })
}

/** The `cloudSpeechStartMessage` code that describes a broker refusal code. */
export function startMessageCode(code: string | null | undefined): 'CONNECT' | 'UNCONFIGURED' | undefined {
  if (!isFallbackEligibleCode(code)) return undefined
  return code === 'NOT_CONFIGURED' || code === 'DISABLED' || code === 'AUTH' ? 'UNCONFIGURED' : 'CONNECT'
}

/**
 * The start-time copy when the backup exists but is not ready yet, or null to keep today's wording. Only a lean package
 * has a backup, so a package that bundles Parakeet never sees this.
 */
export function leanStartMessage(code: string | null | undefined, facts: FallbackFacts | null): string | null {
  const backup = facts?.backup
  if (!backup || backup.state === 'ready' || !isFallbackEligibleCode(code)) return null
  return cloudSpeechStartMessage(startMessageCode(code), backup)
}

/** What a legacy cloud start refusal means in broker words, so the same decision applies. */
export function legacyStartRefusal(code: string | null | undefined): FallbackEligibleCode | null {
  if (code === 'CONNECT' || code === 'EGRESS') return 'TRANSPORT'
  if (code === 'CREDENTIALS' || code === 'UNCONFIGURED') return 'NOT_CONFIGURED'
  return null
}

/**
 * Before a meeting starts: cloud speech is unavailable (`refusal` is a broker code, or 'TRANSPORT' when the device is
 * offline). Says whether the meeting should start on the on-device backup instead, with the facts the caller needs for
 * its own copy when it should not.
 */
export async function planOnDeviceStart(input: {
  refusal: string | null
  enterpriseLive: unknown
  bridge: FallbackFactsBridge | undefined
}): Promise<{ code: FallbackEligibleCode | null; facts: FallbackFacts }> {
  const facts = await readFallbackFacts(input.bridge)
  const allowed = onDeviceFallbackAllowed({
    code: input.refusal,
    phase: 'start',
    enterpriseLive: input.enterpriseLive,
    facts
  })
  return { code: allowed ? (input.refusal as FallbackEligibleCode) : null, facts }
}

export interface OnDeviceStartAcknowledgement {
  engine: CloudSpeechEngine
  requestedTracks: Track[]
  disclosureVersion: typeof CLOUD_SPEECH_DISCLOSURE_VERSION
  onDeviceFallback: { code: FallbackEligibleCode }
}

/**
 * The marked start request that carries "run this meeting on-device" through the ordinary start path. It is shaped
 * like a consent so nothing between the start flow and Listen has to change, but it never matches
 * `cloudSpeechConsentMatches`: it cannot start a cloud session.
 */
export function onDeviceStartAcknowledgement(
  engine: CloudSpeechEngine,
  tracks: readonly Track[],
  code: FallbackEligibleCode
): OnDeviceStartAcknowledgement {
  return {
    engine,
    requestedTracks: [...tracks],
    disclosureVersion: CLOUD_SPEECH_DISCLOSURE_VERSION,
    onDeviceFallback: { code }
  }
}

export interface OnDeviceSwitchHost {
  bridge(): FallbackFactsBridge | undefined
  /** The capture admission is still open for this epoch. */
  isOpen(epoch: number): boolean
  /** The enterprise-live profile in force (CLOUD_ONLY refuses a local engine). */
  profile(): unknown
  /** The meeting start the saved meeting is keyed by, when known. */
  startedAt(): number | undefined
  /** Milliseconds since the meeting started. */
  elapsedMs(): number
  /** The cloud route is over for this capture: controller or legacy session stopped, ids cleared, never used again. */
  retireCloud(epoch: number): void
  /** The live note and a loading state while Parakeet starts. */
  announce(note: string): void
  /**
   * Close both channels keeping their streams, make Parakeet the engine, and reopen the channels.
   * False when one channel cannot reopen.
   */
  restartChannels(epoch: number): Promise<boolean>
  /** Load Parakeet. 'closed' means the capture ended while it loaded. */
  loadParakeet(epoch: number): Promise<'ready' | 'closed' | 'unavailable'>
  /** Parakeet is ready: mark the session ready and drain queued windows. */
  ready(): void
  fail(message: string): void
  /** The observer behind the Settings footnote (`speechLastCloudFallbackAt`). */
  onFallback(reason: string): void
}

export const ON_DEVICE_START_FAILED_MSG = "Cloud speech stopped, and on-device speech couldn't start."

export function createOnDeviceSwitch(host: OnDeviceSwitchHost) {
  let cached: FallbackFacts | null = null
  let pending: Promise<FallbackFacts> | null = null
  let claimedEpoch: number | null = null
  let established = false

  const refresh = (): Promise<FallbackFacts> => {
    const read = readFallbackFacts(host.bridge()).then((facts) => {
      cached = facts
      if (pending === read) pending = null
      return facts
    })
    pending = read
    return read
  }

  const report = (report: SpeechRouteSwitched): void => {
    const startedAt = host.startedAt()
    try {
      void (host.bridge() as { speechRouteSwitched?: (r: SpeechRouteSwitched) => Promise<boolean> } | undefined)
        ?.speechRouteSwitched?.(report)
        ?.catch(() => undefined)
    } catch {
      // Bookkeeping must never disturb the meeting.
    }
    if (startedAt !== undefined)
      liveSpeechRoute.set({ startedAt, route: speechRouteAfterSwitch(report.phase === 'start' ? 0 : report.fromMs) })
    host.onFallback(SPEECH_ROUTE_FALLBACK_OBSERVER_REASON)
  }

  return {
    /** A fresh meeting: forget the last one's route and facts, and read the backup state in the background. */
    begin(): void {
      established = false
      claimedEpoch = null
      cached = null
      pending = null
      liveSpeechRoute.clear()
      if (hasFactsBridge(host.bridge())) void refresh()
      else cached = NO_BACKUP_FACTS
    },
    /** Cloud speech actually carried audio for this meeting, so a later failure is mid-meeting, not at start. */
    established(): void {
      established = true
    },
    /** A fallback decision for this capture is in flight or done: the cloud start must not also fail the meeting. */
    claimed: (epoch: number): boolean => claimedEpoch === epoch,
    /** Fixed copy for a refused legacy cloud start, with the backup state when it is known. */
    startMessage: (code: string | null | undefined): string => cloudSpeechStartMessage(code, cached?.backup),
    /**
     * Cloud speech failed with `code`. Continue on the on-device backup when the plan allows it; otherwise call
     * `otherwise` (once, with lean start copy when the backup is still on its way). When the cached facts already
     * say no, `otherwise` runs synchronously, exactly as the failure path did before this feature existed.
     */
    attempt(code: string | null | undefined, epoch: number, otherwise: (message: string | null) => void): void {
      if (claimedEpoch === epoch) return
      const phase: SpeechRouteFallbackPhase = established ? 'mid' : 'start'
      const lean = (facts: FallbackFacts | null): string | null =>
        phase === 'start' ? leanStartMessage(code, facts) : null
      const known = cached
      const localReady = !!known && (known.backupReady === true || known.residentModel === true)
      if (!isFallbackEligibleCode(code) || (known && !localReady)) {
        otherwise(lean(known))
        return
      }
      claimedEpoch = epoch
      const fromMs = host.elapsedMs()
      void (async () => {
        const facts = known?.backupReady ? await refresh() : await (pending ?? refresh())
        if (!host.isOpen(epoch)) return
        if (!onDeviceFallbackAllowed({ code, phase, enterpriseLive: host.profile(), facts })) {
          otherwise(lean(facts))
          return
        }
        host.retireCloud(epoch)
        host.announce(ON_DEVICE_FALLBACK_NOTE)
        const restarted = await host.restartChannels(epoch)
        if (!host.isOpen(epoch)) return
        if (!restarted) return host.fail(ON_DEVICE_START_FAILED_MSG)
        report({ startedAt: host.startedAt(), phase, code: code as FallbackEligibleCode, fromMs })
        const loaded = await host.loadParakeet(epoch)
        if (loaded === 'closed' || !host.isOpen(epoch)) return
        if (loaded === 'unavailable') return host.fail(ON_DEVICE_START_FAILED_MSG)
        host.ready()
      })()
    },
    /** The meeting began on Parakeet because the cloud route was unavailable before start. */
    reportStart(code: FallbackEligibleCode): void {
      report({ startedAt: host.startedAt(), phase: 'start', code, fromMs: 0 })
    }
  }
}

export type OnDeviceSwitch = ReturnType<typeof createOnDeviceSwitch>
