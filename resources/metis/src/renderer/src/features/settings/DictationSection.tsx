import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Info, Keyboard, Lock } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { DictationStatus } from '@shared/dictation-status'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { DEFAULT_DICTATION_SETTINGS, DICTATION_LANGUAGE_AUTO, type DictationSettings } from '@shared/dictation-options'
import { DEFAULT_VOICE_ACTIONS_SETTINGS, type VoiceActionsSettings } from '@shared/voice-actions-settings'
import { chordChips } from '@shared/voice/chord-recorder'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { usePermissions } from '../../state'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { pickBridge, totoMembers, useBridgeState, type StateBridge } from '../../components/voice/use-bridge-state'
import { ctl } from '../../ui/ctl'
import { managedChipCls } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { DictationHistory, MyWords, PasteInApps } from './DictationLibrary'
import { HoldChordRecorder } from './HoldChordRecorder'
import { PermissionRow } from './PermissionsSection'
import {
  DICTATION_COPY,
  DICTATION_LANGUAGE_CHOICES,
  accessibilityCardView,
  chordsClash,
  dictationBrokerConfigured,
  dictationLiveLine,
  dictationShortcutNotice,
  dictationTestHint,
  type DictationTestBlock
} from './dictation-section-model'

const HINT = 'text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]'
const DICTATION_OFF_REASON =
  'Turn on Dictation above to configure language, hold mode, warm mic, cue tone, learning, and per-app paste rules.'

function Notice({ icon, children }: { icon: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className={`flex items-start gap-1.5 px-1 py-1 ${HINT}`}>
      <span className="mt-px shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}

/**
 * Settings > Speech > Dictation. Every control applies at once. It never asks the system for anything on its own: the
 * Accessibility button opens the guided System Settings helper, and the microphone row appears only once dictation is on
 * and the OS has not granted it. "Test dictation" is an honest end to end check: it puts the cursor in a box here, and
 * the real key, the real recognizer and the real insertion path put the words in it. Nothing is faked.
 */
export function DictationSection({
  settings,
  patch,
  windows,
  audioInputs,
  audioOutputs
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  windows?: boolean
  /** Set in tests. The live app counts devices itself. */
  audioInputs?: number
  audioOutputs?: number
}): JSX.Element {
  const voice: VoiceActionsSettings = settings.voiceActions ?? DEFAULT_VOICE_ACTIONS_SETTINGS
  const dictation: DictationSettings = voice.dictation ?? DEFAULT_DICTATION_SETTINGS
  // An explicit windows flag is for tests. The live app omits it and follows this computer.
  const host = windows === undefined ? settingsCopyPlatform() : windows ? 'windows' : 'mac'
  const platform = host === 'mac' ? 'darwin' : 'win32'
  const chordKey = host === 'mac' ? 'mac' : 'win'
  const mac = host === 'mac'
  const chord = dictation.chord[chordKey]
  const holdChord = voice.holdChord[chordKey]
  const bridge = pickBridge<StateBridge<DictationStatus>>(totoMembers().dictationStatus)
  const status = useBridgeState(bridge)
  const { permissions } = usePermissions()
  const cloudOnly = isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive))
  const managed = settings.managedKeys?.includes('voiceActions') === true
  const audioDevices = useAudioDeviceCounts()
  const inputs = audioInputs ?? (audioDevices == null ? undefined : audioDevices.input)
  const micKnown = audioInputs != null || audioDevices != null
  const noMic = micKnown && inputs === 0
  const micUnknown = !micKnown
  const quiet = noMic || micUnknown
  const brokerReady = dictationBrokerConfigured(settings.brokerSpeech)
  const handy = status?.handy === true
  const outputs = audioOutputs ?? audioDevices?.output
  const noSpeaker = outputs === 0
  const testRef = useRef<HTMLTextAreaElement>(null)
  const [testing, setTesting] = useState(false)

  // `null` follows the build default (on in QA builds, off as a Preview in release builds); a boolean is a choice.
  const chosen = typeof dictation.enabled === 'boolean'
  const on = !cloudOnly && (chosen ? dictation.enabled === true : status?.enabled === true)
  const preview = !chosen && status !== null && !status.enabled && !cloudOnly
  const subDisabled = managed || !on
  const dictationOff = !on && !managed && !cloudOnly
  // A missing microphone is already the section error. The off-reason line is for a choice the person can make.
  const dictationOffReasonId = dictationOff && !quiet ? 'dictation-off-reason' : undefined
  const clash = chordsClash(chord, holdChord)
  const testBlock: DictationTestBlock = noMic
    ? 'microphone'
    : !brokerReady && !handy
      ? 'broker'
      : cloudOnly
        ? 'cloud'
        : managed && !on
          ? 'managed'
          : !on
            ? 'off'
            : null
  const testDisabled = subDisabled || noMic || (!brokerReady && !handy)
  const notice = on ? dictationShortcutNotice(status?.shortcut) : null
  const live = on ? dictationLiveLine(status?.state, status?.message) : null
  const micStatus = permissions?.microphone
  const accessibility = accessibilityCardView(permissions?.accessibility)
  const needsMic = on && (micStatus === 'denied' || micStatus === 'unknown')

  const change = (next: Partial<DictationSettings>): void =>
    void patch({ voiceActions: { ...voice, dictation: { ...dictation, ...next } } })

  const notifyRecorder = (active: boolean): void => {
    try {
      void Promise.resolve(window.toto.voiceActions.setChordRecorderActive(active)).catch(() => null)
    } catch {
      /* no bridge */
    }
  }

  // The test box is only a place for the cursor: leaving it ends the "testing" hint.
  useEffect(() => {
    if (!testing) return
    const box = testRef.current
    box?.focus()
  }, [testing])

  const controls = (
    <>
      <ToggleRow
        label={DICTATION_COPY.toggleLabel}
        desc={quiet ? undefined : handy ? DICTATION_COPY.handyDesc : DICTATION_COPY.toggleDesc}
        on={quiet ? false : on}
        onChange={(v) => void patch({ voiceActions: { ...voice, dictation: { ...dictation, enabled: v } } })}
        disabled={settings.managedKeys.includes('voiceActions') || cloudOnly || quiet}
        managedChip={managed}
      >
        {preview && !quiet && (
          <div className={`mt-1 flex flex-wrap items-center gap-2 ${HINT}`}>
            <span className={managedChipCls}>Preview</span>
            <span>{DICTATION_COPY.preview}</span>
          </div>
        )}
      </ToggleRow>
      {managed && <Notice icon={<Lock size={12} aria-hidden />}>{DICTATION_COPY.managed}</Notice>}
      {cloudOnly && <Notice icon={<Info size={12} aria-hidden />}>{DICTATION_COPY.cloudOnly}</Notice>}
      {!brokerReady && !quiet && !handy && (
        <div data-dictation-broker="missing">
          <Notice icon={<Info size={12} aria-hidden />}>{DICTATION_COPY.brokerMissing}</Notice>
        </div>
      )}
      {notice && (
        <div data-dictation-shortcut-notice={status?.shortcut}>
          <Notice icon={<AlertCircle size={12} aria-hidden />}>{notice}</Notice>
        </div>
      )}

      <div
        className={[
          'mt-1 flex flex-col border-t border-[var(--cl-border)] pt-1 pl-3 transition-opacity',
          subDisabled ? 'opacity-60' : ''
        ].join(' ')}
        data-dictation-sub-rows={subDisabled ? 'disabled' : 'enabled'}
        aria-describedby={dictationOffReasonId}
      >
        {dictationOffReasonId ? (
          <p id="dictation-off-reason" className={HINT}>
            {DICTATION_OFF_REASON}
          </p>
        ) : null}
        {quiet ? null : (
        <HoldChordRecorder
          tokens={chord}
          defaultTokens={DEFAULT_DICTATION_SETTINGS.chord[chordKey]}
          platform={platform}
          disabled={subDisabled}
          label={DICTATION_COPY.chordLabel}
          idleHint={DICTATION_COPY.chordHint}
          onCommit={(tokens) => change({ chord: { ...dictation.chord, [chordKey]: tokens } })}
          onRecordingChange={notifyRecorder}
        />
        )}
        {clash && on && <Notice icon={<AlertCircle size={12} aria-hidden />}>{DICTATION_COPY.clash}</Notice>}

        {quiet ? null : (
        <div className="flex flex-col gap-1.5 px-1 py-1">
          <label htmlFor="dictation-language" className="text-[13px] text-[color:var(--cl-foreground)]">
            {DICTATION_COPY.languageLabel}
          </label>
          <select
            id="dictation-language"
            value={dictation.language}
            disabled={subDisabled}
            onChange={(e) => change({ language: e.target.value || DICTATION_LANGUAGE_AUTO })}
            aria-describedby={
              dictationOffReasonId ? `${dictationOffReasonId} dictation-language-desc` : 'dictation-language-desc'
            }
            className={'w-full ' + ctl}
          >
            {DICTATION_LANGUAGE_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
          <span id="dictation-language-desc" className={HINT}>
            {DICTATION_COPY.languageDesc}
          </span>
        </div>
        )}

        {quiet ? null : (
          <ToggleRow
            label={DICTATION_COPY.toggleModeLabel}
            desc={DICTATION_COPY.toggleModeDesc}
            on={dictation.toggleMode === true}
            onChange={(v) => void patch({ voiceActions: { ...voice, dictation: { ...dictation, toggleMode: v } } })}
            disabled={settings.managedKeys.includes('voiceActions') || !on}
            describedBy={dictationOffReasonId}
            managedChip={managed}
          />
        )}
        {quiet ? null : (
          <ToggleRow
            label={DICTATION_COPY.keepWarmLabel}
            desc={DICTATION_COPY.keepWarmDesc}
            on={dictation.keepMicWarm === true}
            onChange={(v) => void patch({ voiceActions: { ...voice, dictation: { ...dictation, keepMicWarm: v } } })}
            disabled={settings.managedKeys.includes('voiceActions') || !on}
            describedBy={dictationOffReasonId}
            managedChip={managed}
          />
        )}
        {noSpeaker ? null : (
        <ToggleRow
          label={DICTATION_COPY.soundsLabel}
          desc={DICTATION_COPY.soundsDesc}
          on={dictation.sounds !== false}
          onChange={(v) => void patch({ voiceActions: { ...voice, dictation: { ...dictation, sounds: v } } })}
          disabled={settings.managedKeys.includes('voiceActions') || !on}
          describedBy={dictationOffReasonId}
          managedChip={managed}
        />
        )}
        <ToggleRow
          label={DICTATION_COPY.rememberLabel}
          desc={quiet ? undefined : DICTATION_COPY.rememberDesc}
          on={quiet ? false : dictation.rememberText === true}
          onChange={(v) => {
            if (quiet) return
            void patch({ voiceActions: { ...voice, dictation: { ...dictation, rememberText: v } } })
          }}
          disabled={settings.managedKeys.includes('voiceActions') || !on || quiet}
          describedBy={noMic ? undefined : dictationOffReasonId}
          managedChip={managed}
        >
          {noMic ? (
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              No microphone was found, so nothing new can be dictated.
            </p>
          ) : null}
        </ToggleRow>

        {micUnknown ? null : <MyWords disabled={false} noMic={noMic} />}
        <DictationHistory
          remember={dictation.rememberText === true}
          refreshKey={status?.state ?? ''}
          disabled={false}
          noMic={quiet}
        />

        {mac && !quiet && (
          <div className="flex flex-col gap-1.5 px-1 py-1">
            <label htmlFor="dictation-insert-mode" className="text-[13px] text-[color:var(--cl-foreground)]">
              {DICTATION_COPY.insertLabel}
            </label>
            <select
              id="dictation-insert-mode"
              value={dictation.insertMode}
              disabled={subDisabled}
              onChange={(e) => change({ insertMode: e.target.value === 'type' ? 'type' : 'auto' })}
              aria-describedby={
                dictationOffReasonId ? `${dictationOffReasonId} dictation-insert-desc` : 'dictation-insert-desc'
              }
              className={'w-full ' + ctl}
            >
              <option value="auto">{DICTATION_COPY.insertAuto}</option>
              <option value="type">{DICTATION_COPY.insertType}</option>
            </select>
            <span id="dictation-insert-desc" className={HINT}>
              {DICTATION_COPY.insertDescMac}
            </span>
          </div>
        )}

        {mac && !quiet && (
          <PasteInApps
            apps={dictation.pasteInApps ?? []}
            disabled={subDisabled}
            neverPaste={dictation.insertMode === 'type'}
            onCommit={(apps) => change({ pasteInApps: apps })}
          />
        )}

        {testBlock === 'microphone' ? null : (
        <div className="flex flex-col gap-1.5 px-1 py-1" data-dictation-test={testing ? 'active' : 'idle'}>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="dictation-test-box" className="text-[13px] text-[color:var(--cl-foreground)]">
              {DICTATION_COPY.testLabel}
            </label>
            <button
              type="button"
              disabled={testDisabled}
              aria-describedby={dictationOffReasonId}
              onClick={() => setTesting(true)}
              className="no-drag cl-focus rounded-md border border-[var(--cl-border)] px-2.5 py-1.5 text-xs font-medium text-[color:var(--cl-foreground)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {DICTATION_COPY.testButton}
            </button>
          </div>
          <textarea
            id="dictation-test-box"
            ref={testRef}
            rows={3}
            disabled={testDisabled}
            placeholder={testBlock ? DICTATION_COPY.testBlockedPlaceholder : DICTATION_COPY.testPlaceholder}
            onBlur={() => setTesting(false)}
            aria-describedby={
              dictationOffReasonId
                ? `${dictationOffReasonId} dictation-test-hint dictation-test-live`
                : 'dictation-test-hint dictation-test-live'
            }
            className={'w-full resize-none ' + ctl}
          />
          <span id="dictation-test-hint" className={HINT}>
            {dictationTestHint(chordChips(chord, platform).join(' '), testBlock)}
          </span>
          <span id="dictation-test-live" aria-live="polite" className={`min-h-[14px] ${HINT}`}>
            {live}
          </span>
        </div>
        )}
      </div>

      {on && mac && (
        <div className="cl-card mt-2 flex items-start gap-2 px-2.5 py-2" data-dictation-accessibility>
          <div className="flex-1">
            <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Accessibility</div>
            <div className={HINT}>{accessibility.text}</div>
            {!accessibility.allowed && (
              <button
                type="button"
                onClick={() => void window.toto.openPermissionHelper('accessibility').catch(() => null)}
                className="no-drag cl-focus mt-0.5 text-[11px] font-medium text-[color:var(--cl-primary)] hover:underline"
              >
                {DICTATION_COPY.accessibilityButton}
              </button>
            )}
          </div>
        </div>
      )}
      {needsMic && permissions && (
        <div className="mt-2">
          <PermissionRow
            kind="microphone"
            label="Microphone"
            status={permissions.microphone}
            windows={host === 'windows'}
            linux={host === 'linux'}
            why={DICTATION_COPY.micWhy}
          />
        </div>
      )}
    </>
  )

  // A missing microphone is an error, so that sentence stays visible. The hold-to-talk line is how-to copy, so it is not a notice.
  if (micUnknown) {
    return (
      <Section title={DICTATION_COPY.title} icon={Keyboard}>
        <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
          Checking whether a microphone is connected.
        </p>
      </Section>
    )
  }

  if (noMic) {
    return (
      <Section
        title={DICTATION_COPY.title}
        desc="No microphone was found, so dictation cannot hear you."
        notice="error"
        icon={Keyboard}
      >
        {controls}
      </Section>
    )
  }

  return (
    <Section title={DICTATION_COPY.title} desc={DICTATION_COPY.desc} icon={Keyboard}>
      {controls}
    </Section>
  )
}
