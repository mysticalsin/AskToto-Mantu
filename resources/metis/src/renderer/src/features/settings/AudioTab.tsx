import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { AlertCircle, Headphones, Info, MessageSquare, MessageSquareQuote, Mic, Volume2 } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { LANGUAGE_OPTIONS } from '@shared/lang-id'
import { spokenLanguageChoices } from '@shared/parakeet-languages'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { effectiveCloudSttProvider, type CloudSttProviderId } from '@shared/cloud-stt-provider'
import { MODEL_POLICY_CAPABILITY_LABELS } from '@shared/model-policy'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import { screenReaderFromAvailability } from '../../lib/ask-placeholder'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { FieldHint, TextButton } from '../../components/ui'
import { LazyInput } from '../../ui/LazyText'
import { ctl } from '../../ui/ctl'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { AsrModelRow } from './AiSection'
import type { OptionalComponentsBridge } from './OptionalComponentsSection'
import type { SpeechPackBridge } from './SpeechPackSection'
import { OnDeviceSpeechSettings } from './OnDeviceSpeechSettings'
import { CloudSpeechSection } from './CloudSpeechSection'
import { MicLevelMeter } from './MicLevelMeter'
import { VoiceActionsSection } from './VoiceActionsSection'
import { DictationSection } from './DictationSection'
import { LiveTranslationRow } from './LiveTranslationRow'
import { VocabCorrectionsTextarea, VocabSuggestions } from './AudioVocab'
import { ProactiveControlsSection } from './ProactiveControlsSection'
import { parseAsrCorrections, sameAsrCorrections, serializeAsrCorrections } from '../../lib/asr-corrections'
import { acquireInteractiveMic } from '../../lib/input-mic-admission'
import { createLatestTicket } from '../../lib/latest-ticket'
export { parseAsrCorrections, sameAsrCorrections, serializeAsrCorrections } from '../../lib/asr-corrections'

export { LazyTextarea } from '../../ui/LazyText'
// Local extension until PublicSettings exposes the WebGPU-to-WASM ASR downgrade marker.
type SettingsWithAsrWebgpuFallback = PublicSettings & { asrWebgpuFallbackAt?: number | null }
type AsrCorrection = PublicSettings['asrCorrections'][number]

function getAudioChoices(): {
  id: PublicSettings['audioSource']
  label: string
  desc: string
  perm: string
  icon: typeof Mic
}[] {
  const host = settingsCopyPlatform()
  const them =
    host === 'windows'
      ? 'Captures your speaker output automatically (no prompt)'
      : host === 'mac'
        ? 'Needs Screen Recording'
        : 'Uses this computer’s speaker output'
  const both =
    host === 'windows'
      ? 'Needs Mic; captures your speaker output automatically (no prompt)'
      : host === 'mac'
        ? 'Needs Mic + Screen Recording'
        : 'Needs a microphone and this computer’s speaker output'
  return [
    {
      id: 'both',
      label: 'Both',
      desc: 'You + them',
      perm: both,
      icon: Headphones
    },
    {
      id: 'system',
      label: 'Them',
      desc: 'The other person',
      perm: them,
      icon: Volume2
    },
    { id: 'mic', label: 'You', desc: 'Your mic only', perm: 'Needs a microphone', icon: Mic }
  ]
}

const AUDIO_SOURCE_LOCK_REASON =
  "Your organization chooses whose audio is transcribed. You can't change it here."

/** The line under Quiet mode follows the choice. The calls choice keeps its own share caveat. */
export function quietModeHelp(mode: string): string {
  if (mode === 'off') return 'Métis does not stay quiet.'
  if (mode === 'always') return 'Métis stays quiet all the time.'
  return 'Stay quiet during calls and screen sharing'
}

/** The off-state line for preloading the screen. A missing reader must not promise that turning it on will read. */
export function preloadScreenOffHint(readerOff: boolean): string {
  if (readerOff) return `This stays off. ${SCREEN_READER_ABSENT}`
  return 'This stays off until you turn it on. It then reads the screen on this device when you switch windows, so a screen question can answer without a new capture. Nothing extra is sent, and Private View turns it off.'
}

/**
 * The preload switch. A missing reader shows off and does not write the saved choice.
 * `managedChip` is only the organisation lock: ToggleRow would otherwise treat every disable as managed.
 */
export function preloadScreenControl(input: {
  savedOn: boolean
  readerOff: boolean
  managed: boolean
}): { on: boolean; disabled: boolean; managedChip: boolean; writes: boolean } {
  return {
    on: input.readerOff ? false : input.savedOn,
    disabled: input.managed || input.readerOff,
    managedChip: input.managed,
    writes: !input.readerOff
  }
}

/** Both devices are known to be missing, so the three Listen to choices cannot run. */
export function listenToChoicesAbsent(devices: { input: number; output: number } | null): boolean {
  return devices != null && devices.input === 0 && devices.output === 0
}

export const LISTEN_TO_ABSENT = 'No microphone or speaker was found, so there is no audio to choose.'

/** Spell known names. With nothing to hear, it does not say meeting names are being used. */
export function spellKnownNamesDesc(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) {
    return 'No meeting is being transcribed, so names from saved meetings are not used yet. Your own corrections below always win.'
  }
  return 'Uses names from saved meetings in later transcripts. Your own corrections below always win.'
}

/** Vocabulary stays editable. With nothing to hear, it is not applied to a meeting. */
export function vocabCorrectionsNote(noAudio: boolean): string | null {
  if (!noAudio) return null
  return 'No microphone or speaker was found, so these corrections are not applied to a meeting yet.'
}

/** The Listen to card. With nothing to hear, it does not say a meeting is being transcribed. */
export function listenToSectionDesc(absent: boolean | null): string {
  if (absent == null) return 'Checking whether a microphone or speaker is connected.'
  if (absent) return LISTEN_TO_ABSENT
  return 'Whose audio Métis transcribes during a meeting.'
}

/** The line under a Listen to choice. A missing device is named. A present device keeps the requirement. */
export function audioChoiceLine(
  id: PublicSettings['audioSource'],
  perm: string,
  devices: { input: number; output: number } | null
): string {
  if (!devices) return perm
  const noMic = devices.input === 0
  const noSpeaker = devices.output === 0
  if (id === 'mic' && noMic) return 'No microphone was found.'
  if (id === 'system' && noSpeaker) return 'No speaker was found.'
  if (id === 'both' && noMic && noSpeaker) return 'No microphone or speaker was found.'
  if (id === 'both' && noMic) return 'No microphone was found.'
  if (id === 'both' && noSpeaker) return 'No speaker was found.'
  return perm
}

/** The three sound switches share one sentence when this computer has nothing to play them on. */
export function speakerSoundsAbsent(): string {
  return 'This computer has no speaker output, so the recording chime, sound cues, and interface sounds cannot play.'
}

/** Auto-answer. One reason: a missing microphone, otherwise a missing AI, otherwise the real behavior. */
export function autoAnswerDesc(input: { noMic: boolean | null; canDraft: boolean }): string {
  if (input.noMic == null) return 'Checking whether a microphone is connected.'
  if (input.noMic) return 'No microphone was found, so a reply cannot start.'
  if (!input.canDraft) return 'No AI is connected, so this cannot draft a reply.'
  return 'Draft a reply the moment they ask a question.'
}

/** Instant suggestions need an AI and a live meeting. One reason, or null when the switch can show. */
export function instantSuggestionsNote(input: { canPrepare: boolean; noMic: boolean | null }): string | null {
  if (input.noMic == null) return 'Checking whether a microphone is connected.'
  if (!input.canPrepare) return 'No AI is connected, so this cannot prepare a reply.'
  if (input.noMic) return 'No microphone was found, so a live meeting cannot prepare a reply.'
  return null
}

/** The spoken-language hint. With nothing to hear, it does not describe a meeting. */
export function spokenLanguageHint(engine: string, noAudio: boolean): string {
  if (noAudio) return 'No microphone or speaker was found, so there is no spoken language to detect.'
  if (engine === 'parakeet') {
    return 'Parakeet detects the language itself, including English, French, Spanish, Portuguese, and Italian. Choose a language it does not cover, such as Japanese, and that meeting uses Whisper.'
  }
  return 'The language meetings usually start in. Auto follows the conversation. A change applies immediately, including during a meeting.'
}

/** A live transcript needs something to hear. The row stays off when this computer has neither device. */
export function liveTranscriptDesc(noAudio: boolean): string {
  if (noAudio) return 'No microphone or speaker was found, so there is no live transcript to show.'
  return 'Shows the transcript next to suggested replies. Off leaves only the replies.'
}

/**
 * The review transcript row. With nothing to hear, a meeting cannot end in a transcript, so the switch
 * shows off and does not write the saved choice. `managedChip` is only the organisation lock.
 */
export function reviewTranscriptRow(input: {
  savedOn: boolean
  noAudio: boolean | null
  managed: boolean
}): { on: boolean; disabled: boolean; managedChip: boolean; writes: boolean; desc: string } {
  if (input.noAudio == null) {
    return {
      on: false,
      disabled: true,
      managedChip: input.managed,
      writes: false,
      desc: 'Checking whether a microphone or speaker is connected.'
    }
  }
  if (input.noAudio) {
    return {
      on: false,
      disabled: true,
      managedChip: input.managed,
      writes: false,
      desc: 'No microphone or speaker was found, so there is no transcript to show when a meeting ends.'
    }
  }
  return {
    on: input.savedOn,
    disabled: input.managed,
    managedChip: input.managed,
    writes: !input.managed,
    desc: 'Shows the full transcript when the meeting ends. Off leaves the summary, with the transcript one click away.'
  }
}

function AudioChoices({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const locked = settings.managedKeys.includes('audioSource')
  const devices = useAudioDeviceCounts()
  if (!devices || listenToChoicesAbsent(devices)) return <></>
  const missing = (id: PublicSettings['audioSource']): boolean => {
    if (!devices) return false
    if (id === 'mic') return devices.input === 0
    if (id === 'system') return devices.output === 0
    return devices.input === 0 || devices.output === 0
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {locked ? (
        <p
          id="audio-source-lock-reason"
          className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]"
        >
          {AUDIO_SOURCE_LOCK_REASON}
        </p>
      ) : null}
      <div className="grid min-w-0 grid-cols-3 gap-2">
      {getAudioChoices().map((c) => {
        const active = c.id === settings.audioSource
        const unavailable = missing(c.id)
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={active}
            disabled={locked || unavailable}
            aria-describedby={locked ? 'audio-source-lock-reason' : undefined}
            title={unavailable ? audioChoiceLine(c.id, c.perm, devices) : undefined}
            onClick={() => patch({ audioSource: c.id })}
            className={[
              'no-drag cl-focus flex min-w-0 w-full flex-col items-center gap-1 rounded-[var(--cl-radius)] border px-2 py-3 text-center transition-colors',
              active
                ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]'
                : 'border-[var(--cl-border)] bg-white/[0.02] hover:bg-white/[0.05]',
              locked || unavailable ? 'opacity-60 cursor-not-allowed' : ''
            ].join(' ')}
          >
            <c.icon
              size={16}
              className={active ? 'text-[color:var(--cl-primary)]' : 'text-[color:var(--cl-muted-foreground)]'}
            />
            <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">{c.label}</span>
            <span className="min-w-0 break-words text-[11px] text-[color:var(--cl-muted-foreground)]">{c.desc}</span>
            <span className="min-w-0 break-words text-[11px] text-[color:var(--cl-muted-foreground)]">
              {audioChoiceLine(c.id, c.perm, devices)}
            </span>
          </button>
        )
      })}
      </div>
    </div>
  )
}

/** Microphone chooser: system default plus any input device (built-in, AirPods, iPhone, a headset).
 *  Device labels are blank until mic permission is granted once, so we offer a one-click reveal. The
 *  actual capture (lib/listen.ts) falls back to the default if the chosen device has disconnected. */
function MicPicker({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const unlockAbortRef = useRef<AbortController | null>(null)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [devicesKnown, setDevicesKnown] = useState(false)
  const [needsPerm, setNeedsPerm] = useState(false)
  const [unlockState, setUnlockState] = useState<'idle' | 'pending' | 'denied'>('idle')
  const unlockStateRef = useRef<'idle' | 'pending' | 'denied'>('idle')
  const unlockAttempt = useRef(0)
  const micLive = useRef(true)
  // Bumped whenever unlockLabels() lands a fresh permission grant — passed to MicLevelMeter so it
  // re-acquires the stream instead of staying stuck on "No signal" (deviceId alone doesn't change here).
  const [permNonce, setPermNonce] = useState(0)

  const latestRefresh = useRef(createLatestTicket())
  const refresh = useCallback(async (): Promise<boolean> => {
    const isLatest = latestRefresh.current.next()
    try {
      const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
      if (!isLatest()) return true // a newer device change started its own lookup; this result is out of date
      const unlabeled = mics.length > 0 && mics.every((d) => !d.label) // labels blank until permission granted
      setNeedsPerm(unlabeled)
      setDevices(mics)
      setDevicesKnown(true)
      return unlabeled
    } catch {
      if (isLatest()) {
        setDevices([])
        setDevicesKnown(true)
      }
      return true
    }
  }, [])

  useEffect(() => {
    void refresh()
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh)
  }, [refresh])

  useEffect(() => {
    micLive.current = true
    return () => {
      micLive.current = false
      unlockAbortRef.current?.abort()
    }
  }, [])

  const unlockLabels = useCallback(async (): Promise<void> => {
    if (unlockStateRef.current === 'pending') return
    const attempt = unlockAttempt.current + 1
    unlockAttempt.current = attempt
    unlockStateRef.current = 'pending'
    setUnlockState('pending')
    const controller = new AbortController()
    unlockAbortRef.current?.abort()
    unlockAbortRef.current = controller
    const finish = (next: 'idle' | 'denied'): void => {
      if (!micLive.current || unlockAttempt.current !== attempt) return
      unlockStateRef.current = next
      setUnlockState(next)
    }
    try {
      const { stream: s, admission } = await acquireInteractiveMic(
        { audio: true },
        'conversation',
        'deliberate-talk',
        controller.signal
      )
      s.getTracks().forEach((t) => t.stop()) // just needed the grant so labels populate
      await admission.release()
      const unlabeled = await refresh()
      if (unlabeled) finish('denied')
      else {
        finish('idle')
        if (micLive.current && unlockAttempt.current === attempt) setPermNonce((n) => n + 1)
      }
    } catch {
      finish('denied')
    } finally {
      if (unlockAbortRef.current === controller) unlockAbortRef.current = null
    }
  }, [refresh])

  const locked = settings.managedKeys.includes('micDeviceId')
  const noMic = devicesKnown && devices.length === 0
  if (!devicesKnown || noMic) return <></>
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-[12px] text-[color:var(--cl-muted-foreground)]">Microphone</span>
        <select
          value={settings.micDeviceId}
          disabled={locked || noMic}
          onChange={(e) => patch({ micDeviceId: e.target.value })}
          aria-label="Microphone"
          className={'no-drag min-w-0 flex-1 ' + ctl + (locked || noMic ? ' opacity-60' : '')}
        >
          <option value="">{noMic ? 'No microphone' : 'System default'}</option>
          {devices.map((d, i) => (
            <option key={d.deviceId || i} value={d.deviceId}>
              {d.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </select>
        <MicLevelMeter
          deviceId={settings.micDeviceId}
          permissionNonce={permNonce}
          onPermissionGranted={() => void refresh()}
        />
      </div>
      {needsPerm ? (
        <>
          <button
            type="button"
            onClick={() => void unlockLabels()}
            className="no-drag w-fit text-[11px] text-[color:var(--cl-primary)] hover:underline"
          >
            Show device names
          </button>
          {unlockState === 'pending' ? (
            <p role="status" aria-live="polite" className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
              Checking microphone access...
            </p>
          ) : null}
          {unlockState === 'denied' ? (
            <p role="status" aria-live="polite" className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
              Microphone access is needed to list device names. Allow it in Privacy settings.
            </p>
          ) : null}
        </>
      ) : devices.length > 0 ? (
        <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Choose a specific mic, or keep the system default. If a chosen device disconnects, Métis falls back to the
          default so a meeting never loses its mic.
        </span>
      ) : null}
    </div>
  )
}

export function AudioTab({
  settings,
  patch,
  refreshSettings
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  refreshSettings: () => Promise<void>
}): JSX.Element {
  // Root wires these methods through the validated preload API; keep the local feature contract narrow.
  const speechPackBridge: SpeechPackBridge & OptionalComponentsBridge = window.toto
  // Match the worker's fail-closed source selection. A failed/absent probe cannot expose a development
  // preference that has no effect in a production build.
  const [asrBundled, setAsrBundled] = useState(true)
  const quietTitleId = useId()
  const quietHelpId = useId()
  const host = settingsCopyPlatform()
  const audioDevices = useAudioDeviceCounts()
  const noSpeaker = audioDevices != null && audioDevices.output === 0
  const speakerNote = speakerSoundsAbsent()
  const canDraft = settings.providerReady || settings.localSuggestReady || settings.localFallbackReady
  const noMic = audioDevices != null && audioDevices.input === 0
  const micKnown: boolean | null = audioDevices == null ? null : audioDevices.input === 0
  const replyWaitLocked = settings.managedKeys.includes('suggestEverySec')
  const replyWaitPaused = !canDraft || noMic
  const canPrepare = settings.providerReady || settings.localSuggestReady
  const instantNote = instantSuggestionsNote({ canPrepare, noMic: micKnown })
  const vocabNote = vocabCorrectionsNote(noMic && noSpeaker)
  const readerOff = screenReaderFromAvailability(settings.ocrAvailable, host) === 'off'
  const audioUnknown = audioDevices == null
  const review = reviewTranscriptRow({
    savedOn: settings.showFullTranscriptInReview,
    noAudio: audioUnknown ? null : noMic && noSpeaker,
    managed: settings.managedKeys.includes('showFullTranscriptInReview')
  })
  const preload = preloadScreenControl({
    savedOn: settings.backgroundScreenContext,
    readerOff,
    managed: settings.managedKeys.includes('backgroundScreenContext')
  })
  useEffect(() => {
    void window.toto
      .asrBundled()
      .then(setAsrBundled)
      .catch(() => setAsrBundled(true))
  }, [])

  // Parakeet native-addon health. addonError is set when the sherpa-onnx addon itself failed to load
  // (e.g. a wrong-platform build) — a different failure from missing bundled assets, so the Audio
  // tab can say "engine broken in this build" instead of letting the toggle silently do nothing.
  const [parakeetAddonError, setParakeetAddonError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    void window.toto.parakeetStatus().then((st) => {
      if (!cancelled) setParakeetAddonError(st.addonError)
    })
    return () => {
      cancelled = true
    }
  }, [settings.asrEngine])

  const sttPolicy = settings.modelPolicyCapabilities.stt

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-6">
      {sttPolicy && (
        <div className="flex items-center gap-2 rounded-[10px] border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] p-3 text-[12px] text-[color:var(--cl-foreground)]">
          <Info size={14} className="shrink-0 text-[color:var(--cl-primary)]" />
          <span>
            Managed by your organization: {MODEL_POLICY_CAPABILITY_LABELS.stt} uses{' '}
            <strong>{sttPolicy.provider}</strong> ({sttPolicy.model}), set on the Operator portal.
          </span>
        </div>
      )}
      <VoiceActionsSection settings={settings} patch={patch} />
      <DictationSection settings={settings} patch={patch} />
      <ProactiveControlsSection settings={settings} patch={patch} />
      <Section
        title="Listen to"
        desc={listenToSectionDesc(audioDevices == null ? null : listenToChoicesAbsent(audioDevices))}
        notice="privacy"
        icon={Mic}
      >
        <div className="mb-2">
          <ManagedChip keys={settings.managedKeys} k="audioSource" />
        </div>
        <AudioChoices settings={settings} patch={patch} />
        <MicPicker settings={settings} patch={patch} />
        {/* Mic-only capture trace — same after-the-fact contract as asrLastFallbackAt in the
                      Speech tab: a meeting that requested system audio ran with the microphone only, so
                      the other side's speech is missing from the transcript. Persists until dismissed. */}
        {settings.micOnlyFallbackAt != null && (
          <div className="mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
            <span className="min-w-0 flex-1 break-words">
              A recent meeting captured your microphone only. The other side&apos;s audio was not recorded
              {host === 'windows'
                ? ' (check that the call plays through your default output device)'
                : host === 'mac'
                  ? ' (usually the Screen Recording permission)'
                  : ''}
              . {new Date(settings.micOnlyFallbackAt).toLocaleString()}.
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {host === 'mac' && (
                <TextButton onClick={() => void window.toto.openPermissionSettings('screenRecording')}>
                  Open System Settings
                </TextButton>
              )}
              <TextButton onClick={() => patch({ micOnlyFallbackAt: null })}>Dismiss</TextButton>
            </span>
          </div>
        )}
      </Section>
      <Section title="In meetings" icon={Headphones}>
        <label className="flex flex-col gap-1 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
          <span className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
            <span id={quietTitleId}>Quiet mode</span> <ManagedChip keys={settings.managedKeys} k="quietMode" />
          </span>
          <span id={quietHelpId}>{quietModeHelp(settings.quietMode)}</span>
          <select
            aria-labelledby={quietTitleId}
            aria-describedby={
              settings.quietMode === 'calls-and-screen-sharing' ? `${quietHelpId} quiet-share-unknown` : quietHelpId
            }
            value={settings.quietMode}
            onChange={(e) => patch({ quietMode: e.target.value as PublicSettings['quietMode'] })}
            disabled={settings.managedKeys.includes('quietMode')}
            className={'w-full ' + ctl}
          >
            <option value="off">Off</option>
            <option value="calls-and-screen-sharing">During calls and screen sharing</option>
            <option value="always">Always</option>
          </select>
          {settings.quietMode === 'calls-and-screen-sharing' ? (
            <p id="quiet-share-unknown" className="m-0 text-[11px] leading-snug text-[color:var(--cl-foreground)]">
              This computer cannot tell when a screen is being shared, so this choice stays quiet until a share can be
              ruled out.
            </p>
          ) : null}
        </label>
        <LiveTranslationRow settings={settings} patch={patch} />
        {micKnown !== false || !canDraft ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Auto-answer. {autoAnswerDesc({ noMic: micKnown, canDraft })}
          </p>
        ) : (
        <ToggleRow
          label="Auto-answer"
          desc={autoAnswerDesc({ noMic: micKnown, canDraft })}
          on={settings.autoSuggest}
          onChange={(v) => patch({ autoSuggest: v })}
          disabled={settings.managedKeys.includes('autoSuggest')}
          managedChip={settings.managedKeys.includes('autoSuggest')}
          icon={MessageSquare}
        />
        )}
        {micKnown !== false || !canDraft ? null : (
        <label className="flex items-center justify-between gap-3 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
          <span className="flex items-center gap-2">
            {`Wait ${settings.suggestEverySec} seconds between replies`}
            <ManagedChip keys={settings.managedKeys} k="suggestEverySec" />
          </span>
          <input
            type="range"
            min={5}
            max={120}
            step={5}
            value={settings.suggestEverySec}
            disabled={replyWaitLocked || replyWaitPaused}
            onChange={(e) => patch({ suggestEverySec: Number(e.target.value) })}
            aria-label="Seconds between replies"
            className={[
              'no-drag accent-[var(--cl-primary)]',
              replyWaitLocked || replyWaitPaused ? 'opacity-60' : ''
            ].join(' ')}
          />
        </label>
        )}
        {audioUnknown ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Show live transcript. Checking whether a microphone or speaker is connected.
          </p>
        ) : noMic && noSpeaker ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Show live transcript. {liveTranscriptDesc(true)}
          </p>
        ) : (
        <ToggleRow
          label="Show live transcript"
          desc={liveTranscriptDesc(false)}
          on={settings.showLiveTranscript}
          onChange={(v) => patch({ showLiveTranscript: v })}
          disabled={settings.managedKeys.includes('showLiveTranscript')}
          managedChip={settings.managedKeys.includes('showLiveTranscript')}
        />
        )}
        {audioUnknown || (noMic && noSpeaker) ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Show full transcript in review. {review.desc}
          </p>
        ) : (
        <ToggleRow
          label="Show full transcript in review"
          desc={review.desc}
          on={review.on}
          onChange={(v) => {
            if (!review.writes) return
            patch({ showFullTranscriptInReview: v })
          }}
          disabled={review.disabled}
          managedChip={review.managedChip}
        />
        )}
        {!isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive)) && (
          <OnDeviceSpeechSettings settings={settings} patch={patch} bridge={speechPackBridge} bundled={asrBundled} />
        )}
        <CloudSpeechSection settings={settings} patch={patch} />
        {(() => {
          const liveProfile = resolveEnterpriseLiveProfile(settings.enterpriseLive)
          const cloudOnly = isCloudOnlyProfile(liveProfile)
          const cloudProvider = effectiveCloudSttProvider(liveProfile, settings.cloudSttProvider)
          if (cloudOnly) {
            return (
              <div className="flex flex-col gap-1.5 px-1 py-1">
                <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
                  Transcript source
                  <FieldHint text="This organization profile sends meeting audio to Cloudflare Nova-3. On-device Whisper, Parakeet, and Apple Speech stay off for this profile, including when cloud speech fails.">
                    <Info
                      size={12}
                      className="shrink-0 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
                    />
                  </FieldHint>
                  <ManagedChip keys={settings.managedKeys} k="cloudSttProvider" />
                </label>
                <select
                  value={cloudProvider === 'soniox' ? 'cloudflare-nova3' : cloudProvider}
                  onChange={(e) => patch({ cloudSttProvider: e.target.value as CloudSttProviderId })}
                  disabled={settings.managedKeys.includes('cloudSttProvider')}
                  aria-label="Transcript source"
                  className={'w-full ' + ctl}
                >
                  <option value="cloudflare-nova3">Cloudflare Nova-3 · cloud speech</option>
                </select>
                <p className="pl-0.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  Live captions use cloud speech. Audio capture stays on this device; transcripts are transient.
                  Summaries and actions are what get saved.
                </p>
                {cloudProvider === 'cloudflare-nova3' && (
                  <div className="mt-1 flex flex-col gap-2 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.02] p-2.5">
                    <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      Nova uses the Cloudflare token from Settings → AI. Add the account id below. Gateway id is optional.
                      {settings.hasKeys?.cloudflare
                        ? ' Cloudflare token is seated.'
                        : ' Cloudflare token is not seated yet.'}
                    </p>
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                      Cloudflare account id
                      <LazyInput
                        value={settings.cloudflareAccountId ?? ''}
                        disabled={settings.managedKeys.includes('cloudflareAccountId')}
                        onCommit={(v) => patch({ cloudflareAccountId: v.trim() })}
                        placeholder="32 hex characters"
                        aria-label="Cloudflare account id for Nova"
                        className={'w-full ' + ctl}
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                      CF AI Gateway id
                      <LazyInput
                        value={settings.cfAiGatewayId ?? ''}
                        disabled={settings.managedKeys.includes('cfAiGatewayId')}
                        onCommit={(v) => patch({ cfAiGatewayId: v.trim() })}
                        placeholder="default"
                        aria-label="CF AI Gateway id for Nova"
                        className={'w-full ' + ctl}
                      />
                    </label>
                  </div>
                )}
              </div>
            )
          }
          return null
        })()}
        <div className="flex flex-col gap-1.5 px-1 py-1">
          <label className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
            Spoken language
            {audioUnknown || (noMic && noSpeaker) ? null : (
              <FieldHint text={spokenLanguageHint(settings.asrEngine, false)}>
                <Info
                  size={12}
                  className="shrink-0 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
                />
              </FieldHint>
            )}
            <ManagedChip keys={settings.managedKeys} k="asrLanguage" />
          </label>
          {audioUnknown ? (
            <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Checking whether a microphone or speaker is connected.
            </p>
          ) : noMic && noSpeaker ? (
            <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {spokenLanguageHint(settings.asrEngine, true)}
            </p>
          ) : (
            <select
              value={settings.asrLanguage}
              onChange={(e) => patch({ asrLanguage: e.target.value })}
              disabled={settings.managedKeys.includes('asrLanguage')}
              aria-label="Spoken language"
              className={'w-full ' + ctl}
            >
              <option value="auto">Auto · detect per phrase</option>
              {spokenLanguageChoices(settings.asrEngine, settings.asrLanguage, LANGUAGE_OPTIONS).map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </div>
        {/* Engine broken in this build (native addon failed to load) — distinct from missing
                      packaged assets, which require a complete installer. */}
        {parakeetAddonError != null && (
          <div className="-mt-1 flex items-start gap-1.5 pl-1 text-[11px] leading-snug text-[color:var(--cl-destructive)]">
            <AlertCircle size={12} className="mt-0.5 shrink-0" />
            <span>
              The Parakeet engine can&apos;t load in this build: {parakeetAddonError}. This is an engine problem, not a
              missing model download. Meetings will use Whisper until a build with a working engine is installed.
            </span>
          </div>
        )}
        {settings.asrLastFallbackAt != null && (
          <div className="-mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
            <span className="min-w-0 flex-1 break-words">
              Parakeet failed and auto-switched to Whisper for the rest of a recent meeting.{' '}
              {new Date(settings.asrLastFallbackAt).toLocaleString()}.
            </span>
            <TextButton onClick={() => patch({ asrLastFallbackAt: null })}>Dismiss</TextButton>
          </div>
        )}
        {settings.speechLastCloudFallbackAt != null && (
          <div className="-mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
            <span className="min-w-0 flex-1 break-words">
              Cloud speech wasn&apos;t available, so a recent meeting continued with on-device speech.{' '}
              {new Date(settings.speechLastCloudFallbackAt).toLocaleString()}.
            </span>
            <TextButton onClick={() => patch({ speechLastCloudFallbackAt: null })}>Dismiss</TextButton>
          </div>
        )}
        {!isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive)) && (
          <AsrModelRow engine={settings.asrEngine} />
        )}
        {settings.asrImportTierFallbackAt != null && (
          <div className="-mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
            <span className="min-w-0 flex-1 break-words">
              A recent imported recording used compact Whisper base because the larger import model was unavailable.{' '}
              {new Date(settings.asrImportTierFallbackAt).toLocaleString()}.
            </span>
            <TextButton onClick={() => patch({ asrImportTierFallbackAt: null })}>Dismiss</TextButton>
          </div>
        )}
        {(settings as SettingsWithAsrWebgpuFallback).asrWebgpuFallbackAt != null && (
          <div className="-mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
            <span className="min-w-0 flex-1 break-words">
              A recent live session used Whisper base instead of the requested large model. Packaged builds use Whisper
              base for live transcription. The optional larger download changes imported recordings only.
            </span>
            <TextButton onClick={() => patch({ asrWebgpuFallbackAt: null } as Partial<SettingsWithAsrWebgpuFallback>)}>
              Dismiss
            </TextButton>
          </div>
        )}
        {audioUnknown ? (
          <p className="m-0 px-1 py-2 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Checking whether a microphone or speaker is connected.
          </p>
        ) : noSpeaker ? (
          <p className="m-0 px-1 py-2 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{speakerNote}</p>
        ) : (
          <>
            <ToggleRow
              label="Start-of-recording chime"
              desc="Plays a short tone so everyone knows the moment Métis starts listening."
              on={settings.playListenChime}
              onChange={(v) => patch({ playListenChime: v })}
              disabled={settings.managedKeys.includes('playListenChime')}
              managedChip={settings.managedKeys.includes('playListenChime')}
            />
            <ToggleRow
              label="Sound cues"
              desc="A subtle tone when an answer is ready, and a gentle one if it fails."
              on={settings.soundCues}
              onChange={(v) => patch({ soundCues: v })}
              disabled={settings.managedKeys.includes('soundCues')}
              managedChip={settings.managedKeys.includes('soundCues')}
            />
            <ToggleRow
              label="Interface sounds"
              desc="A soft click when you tap buttons. Turn off for fully silent interaction."
              on={settings.uiSounds}
              onChange={(v) => patch({ uiSounds: v })}
              disabled={settings.managedKeys.includes('uiSounds')}
              managedChip={settings.managedKeys.includes('uiSounds')}
            />
          </>
        )}
        {noMic ? null : (
          <ToggleRow
            label="Rainbow ring on quick actions"
            desc="Show the spinning rainbow border on the quick-action chips."
            on={settings.quickActionsRainbow}
            onChange={(v) => patch({ quickActionsRainbow: v })}
            disabled={settings.managedKeys.includes('quickActionsRainbow')}
          />
        )}
        {instantNote ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Instant suggestions. {instantNote}
          </p>
        ) : (
          <ToggleRow
            label="Instant suggestions"
            desc="Pre-generate 'What to say next' while a meeting is live so it appears instantly. Uses more credits during meetings."
            on={settings.instantSuggestions}
            onChange={(v) => patch({ instantSuggestions: v })}
            disabled={settings.managedKeys.includes('instantSuggestions')}
            managedChip={settings.managedKeys.includes('instantSuggestions')}
          />
        )}
        {readerOff ? (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            Preload screen context (on-device). {preloadScreenOffHint(true)}
          </p>
        ) : (
        <ToggleRow
          label="Preload screen context (on-device)"
          desc={
            !preload.on
              ? preloadScreenOffHint(false)
              : settings.backgroundScreenReady
              ? // Deliberately does not name the local model as the reader: on macOS the
                // reader can be the Vision OCR helper, with no model involved at all.
                "When you switch windows, Métis quietly reads your screen on this device so 'What's on my screen' answers instantly. Stays on your device, nothing extra is sent to the cloud, and Private View turns it off."
              : host === 'windows'
                ? // Windows reads with its built-in OCR (no Screen Recording grant exists there), so the reason is the
                  // window-switch signal or a missing helper; the renderer can't tell which, so it names neither.
                  "Not running on this machine right now: Métis can't tell when you switch windows. Screen asks capture live instead."
                : host === 'linux'
                  ? 'Not running on this machine right now. Screen questions capture live instead.'
                  : // On macOS there is a second way to be off: the reader is gated on Screen
                    // Recording already being granted, because its own capture would otherwise be
                    // what raises the system prompt (MQA-209). The renderer can't tell the two
                    // apart, so name the actionable one first rather than guess wrong.
                    'Not running on this machine. Check Screen Recording under Permissions below (a new grant needs a restart). Screen asks capture live instead.'
          }
          on={preload.on}
          onChange={(v) => {
            if (!preload.writes) return
            patch({ backgroundScreenContext: v })
          }}
          disabled={preload.disabled}
          managedChip={preload.managedChip}
        />
        )}
      </Section>
      <Section
        title="Vocabulary corrections"
        desc="Words the transcriber keeps getting wrong. Fix them once, applied to every meeting."
        icon={MessageSquareQuote}
      >
        {vocabNote ? (
          <p className="m-0 px-1 pb-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">{vocabNote}</p>
        ) : null}
        <ToggleRow
          label="Spell known names correctly"
          desc={spellKnownNamesDesc(audioDevices == null ? null : noMic && noSpeaker)}
          on={settings.asrEntityBias}
          onChange={(v) => patch({ asrEntityBias: v })}
          disabled={settings.managedKeys.includes('asrEntityBias')}
        />
        <VocabCorrectionsTextarea
          corrections={settings.asrCorrections}
          onCommit={(next) => patch({ asrCorrections: next })}
          placeholder={'Metis => Métis\nMantu => Mantu\nparakeet => Parakeet'}
          disabled={settings.managedKeys.includes('asrCorrections')}
          className={[
            ctl,
            'h-20 resize-none text-[12px]',
            settings.managedKeys.includes('asrCorrections') ? 'opacity-60 cursor-not-allowed' : ''
          ].join(' ')}
        />
        <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
          One per line, format: heard =&gt; correct.
        </span>
        <VocabSuggestions settings={settings} patch={patch} />
      </Section>
    </div>
  )
}
