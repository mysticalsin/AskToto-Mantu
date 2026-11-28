import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, AudioLines, Info, Lock } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  DEFAULT_VOICE_ACTIONS_SETTINGS,
  type VoiceActionsSettings
} from '@shared/voice-actions-settings'
import { ConversationReasonSchema, conversationReasonCopy } from '@shared/conversation/conversation-session'
import { latchDictationNote } from '@shared/voice/chord-recorder'
import type { VoiceStateSnapshot } from '@shared/voice/voice-turn'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { usePermissions } from '../../state'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { managedChipCls } from '../../ui/ManagedChip'
import { HoldChordRecorder } from './HoldChordRecorder'
import { PermissionRow } from './PermissionsSection'

const HINT = 'text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]'

/** What the person is told, in one place so Opus reviews the words together. */
export const VOICE_ACTIONS_COPY = {
  title: 'Voice actions',
  desc:
    'Hold the shortcut and say what you want. Métis answers questions and can open apps, ' +
    'search the web and create notes. It asks before it creates or changes anything.',
  toggleLabel: 'Use voice actions',
  toggleFailed: 'Could not update Use voice actions. Try again.',
  preview: 'Off until you turn it on.',
  managed: "Your organization sets this. You can't change it here.",
  cloudOnly: 'Your organization requires cloud speech. Voice actions use on-device speech.',
  stopped: 'The voice shortcut stopped working. Restart Métis.',
  unavailable: "Hold to talk isn't available on this computer yet.",
  paused: 'The shortcut is paused until you sign in to Métis or unlock your screen.',
  latchLabel: 'Double press to keep listening',
  latchDesc: 'Press the shortcut twice quickly to listen hands-free, then press it once to stop.',
  wakeLabel: 'Listen for “Hey Métis”',
  wakeDescMac:
    'Keeps the microphone on to hear “Hey Métis”. Speech is processed on this Mac and never saved. Uses more battery.',
  wakeDescWin:
    'Keeps the microphone on to hear “Hey Métis”. Speech is processed on this computer and never saved. ' +
    'Uses more battery.',
  micWhy: 'Voice actions listen only while you hold the shortcut. Métis needs your microphone to hear you.',
  conversationLabel: 'Enable continuous conversation',
  conversationDesc: 'Opt in to an ongoing voice conversation. Métis listens in short turns until you stop it.',
  conversationStart: 'Start conversation',
  startFailed: 'Could not start the conversation. Try again.',
  conversationNeedsVoice: 'Turn on Voice actions above to use spoken conversations.',
  conversationNeedsToggle: 'Turn on continuous conversation below to start a spoken conversation.'
} as const

/** The double-press row is a way to keep listening. It stays hidden when that cannot happen. */
export function showDoublePressLatch(input: { noMic: boolean; shortcutUnavailable: boolean }): boolean {
  return !input.noMic && !input.shortcutUnavailable
}

/** The hold shortcut is the same offer. It stays hidden when this computer cannot use it. */
export function showVoiceHoldChord(input: { noMic: boolean; shortcutUnavailable: boolean }): boolean {
  return showDoublePressLatch(input)
}

/**
 * The keyboard list offers the chord only when Speech can still change it.
 * An unknown microphone does not show the chord. A null shortcut, once a microphone is confirmed, keeps the
 * read-only chord and the pointer to Speech.
 */
export function voiceShortcutListNote(input: {
  noMic: boolean | null
  shortcut: 'running' | 'paused' | 'stopped' | 'unavailable' | null
}): string | null {
  if (input.shortcut === 'unavailable') return VOICE_ACTIONS_COPY.unavailable
  if (input.noMic == null) return 'Checking whether a microphone is connected.'
  if (input.noMic) return 'No microphone was found, so voice actions cannot hear you.'
  return null
}

/** The double-press row only explains the shortcut when that shortcut can hear this computer. */
export function voiceLatchDesc(input: {
  managed: boolean
  noMic: boolean
  shortcutUnavailable: boolean
  on: boolean
}): string | undefined {
  if (input.managed || input.noMic || input.shortcutUnavailable) return undefined
  if (!input.on) return 'Turn on Use voice actions above. This stays off until then.'
  return VOICE_ACTIONS_COPY.latchDesc
}

/** The card line. Unknown means the microphone list has not been read, so it does not offer hold to talk yet. */
export function voiceActionsIntro(input: { noMic: boolean | null; shortcutUnavailable: boolean }): string {
  if (input.shortcutUnavailable) return VOICE_ACTIONS_COPY.unavailable
  if (input.noMic == null) return 'Checking whether a microphone is connected.'
  if (input.noMic) return 'No microphone was found, so voice actions cannot hear you.'
  return VOICE_ACTIONS_COPY.desc
}

/**
 * The conversation line under Voice actions (LISTEN-AC-19).
 * When the microphone is missing and hold to talk is already unavailable, the card says that.
 * This line must not add a second microphone sentence.
 */
export function voiceConversationReason(input: {
  managed: boolean
  cloudOnly: boolean
  noMic: boolean
  shortcutUnavailable: boolean
  on: boolean
  conversationEnabled: boolean
}): string | null {
  if (input.managed || input.cloudOnly || (input.noMic && input.shortcutUnavailable)) return null
  if (!input.noMic && !input.on) return VOICE_ACTIONS_COPY.conversationNeedsVoice
  if (!input.noMic && input.on && !input.conversationEnabled) return VOICE_ACTIONS_COPY.conversationNeedsToggle
  return null
}

/** Voice actions state from main: the effective on/off (build default, QA, policy) and whether the shortcut runs. */
function useVoiceSnapshot(): VoiceStateSnapshot | null {
  const [snapshot, setSnapshot] = useState<VoiceStateSnapshot | null>(null)
  useEffect(() => {
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    void (async () => {
      try {
        const bridge = window.toto.voiceActions
        unsubscribe = bridge.onState((next) => {
          if (!cancelled) setSnapshot(next)
        })
        const current = await bridge.getState()
        if (!cancelled && current)
          setSnapshot((previous) => (previous && previous.revision > current.revision ? previous : current))
      } catch {
        /* no bridge (a test host): the section still renders from settings */
      }
    })()
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [])
  return snapshot
}

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className={`flex items-start gap-1.5 px-1 py-1 ${HINT}`}>
      <span className="mt-px shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}

/**
 * Settings › Speech › Voice actions (V06). Every control applies at once (no Save, HIG S6). It never asks the
 * system for anything on its own: the microphone row appears only once voice actions are on and the OS has not
 * granted it, says why in one sentence, and raises the system prompt only from its Continue button.
 */
export function VoiceActionsSection({
  settings,
  patch,
  windows
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  windows?: boolean
}): JSX.Element {
  const voice: VoiceActionsSettings = settings.voiceActions ?? DEFAULT_VOICE_ACTIONS_SETTINGS
  const snapshot = useVoiceSnapshot()
  const { permissions } = usePermissions()
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const writeGen = useRef(0)
  const startBusy = useRef(false)
  // An explicit windows flag is for tests. The live app omits it and follows this computer.
  const host = windows === undefined ? settingsCopyPlatform() : windows ? 'windows' : 'mac'
  const platform = host === 'mac' ? 'darwin' : 'win32'
  const chordKey = host === 'mac' ? 'mac' : 'win'
  const chord = voice.holdChord[chordKey]
  const cloudOnly = isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive))
  const managed = settings.managedKeys?.includes('voiceActions') === true
  const conversationEnabled = voice.conversation.enabled === true

  // `null` follows the build default (on in QA builds, off as a Preview in release builds); a boolean is a choice.
  const chosen = typeof voice.enabled === 'boolean'
  const savedOn = !cloudOnly && (chosen ? voice.enabled === true : snapshot?.enabled === true)
  const on = cloudOnly ? false : (pendingEnabled ?? savedOn)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (pendingEnabled !== null && voice.enabled === pendingEnabled) setPendingEnabled(null)
  }, [pendingEnabled, voice.enabled])

  const startConversation = (): void => {
    if (startBusy.current) return
    startBusy.current = true
    setStartError(null)
    void (async () => {
      try {
        const result = await window.toto.conversation.start()
        if (!mountedRef.current || result.ok !== false) return
        const parsed = ConversationReasonSchema.safeParse(result.reason)
        setStartError(parsed.success ? conversationReasonCopy(parsed.data) : VOICE_ACTIONS_COPY.startFailed)
      } catch {
        if (mountedRef.current) setStartError(VOICE_ACTIONS_COPY.startFailed)
      } finally {
        startBusy.current = false
      }
    })()
  }
  const audioDevices = useAudioDeviceCounts()
  const noMic: boolean | null = audioDevices == null ? null : audioDevices.input === 0
  const micUnconfirmed = noMic !== false
  const canStartConversation = on && conversationEnabled && !managed && !cloudOnly && noMic === false
  const shortcutUnavailable = on && snapshot?.shortcut === 'unavailable'
  const subDisabled = managed || !on || shortcutUnavailable
  const conversationReason = voiceConversationReason({
    managed,
    cloudOnly,
    noMic: noMic === true,
    shortcutUnavailable,
    on,
    conversationEnabled
  })
  const conversationReasonId = conversationReason ? 'voice-actions-conversation-reason' : undefined
  const preview = !chosen && snapshot !== null && !snapshot.enabled && !cloudOnly

  const notifyRecorder = (active: boolean): void => {
    try {
      void Promise.resolve(window.toto.voiceActions.setChordRecorderActive(active)).catch(() => null)
    } catch {
      /* no bridge */
    }
  }
  const latchNote = latchDictationNote(chord, platform)
  const micStatus = permissions?.microphone
  const needsMic = on && (micStatus === 'denied' || micStatus === 'unknown')

  return (
    <Section
      title={VOICE_ACTIONS_COPY.title}
      desc={voiceActionsIntro({ noMic, shortcutUnavailable })}
      notice={noMic === true && !shortcutUnavailable ? 'error' : 'consent'}
      icon={AudioLines}
    >
      <ToggleRow
        label={VOICE_ACTIONS_COPY.toggleLabel}
        on={micUnconfirmed ? false : on}
        onChange={(value) => {
          const gen = ++writeGen.current
          setPendingEnabled(value)
          setToggleError(null)
          const rollback = (): void => {
            if (!mountedRef.current || writeGen.current !== gen) return
            setPendingEnabled(null)
            setToggleError(VOICE_ACTIONS_COPY.toggleFailed)
          }
          try {
            const result = patch({ voiceActions: { ...voice, enabled: value } })
            void Promise.resolve(result).catch(rollback)
          } catch {
            rollback()
          }
        }}
        disabled={settings.managedKeys.includes('voiceActions') || cloudOnly || micUnconfirmed}
        managedChip={managed}
      >
        {toggleError ? (
          <p role="status" aria-live="polite" className={`mt-1 ${HINT}`}>
            {toggleError}
          </p>
        ) : null}
        {preview && (
          <div className={`mt-1 flex flex-wrap items-center gap-2 ${HINT}`}>
            <span className={managedChipCls}>Preview</span>
            <span>{VOICE_ACTIONS_COPY.preview}</span>
          </div>
        )}
      </ToggleRow>
      {managed && <Notice icon={<Lock size={12} aria-hidden />}>{VOICE_ACTIONS_COPY.managed}</Notice>}
      {cloudOnly && <Notice icon={<Info size={12} aria-hidden />}>{VOICE_ACTIONS_COPY.cloudOnly}</Notice>}
      {micUnconfirmed && !startError ? null : (
      <div
        className="mt-1 flex flex-col gap-1 border-t border-[var(--cl-border)] pt-2 pl-3"
        aria-describedby={conversationReasonId}
      >
        {conversationReason ? (
          <p id="voice-actions-conversation-reason" className={HINT}>
            {conversationReason}
          </p>
        ) : null}
        {micUnconfirmed ? null : (
          <ToggleRow
            label={VOICE_ACTIONS_COPY.conversationLabel}
            desc={VOICE_ACTIONS_COPY.conversationDesc}
            on={conversationEnabled}
            onChange={(enabled) =>
              void patch({ voiceActions: { ...voice, conversation: { ...voice.conversation, enabled } } })
            }
            disabled={!on || settings.managedKeys.includes('voiceActions') || cloudOnly}
            describedBy={!on && !managed && !cloudOnly ? conversationReasonId : undefined}
            managedChip={managed}
          />
        )}
        {micUnconfirmed ? null : (
          <button
            type="button"
            data-metis-conversation-start
            disabled={!canStartConversation}
            aria-describedby={conversationReasonId}
            onClick={startConversation}
            className={
              'no-drag cl-focus w-fit rounded-md border border-[var(--cl-border)] px-2.5 py-1.5 text-xs ' +
              'font-medium text-[color:var(--cl-foreground)] disabled:cursor-not-allowed disabled:opacity-50'
            }
          >
            {VOICE_ACTIONS_COPY.conversationStart}
          </button>
        )}
        {startError ? (
          <p role="status" className={HINT}>
            {startError}
          </p>
        ) : null}
      </div>
      )}
      {on && snapshot?.shortcut === 'stopped' && (
        <Notice icon={<AlertCircle size={12} aria-hidden />}>
          {VOICE_ACTIONS_COPY.stopped}{' '}
          <button
            type="button"
            onClick={() => void window.toto.relaunch().catch(() => null)}
            className="no-drag cl-focus font-medium text-[color:var(--cl-primary)] hover:underline"
          >
            Restart
          </button>
        </Notice>
      )}
      {on && snapshot?.shortcut === 'paused' && (
        <Notice icon={<Info size={12} aria-hidden />}>{VOICE_ACTIONS_COPY.paused}</Notice>
      )}
      {showVoiceHoldChord({ noMic: micUnconfirmed, shortcutUnavailable }) ? (
      <div
        className={[
          'mt-1 flex flex-col border-t border-[var(--cl-border)] pt-1 pl-3 transition-opacity',
          subDisabled ? 'opacity-60' : ''
        ].join(' ')}
        data-voice-sub-rows={subDisabled ? 'disabled' : 'enabled'}
      >
        <HoldChordRecorder
          tokens={chord}
          defaultTokens={DEFAULT_VOICE_ACTIONS_SETTINGS.holdChord[chordKey]}
          platform={platform}
          disabled={subDisabled}
          onCommit={(tokens) =>
            void patch({ voiceActions: { ...voice, holdChord: { ...voice.holdChord, [chordKey]: tokens } } })
          }
          onRecordingChange={notifyRecorder}
        />
        <ToggleRow
          label={VOICE_ACTIONS_COPY.latchLabel}
          desc={voiceLatchDesc({ managed, noMic: micUnconfirmed, shortcutUnavailable, on })}
          on={!managed && !on ? false : voice.doublePressLatch}
          onChange={(v) => void patch({ voiceActions: { ...voice, doublePressLatch: v } })}
          disabled={settings.managedKeys.includes('voiceActions') || !on}
          managedChip={false}
        >
          {latchNote && <div className={`mt-0.5 ${HINT}`}>{latchNote}</div>}
        </ToggleRow>
      </div>
      ) : null}

      {needsMic && permissions && noMic === false && (
        <div className="mt-2">
          <PermissionRow
            kind="microphone"
            label="Microphone"
            status={permissions.microphone}
            windows={host === 'windows'}
            linux={host === 'linux'}
            why={VOICE_ACTIONS_COPY.micWhy}
          />
        </div>
      )}
    </Section>
  )
}
