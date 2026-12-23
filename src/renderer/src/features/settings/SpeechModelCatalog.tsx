import { useEffect, useMemo, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'
import { COHERE_DEVICE_TIERS, evaluateCohereHardware } from '@shared/cohere-device-tier'
import {
  SUPERWHISPER_S1_MINI_SPEC,
  VOXTRAL_REALTIME_4B_SPEC,
  selectHardwareSpeechProfile,
  type SpeechEngineOption
} from '@shared/speech-hardware-tier'
import { formatWhisperTierSize, WHISPER_DEVICE_TIERS, type WhisperDeviceTierId } from '@shared/whisper-device-tier'
import { isWindows } from '../../lib/keys'
import { refreshSpeechTierState, useSpeechTierState } from './speech-tier-store'

export type SpeechCatalogSettings = Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'> &
  Partial<Pick<PublicSettings, 'localLlm'>>

interface EngineCardDef {
  id: SpeechEngineOption
  title: string
  meta: string
  desc: string
  disabled?: boolean
  downloadingPct?: number
}

interface AudioModelCardDef {
  id: 'mistral-voxtral-4b' | 'superwhisper-s1-mini'
  title: string
  sizeLabel: string
  desc: string
  eligible: boolean
  recommended: boolean
  ineligibleReason?: string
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
  desc: 'Auto-downloads for your device for 14-language live meetings, Speak to Text, and imports.'
} as const

/**
 * Pure helper that maps hardware specs + platform to the default engine and audio model
 * recommended for this machine, plus clear user-facing copy.
 */
export function buildSpeechHardwareDefaults(input: {
  ramGB: number
  cpuCores: number
  windows: boolean
  platform?: string
  arch?: string
  recommendedTierId?: WhisperDeviceTierId
  voxtralEligible?: boolean
  locale?: string
}): {
  recommendedEngine: SpeechEngineOption
  recommendedAudioModel: 'mistral-voxtral-4b' | 'superwhisper-s1-mini'
  whisperLabel: string
  whisperSize: string
  voxtralEligible: boolean
  s1MiniDefault: boolean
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
  const voxtralEligible = input.voxtralEligible ?? profile.voxtral.eligible
  const recommendedAudioModel = voxtralEligible ? 'mistral-voxtral-4b' : 'superwhisper-s1-mini'
  // The same rule that picks the first engine: a different "default" here would fetch a second model.
  const recommendedEngine = preferredFreshAsrEngine(safeRam * GIB, safeCores, input.locale)
  const engineLabel = {
    parakeet: 'Parakeet v3',
    cohere: COHERE_NANO_SPEC.label,
    whisper: whisperSpec.label
  }[recommendedEngine]
  const coreLabel = safeCores === 1 ? '1 core' : `${safeCores} cores`
  const tierLabel =
    profile.hardwareClass === 'high-end' ? 'High-spec' : profile.hardwareClass === 'balanced' ? 'Balanced' : 'Compact'
  const defaultAudioLabel =
    recommendedAudioModel === 'mistral-voxtral-4b' ? 'Mistral Voxtral Realtime 4B' : 'Superwhisper S1-mini'
  return {
    recommendedEngine,
    recommendedAudioModel,
    whisperLabel: whisperSpec.label,
    whisperSize,
    voxtralEligible,
    s1MiniDefault: profile.s1MiniDefaultActive,
    summaryLine: `${tierLabel} device (${safeRam} GB RAM · ${coreLabel}) · Default: ${engineLabel} + ${defaultAudioLabel}`
  }
}

/**
 * Unified, pickable Speech & Audio model chooser in Settings -> Speech & Audio.
 * Shows every supported live transcription engine and on-device audio/cleanup model clearly,
 * highlights the hardware-analyzed default for this machine, and lets the user override freely.
 */
export function SpeechModelCatalog({
  settings,
  patch,
  platformWindows = isWindows
}: {
  settings: SpeechCatalogSettings
  patch: (p: Partial<PublicSettings>) => void
  platformWindows?: boolean
}): JSX.Element {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const tierState = useSpeechTierState()

  useEffect(() => {
    if (!hasBridge) return
    if (settings.asrEngine !== 'whisper' && settings.asrEngine !== 'cohere') return
    const followUp = setTimeout(() => void refreshSpeechTierState(), 250)
    return () => clearTimeout(followUp)
  }, [hasBridge, settings.asrEngine])

  // Which on-device audio models are on this computer, from main's own disk check. Null until it answers.
  const [localReady, setLocalReady] = useState<ReadonlySet<string> | null>(null)
  useEffect(() => {
    if (typeof window.toto?.localModelsList !== 'function') return
    let open = true
    void window.toto
      .localModelsList()
      .then((models) => open && setLocalReady(new Set(models.filter((m) => m.ready).map((m) => m.id))))
      .catch(() => undefined)
    return () => {
      open = false
    }
  }, [])

  const hardwareUnverified = hasBridge && (!tierState || tierState.status === 'unavailable' || tierState.ramGB <= 0)
  const ramGB = hasBridge ? (tierState?.ramGB ?? 0) : 16
  const cpuCores = hasBridge ? (tierState?.cpuCores ?? 0) : 6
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
        voxtralEligible: hardwareUnverified ? false : tierState?.voxtral?.eligible
      }),
    [
      ramGB,
      cpuCores,
      platformWindows,
      tierState?.platform,
      tierState?.arch,
      tierState?.recommendedTierId,
      tierState?.voxtral?.eligible,
      hardwareUnverified
    ]
  )

  const whisperTierSpec = hardwareUnverified
    ? WHISPER_DEVICE_TIERS['whisper-base']
    : tierState
      ? WHISPER_DEVICE_TIERS[tierState.recommendedTierId]
      : WHISPER_DEVICE_TIERS['whisper-turbo']
  const whisperSize = formatWhisperTierSize(whisperTierSpec.totalBytes)

  const engineLocked = settings.managedKeys.includes('asrEngine')
  const localModelLocked = settings.managedKeys.includes('localLlm')
  const currentLocalModelId = settings.localLlm?.modelId ?? hw.recommendedAudioModel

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

  const engineCards: EngineCardDef[] = [
    {
      id: 'parakeet',
      title: 'Parakeet v3',
      meta: '25 European languages · Enhanced French · Fast',
      desc: 'NVIDIA Parakeet v3 (0.6B) local speech engine with strong English and French and mid-sentence language switching.'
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
      id: 'apple',
      title: 'Apple Speech',
      meta: platformWindows ? 'Only on a Mac' : 'macOS built-in · Zero extra RAM',
      desc: platformWindows
        ? 'Uses Apple on-device recognition on macOS computers.'
        : 'Uses macOS built-in on-device recognition with minimal memory footprint.',
      disabled: platformWindows
    }
  ]

  const voxtralState = tierState?.voxtral
  const voxtralReady = voxtralState?.ready === true
  const voxtralDownloading = voxtralState?.status === 'downloading'
  const voxtralPct = voxtralState ? Math.max(0, Math.min(100, Math.round(voxtralState.progress * 100))) : 0
  const voxtralEligible = hardwareUnverified ? false : voxtralState ? voxtralState.eligible : hw.voxtralEligible
  const audioModelCards: AudioModelCardDef[] = [
    {
      id: 'mistral-voxtral-4b',
      title: VOXTRAL_REALTIME_4B_SPEC.label,
      sizeLabel: formatWhisperTierSize(VOXTRAL_REALTIME_4B_SPEC.totalBytes),
      desc: voxtralDownloading
        ? `Downloading for your device (${voxtralPct}%)...`
        : voxtralReady
          ? 'Installed offline · 13 languages · real-time streaming voice-to-text.'
          : 'Mistral real-time voice-to-text & audio model (13 languages, Apache-2.0).',
      eligible: voxtralEligible,
      recommended: hw.recommendedAudioModel === 'mistral-voxtral-4b',
      ineligibleReason: hardwareUnverified
        ? (voxtralState?.reason ?? 'Device hardware specs unavailable. Requires >= 16 GB RAM and >= 6 cores.')
        : (voxtralState?.reason ?? 'Requires >= 16 GB RAM and >= 6 cores.'),
      ...(voxtralDownloading ? { downloadingPct: voxtralPct } : {})
    },
    {
      id: 'superwhisper-s1-mini',
      title: SUPERWHISPER_S1_MINI_SPEC.label,
      sizeLabel: formatWhisperTierSize(SUPERWHISPER_S1_MINI_SPEC.bytes),
      desc: 'Compact Apache-2.0 speech model tuned for 4-core / 8 GB laptops and zero stutter.',
      eligible: true,
      recommended: hw.recommendedAudioModel === 'superwhisper-s1-mini'
    }
  ]

  const selectAudioModel = (modelId: 'mistral-voxtral-4b' | 'superwhisper-s1-mini'): void => {
    if (localModelLocked) return
    const current = settings.localLlm ?? {
      enabled: true,
      modelId: hw.recommendedAudioModel,
      useFor: { suggest: false, summary: false },
      fallback: false
    }
    patch({ localLlm: { ...current, modelId } })
  }

  const isUsingHardwareDefault =
    settings.asrEngine === hw.recommendedEngine && currentLocalModelId === hw.recommendedAudioModel

  const applyHardwareDefault = (): void => {
    const next: Partial<PublicSettings> = {}
    if (!engineLocked) next.asrEngine = hw.recommendedEngine
    if (!localModelLocked) {
      const current = settings.localLlm ?? {
        enabled: true,
        modelId: hw.recommendedAudioModel,
        useFor: { suggest: false, summary: false },
        fallback: false
      }
      next.localLlm = { ...current, modelId: hw.recommendedAudioModel }
    }
    if (Object.keys(next).length > 0) patch(next)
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
            {tierState ? hw.summaryLine : 'Automatically matched to your computer. You can pick any model below.'}
          </span>
        </div>
        {!isUsingHardwareDefault && !engineLocked && (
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
            const recommended = hw.recommendedEngine === card.id
            const disabled = engineLocked || card.disabled === true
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
                    {active && (
                      <span className="rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]">
                        In use
                      </span>
                    )}
                  </span>
                </div>
                <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{card.desc}</span>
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

      <div
        className="flex flex-col gap-1.5 border-t border-[var(--cl-border)]/70 pt-2.5"
        role="group"
        aria-label="On-device audio models"
      >
        <span className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
          On-device Audio AI &amp; cleanup model
        </span>
        <div className="flex flex-col gap-1.5">
          {audioModelCards.map((card) => {
            const active = currentLocalModelId === card.id
            const present = localReady?.has(card.id) === true || (card.id === 'mistral-voxtral-4b' && voxtralReady)
            const disabled = localModelLocked || !card.eligible
            return (
              <button
                key={card.id}
                type="button"
                data-audio-model-option={card.id}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => selectAudioModel(card.id)}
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
                    <span className="text-[11px] font-normal text-[color:var(--cl-muted-foreground)]">
                      {card.sizeLabel}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    {card.recommended && (
                      <span className="rounded-full bg-[var(--cl-muted-30)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]">
                        Device default
                      </span>
                    )}
                    {active && (
                      <span className="rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]">
                        {present ? 'In use' : localReady ? 'Selected, not downloaded' : 'Selected'}
                      </span>
                    )}
                  </span>
                </div>
                <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  {card.eligible ? card.desc : card.ineligibleReason}
                </span>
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
