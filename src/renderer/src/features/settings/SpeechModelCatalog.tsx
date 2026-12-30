import { useEffect, useMemo } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'
import { COHERE_DEVICE_TIERS, evaluateCohereHardware } from '@shared/cohere-device-tier'
import { selectHardwareSpeechProfile, type SpeechEngineOption } from '@shared/speech-hardware-tier'
import { formatWhisperTierSize, WHISPER_DEVICE_TIERS, type WhisperDeviceTierId } from '@shared/whisper-device-tier'
import { resolveSpeechSlot } from '@shared/speech-slot'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import { TINYASR_LANGUAGES } from '@shared/tinyasr-packs'
import { SPEECH_MODELS, type SpeechModelId } from '@shared/speech-model-table'
import { isWindows } from '../../lib/keys'
import { tinyAsrCardOf, tinyAsrDownloadSize, tinyAsrOnDisk } from '../../lib/listen-tinyasr'
import { refreshSpeechTierState, useSpeechTierState } from './speech-tier-store'
import { WARNINGS, warningOf } from './SpeechModelCards'

export type SpeechCatalogSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'> &
  Partial<Pick<PublicSettings, 'asrLanguage' | 'brokerSpeech' | 'enterpriseLive' | 'cloudSttProvider'>>

interface EngineCardDef {
  id: SpeechEngineOption
  title: string
  meta: string
  desc: string
  disabled?: boolean
  warning?: string
  downloadingPct?: number
}

const GIB = 1024 ** 3

const COHERE_NANO_SPEC = COHERE_DEVICE_TIERS['cohere-transcribe-2-nano']
const COHERE_NANO_SIZE = formatWhisperTierSize(COHERE_NANO_SPEC.totalBytes)

/** Cohere Transcribe 2 catalog metadata alongside Parakeet, Whisper, and Apple Speech. */
export const COHERE_TRANSCRIBE_NANO_SPEC = {
  id: 'cohere-transcribe-2-nano',
  title: 'Cohere Transcribe 2 Nano (450M)',
  meta: `14 languages · ${COHERE_NANO_SIZE} · Apache-2.0`,
  desc: 'Downloads when you choose it, for 14-language live meetings, Speak to Text, and imports.'
} as const

/**
 * Pure helper that maps hardware specs + platform to the default speech engine
 * recommended for this machine, plus clear user-facing copy.
 */
export function buildSpeechHardwareDefaults(input: {
  ramGB: number
  cpuCores: number
  windows: boolean
  platform?: string
  arch?: string
  recommendedTierId?: WhisperDeviceTierId
  locale?: string
  /** The model main picked for this computer, once it has answered. */
  picked?: SpeechModelId
}): {
  recommendedEngine: SpeechEngineOption
  whisperLabel: string
  whisperSize: string
  summaryLine: string
} {
  const safeRam = Number.isFinite(input.ramGB) && input.ramGB > 0 ? input.ramGB : 4
  const safeCores = Number.isFinite(input.cpuCores) && input.cpuCores > 0 ? input.cpuCores : 2
  const resolvedPlatform = input.platform ?? (input.windows ? 'win32' : 'darwin')
  const resolvedArch = input.arch ?? 'x64'
  const profile = selectHardwareSpeechProfile({
    totalMemoryBytes: safeRam * GIB,
    availableMemoryBytes: Math.max(2, safeRam * 0.45) * GIB,
    cpuCores: safeCores,
    arch: resolvedArch,
    platform: resolvedPlatform
  })
  const whisperSpec = input.recommendedTierId ? WHISPER_DEVICE_TIERS[input.recommendedTierId] : profile.whisperTier.spec
  const whisperSize = formatWhisperTierSize(whisperSpec.totalBytes)
  // The same rule that picks the first engine: a different "default" here would fetch a second model.
  const picked = SPEECH_MODELS.find((row) => row.id === input.picked)
  const recommendedEngine = picked?.engine ?? preferredFreshAsrEngine(safeRam * GIB, safeCores, input.locale)
  const engineLabel =
    picked?.label ??
    { parakeet: 'Parakeet v3', cohere: COHERE_NANO_SPEC.label, whisper: whisperSpec.label, tinyasr: 'TinyASR' }[
      recommendedEngine
    ]
  const coreLabel = safeCores === 1 ? '1 core' : `${safeCores} cores`
  const tierLabel =
    profile.hardwareClass === 'high-end' ? 'High-spec' : profile.hardwareClass === 'balanced' ? 'Balanced' : 'Compact'
  return {
    recommendedEngine,
    whisperLabel: whisperSpec.label,
    whisperSize,
    summaryLine: `${tierLabel} device (${safeRam} GB RAM · ${coreLabel}) · Default: ${engineLabel}`
  }
}

/**
 * Unified, pickable Speech & Audio model chooser in Settings -> Speech & Audio.
 * Shows every supported live transcription engine clearly,
 * highlights the hardware-analyzed default for this machine, and lets the user override freely.
 */
export function SpeechModelCatalog({
  settings,
  patch,
  platformWindows = isWindows,
  models = [],
  parakeetReady = false
}: {
  settings: SpeechCatalogSettings
  patch: (p: Partial<PublicSettings>) => void
  platformWindows?: boolean
  /** The cards of "Speech on this computer": the same pick and warnings. */
  models?: readonly SpeechModelCard[]
  parakeetReady?: boolean
}): JSX.Element {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const tierState = useSpeechTierState()

  useEffect(() => {
    if (!hasBridge) return
    if (settings.asrEngine !== 'whisper' && settings.asrEngine !== 'cohere') return
    const followUp = setTimeout(() => void refreshSpeechTierState(), 250)
    return () => clearTimeout(followUp)
  }, [hasBridge, settings.asrEngine])

  const hardwareUnverified = hasBridge && (!tierState || tierState.status === 'unavailable' || tierState.ramGB <= 0)
  const ramGB = hasBridge ? (tierState?.ramGB ?? 0) : 16
  const cpuCores = hasBridge ? (tierState?.cpuCores ?? 0) : 6
  const picked = models.find((model) => model.picked)?.id
  const parakeetProblem = models.find((model) => model.id === 'parakeet-v3')?.problem
  const hw = useMemo(
    () =>
      buildSpeechHardwareDefaults({
        ramGB,
        cpuCores,
        windows: platformWindows,
        locale: typeof navigator === 'undefined' ? undefined : navigator.language,
        platform: tierState?.platform,
        arch: tierState?.arch,
        recommendedTierId: hardwareUnverified ? 'whisper-base' : tierState?.recommendedTierId,
        picked
      }),
    [
      ramGB,
      cpuCores,
      platformWindows,
      tierState?.platform,
      tierState?.arch,
      tierState?.recommendedTierId,
      hardwareUnverified,
      picked
    ]
  )

  const whisperTierSpec = hardwareUnverified
    ? WHISPER_DEVICE_TIERS['whisper-base']
    : tierState
      ? WHISPER_DEVICE_TIERS[tierState.activeTierId ?? 'whisper-base']
      : WHISPER_DEVICE_TIERS['whisper-turbo']
  const whisperSize = formatWhisperTierSize(whisperTierSpec.totalBytes)

  const engineLocked = settings.managedKeys.includes('asrEngine')

  const cohereHw = evaluateCohereHardware({
    totalMemoryBytes: ramGB * GIB,
    availableMemoryBytes: Math.max(0, ramGB * 0.45) * GIB,
    cpuCores,
    arch: tierState?.arch ?? 'x64',
    platform: tierState?.platform ?? (platformWindows ? 'win32' : 'darwin')
  })
  const cohereState = tierState?.cohere
  const cohereEligible = hardwareUnverified ? false : cohereState ? cohereState.available : cohereHw.eligible
  const cohereReady = cohereState?.ready === true
  const cohereDownloading = cohereState?.status === 'downloading'
  const coherePct = cohereState ? Math.max(0, Math.min(100, Math.round(cohereState.progress * 100))) : 0

  const whisperDownloading = tierState?.status === 'downloading'
  const whisperPct = tierState ? Math.max(0, Math.min(100, Math.round(tierState.progress * 100))) : 0

  // TinyASR's state is its card under "Speech on this computer"; its size is that of the meeting language.
  const tiny = tinyAsrCardOf(models)
  const tinyReady = tinyAsrOnDisk(tiny)
  const tinySize = tinyAsrDownloadSize(settings.asrLanguage ?? 'auto')
  const tinyPct = tiny?.state === 'downloading' ? Math.round(tiny.progress * 100) : undefined
  // Where it cannot run or may not be used, nothing below about its files would be true.
  const tinyOff =
    tiny?.state === 'blocked' ? 'Your organization manages this.' : tiny?.problem === 'component' ? '' : undefined
  const tinyState = !tinySize
    ? 'It does not know your meeting language, so Whisper does those meetings.'
    : tinyPct !== undefined
      ? `Downloading for your device (${tinyPct}%)...`
      : tinyReady
        ? 'Installed offline for live meetings, Speak to Text, and imported recordings.'
        : tiny?.state === 'failed'
          ? 'The download failed. Try again under Speech on this computer.'
          : 'Download it under Speech on this computer. A meeting that needs it asks for it too.'

  const engineCards: EngineCardDef[] = [
    {
      id: 'parakeet',
      title: 'Parakeet v3',
      meta: '25 European languages · Enhanced French · Fast',
      desc: 'NVIDIA Parakeet v3 (0.6B) local speech engine with strong English and French and mid-sentence language switching.',
      ...(parakeetProblem ? { warning: WARNINGS[parakeetProblem] } : {})
    },
    {
      id: 'whisper',
      title: whisperTierSpec.label,
      meta: `99 languages · ${whisperSize}`,
      desc: whisperDownloading
        ? `Downloading for your device (${whisperPct}%)...`
        : tierState?.ready === true
          ? 'Installed offline for live meetings, Speak to Text, and imported recordings.'
          : 'Auto-sized to your computer for 99-language live transcription and imports.',
      ...(whisperDownloading ? { downloadingPct: whisperPct } : {})
    },
    {
      id: 'cohere',
      title: COHERE_TRANSCRIBE_NANO_SPEC.title,
      meta: COHERE_TRANSCRIBE_NANO_SPEC.meta,
      desc: !cohereEligible
        ? hardwareUnverified
          ? (cohereState?.reason ?? 'Device hardware specs unavailable. Requires >= 8 GB RAM and >= 4 cores.')
          : (cohereState?.reason ?? cohereHw.reason)
        : cohereDownloading
          ? `Downloading for your device (${coherePct}%)...`
          : cohereReady
            ? 'Installed offline for live meetings, Speak to Text, and imported recordings.'
            : COHERE_TRANSCRIBE_NANO_SPEC.desc,
      disabled: !cohereEligible,
      ...(cohereDownloading ? { downloadingPct: coherePct } : {})
    },
    {
      id: 'tinyasr',
      title: 'TinyASR',
      meta: [`${TINYASR_LANGUAGES.length} languages`, tinySize, 'Apache-2.0'].filter(Boolean).join(' · '),
      desc: `Telegram's small speech model. ${tinyOff ?? tinyState}`.trim(),
      ...(tiny?.problem ? { warning: warningOf(tiny) } : {}),
      disabled: tiny?.problem === 'component',
      ...(tinyPct !== undefined ? { downloadingPct: tinyPct } : {})
    },
    {
      id: 'apple',
      title: 'Apple Speech',
      meta: platformWindows ? 'Only on a Mac' : 'macOS built-in · Zero extra RAM',
      desc: platformWindows
        ? 'Uses Apple on-device recognition on macOS computers.'
        : 'Uses macOS built-in on-device recognition with minimal memory footprint.',
      disabled: platformWindows
    }
  ]

  // The engine a meeting would run: none under cloud speech, Whisper for a language Parakeet or TinyASR lacks.
  const live =
    resolveSpeechSlot(settings) === 'local'
      ? liveEngineForLanguage(settings.asrEngine, settings.asrLanguage ?? 'auto')
      : null

  const isUsingHardwareDefault = settings.asrEngine === hw.recommendedEngine
  // A switched-off card is never offered as the default.
  const defaultOffered = engineCards.some((card) => card.id === hw.recommendedEngine && !card.disabled)

  const applyHardwareDefault = (): void => {
    if (!engineLocked) patch({ asrEngine: hw.recommendedEngine })
  }

  return (
    <div
      data-speech-model-catalog="1"
      className="flex flex-col gap-3 rounded-xl border border-[var(--cl-border)] bg-white/[0.02] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Speech &amp; Audio models</span>
          <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {tierState ? hw.summaryLine : 'Automatically matched to your computer. You can pick another model below.'}
          </span>
        </div>
        {!isUsingHardwareDefault && !engineLocked && defaultOffered && (
          <button
            type="button"
            onClick={applyHardwareDefault}
            className="no-drag cl-focus rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[color:var(--cl-foreground)] hover:bg-white/[0.07]"
          >
            Use device default
          </button>
        )}
      </div>

      <div className="flex flex-col gap-1.5" role="group" aria-label="Speech transcription models">
        <span className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
          Live transcription &amp; Speak to Text
        </span>
        <div className="flex flex-col gap-1.5">
          {engineCards.map((card) => {
            const active = settings.asrEngine === card.id
            const disabled = engineLocked || card.disabled === true
            // Under a company lock only the card in use keeps the mark.
            const recommended = hw.recommendedEngine === card.id && !card.disabled && (!engineLocked || active)
            // "In use" only for what a meeting would really run, and only once its model is known to be here.
            const running =
              live === card.id &&
              !(card.id === 'cohere' && !cohereReady) &&
              !(card.id === 'parakeet' && !parakeetReady) &&
              !(card.id === 'tinyasr' && (!tinyReady || tinyOff !== undefined)) &&
              !(card.id === 'whisper' && hasBridge && !tierState?.ready)
            return (
              <button
                key={card.id}
                type="button"
                data-speech-engine-option={card.id}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => patch({ asrEngine: card.id })}
                className={[
                  'no-drag cl-focus flex w-full flex-col gap-0.5 rounded-[10px] border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/30'
                    : 'border-[var(--cl-border)] bg-white/[0.02] hover:bg-white/[0.05]',
                  disabled ? 'cursor-not-allowed opacity-55' : ''
                ].join(' ')}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
                    {card.title}
                    <span className="text-[11px] font-normal text-[color:var(--cl-muted-foreground)]">{card.meta}</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    {recommended && (
                      <span className="rounded-full bg-[var(--cl-muted-30)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]">
                        Device default
                      </span>
                    )}
                    {(active || running) && (
                      <span className="rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]">
                        {running ? 'In use' : 'Selected'}
                      </span>
                    )}
                  </span>
                </div>
                <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{card.desc}</span>
                {card.warning && (
                  <span className="text-[11px] leading-snug text-[color:var(--cl-foreground)]">{card.warning}</span>
                )}
                {card.downloadingPct !== undefined && (
                  <span
                    role="progressbar"
                    aria-label={`${card.title} download progress`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={card.downloadingPct}
                    className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-[color:var(--cl-border)]"
                  >
                    <span
                      className="block h-full rounded-full bg-[color:var(--cl-primary)] transition-all"
                      style={{ width: `${card.downloadingPct}%` }}
                    />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
