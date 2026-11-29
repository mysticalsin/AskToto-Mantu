import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { clearOnboardingResumeSetup } from '../../components/OnboardingScreenSetup'
import { confirmAction, type NavigationGuardService } from '../../lib/navigation-guard'
import { isLinux, isWindows } from '../../lib/keys'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { hideFromCaptureHint, privateViewDesc, screenAskHint, screenReaderFromAvailability } from '../../lib/ask-placeholder'
import {
  privateViewEyeNote,
  SCREEN_SHARE_HIDE_UNAVAILABLE,
  screenShareHideSupported
} from '@shared/screen-share-visibility'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { consentReminderDesc, recordingAcknowledgement, recordingConsentSectionDesc } from './consent-reminder-copy'
import { settingsTabAfterRequest } from './settings-tab-request'
import { followUpMemoryDesc, keepChatsDesc } from './follow-up-memory-copy'
import { PersonalizeModes } from './PersonalizeModes'
import { ShowOnDisplay } from './ShowOnDisplay'
import { IntelligenceTab } from './IntelligenceTab'
import { OperatorLicenseCard } from './OperatorLicenseCard'
import { SupportBundleSection } from './SupportBundleSection'
import { Shortcuts } from './Shortcuts'
import { ProfileEditor } from './ProfileEditor'
import { IdentityAccount } from './IdentityAccount'
import {
  AlignLeft,
  Camera,
  Eye,
  LogIn,
  LogOut,
  MessageSquare,
  Power,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  User,
  Wand2,
  X,
  Search
} from 'lucide-react'
import { autoHideOverlayForLayout, keepAnswersOpenDesc, keepOnTopDesc, overlayLayoutCopy, parseOverlayLayout } from '@shared/overlay-chrome'
import { overlayShowsBarRestPicker } from '@shared/overlay-orb'
import { parseOverlayPlacement } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import { overlayPlacementSettingsPatch } from '../../lib/overlay-placement-save'
import { OverlayChromePicker } from '../../components/OverlayChromePicker'
import { OverlayPlacementPicker } from '../../components/OverlayPlacementPicker'
import { OverlayOrbPicker } from '../../components/OverlayOrbPicker'
import { overlayOpacityStatus, reportingPatch } from '../../lib/report-settings-patch'
import { formatResetPhrase } from '@shared/reset-time'
import {
  type PublicSettings,
  type TestKeyResponse,
  type ProfileRecoveryResult,
  type ConversationMode
} from '@shared/ipc'
import {
  PROVIDERS,
  PROVIDER_IDS,
  requiresUserBaseUrl,
  detectProvider,
  resolveModelTier,
  applyInteractiveGuardrail,
  isDustReady,
  type ProviderId
} from '@shared/providers'
import { LANGUAGE_OPTIONS } from '@shared/lang-id'
import { MetisMark } from '../../components/MetisMark'
import { ExpandableSection, Section, TabIconContext } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { LazyTextarea } from '../../ui/LazyText'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { DustSetup } from './DustSetup'
import { PrivacyObservationSections } from './PrivacyObservationSections'
import { MeetingAudioSection } from './MeetingAudioSection'
import { SensitiveDataSection } from './SensitiveDataSection'
import { UserMemorySection } from './UserMemorySection'
import { OperatorReportingSection, OperatorSourceLine, organisationReportingDesc } from './OperatorReportingSection'
import { ReplayHint, SaveErrorLine } from './SettingsNotices'
import { CoachTab } from './CoachTab'
import { AboutTab } from './AboutTab'
import { MeetingsTab } from './MeetingsTab'
import { LOG_OUT_CONFIRMATION, REPLAY_ONBOARDING_CONFIRMATION } from './settings-confirmations'
import { PermissionsSection, screenRecordingJustGranted } from './PermissionsSection'
import { AudioTab } from './AudioTab'
import { SAVED_PANE_IDS, TABS, resolveSettingsTab, searchSettingsTabs, type TabId } from './settings-tabs'
import { AiSection, aiIsConnected, answerLanguageNote, customInstructionsNote } from './AiSection'
import { PROFILE_CREDENTIAL_STORE, isProfileUnlockError } from './credential-store'
import { pickReadyProvider } from './provider-readiness'
import { searchInput } from './settings-search'
import { haltAllOnboardingAudio, unlockOnboardingAudio } from '../../lib/onboarding-music'
import { readLastSettingsPane, writeLastSettingsPane } from '../../lib/settings-last-pane'
import { SETTINGS_SHEET_FRAME_CLASS } from '../../ui/PanelLoading'

// Kept importable from here: its focused tests and callers predate the move to features/settings.
export { pickReadyProvider, screenRecordingJustGranted, searchSettingsTabs }
export { asrImportModelDescription, detectHint, WhisperQualityRow } from './AiSection'
export {
  CoreAsrAssetsRow,
  OFFICIAL_METIS_INSTALLER_URL,
  coreAsrAssetsView,
  readCoreAsrAssetsStatus,
  retryCoreAsrAssets
} from './CoreAsrAssetsRow'
export { parseAsrCorrections, sameAsrCorrections, serializeAsrCorrections } from './AudioTab'

export { licenseErrorMessage } from './LicenseSection'
export { METIS_FEEDBACK_EMAIL } from './AboutTab'

/**
 * Settings tabpanel scroll classes. Vertical scroll only — overflow-x must stay hidden/clip.
 * overflow-y-auto alone computes overflow-x: auto (CSS overflow pairing), which is the Win
 * Settings sideways-pan bug on Audio / AI.
 */
export const SETTINGS_CONTENT_SCROLL_CLASS = 'cl-content scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden'

const OVERFLOW_X_CLIP = new Set(['overflow-x-hidden', 'overflow-x-clip'])
const OVERFLOW_X_ALLOW = new Set(['overflow-x-auto', 'overflow-x-scroll', 'overflow-x-visible'])
const OVERFLOW_Y_SCROLL = new Set(['overflow-y-auto', 'overflow-y-scroll'])

/** True when a Settings scroll-root class allows Y scroll and clips X (no sideways bar/pan). */
export function settingsScrollClipsOverflowX(className: string): boolean {
  const tokens = className.trim().split(/\s+/)
  const allowsY = tokens.some((t) => OVERFLOW_Y_SCROLL.has(t))
  const clipsX = tokens.some((t) => OVERFLOW_X_CLIP.has(t))
  const allowsX = tokens.some((t) => OVERFLOW_X_ALLOW.has(t))
  return allowsY && clipsX && !allowsX
}

export function Settings({
  settings,
  refreshSettings,
  patch,
  saveKey,
  recoverEncryptedProfile,
  clearKey,
  testKey,
  onClose,
  initialTab,
  tabRequest = 0,
  notice,
  onQuit,
  onLogout,
  listening = false,
  navigationGuard,
  onOpenIntelligence,
  onOpenHistory,
  onOpenMeeting
}: {
  settings: PublicSettings
  refreshSettings: () => Promise<void>
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  saveKey: (provider: ProviderId, k: string) => Promise<void>
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  clearKey: (provider: ProviderId) => Promise<void>
  testKey: (provider: ProviderId, k: string) => Promise<TestKeyResponse>
  onClose?: () => void
  initialTab?: TabId
  /** Bumps on every open, including a repeat of the same tab. Settings stays mounted. */
  tabRequest?: number
  // Mantu Intelligence tab navigation — routed through the parent because the dashboard (BrainView),
  // meeting History, and a past meeting's Review are top-level views, not children of Settings.
  onOpenIntelligence?: () => void
  onOpenHistory?: () => void
  onOpenMeeting?: (file: string) => void
  navigationGuard: NavigationGuardService
  // Banner under the header explaining a redirect here (for example, no provider ready).
  notice?: string
  // Quit / Log out routed through the parent so any in-flight meeting is flushed to disk first.
  // Fall back to the raw IPC if a parent doesn't supply them (keeps the component standalone).
  onQuit?: () => void
  onLogout?: () => void
  // True while Listen is live: Replay onboarding would swap the window and end the capture, so it is dimmed.
  listening?: boolean
}): JSX.Element {
  // HIG: Settings reopens on the most recently viewed pane unless a caller targets one.
  // A moved tab id (the old 'calendar') is mapped before the saved pane is validated, so it never falls back.
  const initialTarget = resolveSettingsTab(initialTab)
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  const [tab, setTab] = useState<TabId>(
    () => initialTarget ?? resolveSettingsTab(readLastSettingsPane(SAVED_PANE_IDS)) ?? 'personalize'
  )
  const seenTabRequest = useRef(tabRequest)
  // Guided search: matches the tab label plus its real card keywords (see TABS above) and opens the tab
  // as soon as exactly one matches.
  const [query, setQuery] = useState('')
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [microsoftConfigured, setMicrosoftConfigured] = useState<boolean | null>(null)
  const [signInNote, setSignInNote] = useState<string | null>(null)
  const screenReader = screenReaderFromAvailability(settings.ocrAvailable, settingsCopyPlatform())
  const reportingView = {
    signedIn,
    online: typeof navigator === 'undefined' ? null : navigator.onLine
  }
  useEffect(() => {
    const read = window.toto.authStatus
    if (typeof read !== 'function') return
    let cancelled = false
    void read()
      .then((status) => {
        if (cancelled) return
        setSignedIn(status?.signedIn === true)
        setMicrosoftConfigured(status?.configured === true)
      })
      .catch(() => {
        if (!cancelled) setSignedIn(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
  // Tabs get `reportedPatch`; fields that explain a failure themselves use the raw `patch`.
  const [saveError, setSaveError] = useState<string | null>(null)
  const reportedPatch = useMemo(() => reportingPatch(patch, setSaveError), [patch])
  const replayHintId = useId()
  const opacityStatus = overlayOpacityStatus(settings.overlayOpacity)
  const [replayState, setReplayState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const searchMatches = useMemo(() => searchSettingsTabs(query), [query])
  const jumpTo = (id: TabId): void => {
    setTab(id)
    setQuery('')
  }
  const [privacyAnchor, setPrivacyAnchor] = useState<string | null>(null)
  useEffect(() => {
    if (tab !== 'privacy' || !privacyAnchor) return
    const el = document.getElementById(privacyAnchor)
    const panel = document.getElementById('settings-panel')
    if (!el || !panel) return
    const top = el.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop
    panel.scrollTop = top
    setPrivacyAnchor(null)
  }, [tab, privacyAnchor])
  const replayOnboarding = async (): Promise<void> => {
    if (replayState.busy || listening) return
    // A deliberately chosen, reversible action: two buttons (Cancel, Replay), Replay is the default.
    const replay = await confirmAction(navigationGuard, REPLAY_ONBOARDING_CONFIRMATION)
    if (!replay) return
    setReplayState({ busy: true, error: null })
    try {
      const saved = await patch({ onboardingDone: false })
      // Auth/managed policy can return a valid snapshot while refusing this mutation. Never replace the
      // current Settings window unless the reply proves the gate is actually re-armed.
      if (saved.onboardingDone !== false) throw new Error('onboarding replay was not saved')
      haltAllOnboardingAudio()
      unlockOnboardingAudio()
      try { clearOnboardingResumeSetup(window.localStorage) } catch { /* storage unavailable */ }
      window.toto.onboardingEnter()
    } catch {
      setReplayState({ busy: false, error: "Métis couldn't start setup again. Try again." })
      return
    }
    setReplayState({ busy: false, error: null })
  }
  // Settings stays mounted, so a second open of the same tab must still win after the person
  // has moved to another tab. The request number is that second open. A local tab click does not
  // change the number, so it does not run this effect.
  useEffect(() => {
    const next = settingsTabAfterRequest({
      current: tab,
      requested: initialTarget,
      request: tabRequest,
      seen: seenTabRequest.current
    })
    seenTabRequest.current = next.seen
    if (next.tab !== tab) setTab(next.tab)
    if (next.clearSearch) setQuery('')
    // `tab` is the pane at the moment of the request. Listing it would jump back on every local click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTarget, tabRequest])
  const managed = settings.managedKeys.length > 0
  // Switching tabs must land at the top of the new tab's content — the scroll container otherwise
  // keeps whatever scroll position the previous tab was left at. useLayoutEffect (not useEffect) so this
  // runs before the browser paints the new tab, avoiding a one-frame flash at the old scroll offset.
  const contentRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
    writeLastSettingsPane(tab)
  }, [tab])

  return (
    <div className={SETTINGS_SHEET_FRAME_CLASS}>
      {/* Draggable header — sits directly under the always-visible Métis bar */}
      <header className="cl-header drag flex h-11 shrink-0 items-center gap-2 rounded-t-2xl px-3.5">
        <MetisMark size={18} />
        <span className="font-ui text-[15px] font-semibold tracking-tight">Settings</span>
        {managed && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-primary)]">
            Managed by your organization
          </span>
        )}
        <div className="relative ml-auto w-[168px]">
          <Search
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[color:var(--cl-muted-foreground)]"
          />
          <input
            value={query}
            onChange={(e) => {
              const next = searchInput(e.target.value, searchSettingsTabs(e.target.value))
              setQuery(next.query)
              if (next.tab) setTab(next.tab)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchMatches.length > 0) jumpTo(searchMatches[0].id)
              if (e.key === 'Escape') setQuery('')
            }}
            placeholder="Search settings…"
            aria-label="Search settings"
            className="no-drag cl-focus h-7 w-full rounded-full border border-[var(--cl-input)] bg-white/[0.04] pl-7 pr-2.5 text-[11px] text-[color:var(--cl-foreground)] placeholder:text-[color:var(--cl-muted-foreground)]"
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings"
          className="no-drag cl-focus flex size-7 shrink-0 items-center justify-center rounded-md text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]"
        >
          <X size={16} />
        </button>
      </header>

      {/* The redirect nudge (e.g. "Add an API key here") is targeted at a specific tab via
          openSettings(tab, notice), so only show it while the user is ON that tab — once they navigate
          away it no longer points at anything visible. Reappears if they come back to the tab. */}
      {notice && tab === (initialTarget ?? 'personalize') && (
        <div className="no-drag shrink-0 border-b border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] px-3.5 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
          {notice}
        </div>
      )}

      {/* TOP tab bar (the owner: "setting bar at the top") — horizontal, scrolls if narrow */}
      <nav
        role="tablist"
        aria-label="Settings sections"
        className="cl-tabbar no-drag scroll-thin flex shrink-0 items-center justify-between gap-0.5 overflow-x-auto border-b border-[var(--cl-border)] px-2 py-1.5"
      >
        {TABS.map((t, i) => {
          const active = t.id === tab
          const matched = query.trim() !== '' && searchMatches.some((m) => m.id === t.id)
          // Roving tabindex per the APG tabs pattern: only the active tab is Tab-reachable; arrow keys
          // move focus and activation between the rest.
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`settings-tab-${t.id}`}
              aria-selected={active}
              aria-controls="settings-panel"
              tabIndex={active ? 0 : -1}
              onClick={() => jumpTo(t.id)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                e.preventDefault()
                const dir = e.key === 'ArrowRight' ? 1 : -1
                const next = TABS[(i + dir + TABS.length) % TABS.length]
                jumpTo(next.id)
                document.getElementById(`settings-tab-${next.id}`)?.focus()
              }}
              className={[
                'cl-focus flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                active
                  ? 'bg-[var(--cl-primary)] text-white'
                  : matched
                    ? 'text-[color:var(--cl-foreground)] ring-1 ring-inset ring-[var(--cl-primary)]/60'
                    : query.trim() !== ''
                      ? 'text-[color:var(--color-ink-3)]'
                      : 'text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]'
              ].join(' ')}
            >
              <t.icon size={14} />
              {t.label}
            </button>
          )
        })}
      </nav>

      {/* Search results replace nothing: with no query the tab bar is followed directly by the panel. */}
      {query.trim() !== '' && (
        <div className="flex shrink-0 flex-col gap-0.5 border-b border-[var(--cl-border)] px-2 py-1.5">
          {searchMatches.length === 0 ? (
            <p className="m-0 px-1.5 py-1 text-[11px] text-[color:var(--cl-muted-foreground)]">No matching settings.</p>
          ) : (
            searchMatches.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => jumpTo(m.id)}
                className="no-drag cl-focus flex items-center gap-2 rounded-[8px] px-1.5 py-1 text-left text-[11px] text-[color:var(--cl-foreground)] hover:bg-white/[0.06]"
              >
                <m.icon size={12} className="shrink-0 text-[color:var(--cl-primary)]" />
                <span className="font-medium">{m.label}</span>
                {m.matchedKeyword && (
                  <span className="truncate text-[color:var(--cl-muted-foreground)]">· {m.matchedKeyword}</span>
                )}
              </button>
            ))
          )}
        </div>
      )}

      {saveError ? <SaveErrorLine message={saveError} /> : null}

      <main
        ref={contentRef}
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${tab}`}
        className={SETTINGS_CONTENT_SCROLL_CLASS}
      >
        <TabIconContext.Provider value={TABS.find((t) => t.id === tab)?.icon}>
          <div className="flex min-w-0 max-w-full flex-col gap-6 px-5 pt-5 pb-16">
            {tab === 'ai' && (
              <AiSection
                settings={settings}
                patch={reportedPatch}
                saveKey={saveKey}
                recoverEncryptedProfile={recoverEncryptedProfile}
                clearKey={clearKey}
                testKey={testKey}
              />
            )}

            {tab === 'personalize' && (
              <div className="flex flex-col gap-6">
                <Section title="Modes" icon={Wand2}>
                  <PersonalizeModes settings={settings} patch={reportedPatch} />
                </Section>
                <Section title="Appearance" icon={Sparkles}>
                  <label className="flex items-center justify-between gap-3 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
                    <span className="flex items-center gap-2">
                      Transparency · {opacityStatus}
                      <ManagedChip keys={settings.managedKeys} k="overlayOpacity" />
                    </span>
                    <input
                      type="range"
                      aria-label="Overlay transparency"
                      aria-valuetext={opacityStatus}
                      min={0.3}
                      max={1.5}
                      step={0.05}
                      value={settings.overlayOpacity}
                      disabled={settings.managedKeys.includes('overlayOpacity')}
                      onChange={(e) => reportedPatch({ overlayOpacity: Number(e.target.value) })}
                      className={[
                        'no-drag accent-[var(--cl-primary)]',
                        settings.managedKeys.includes('overlayOpacity') ? 'opacity-60' : ''
                      ].join(' ')}
                    />
                  </label>
                  <div className="glass-strong mt-1 flex items-center gap-2 rounded-[12px] px-3 py-2.5">
                    <MetisMark size={16} />
                    <span className="text-[12px] text-[color:var(--color-ink)]">
                      This is how the bar looks when it is open.
                    </span>
                  </div>
                  <div className="mt-3 px-1">
                    <p className="mt-3 mb-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">
                      Where Métis sits
                    </p>
                    <OverlayPlacementPicker
                      value={settings.overlayPlacement}
                      locked={settings.managedKeys.includes('overlayPlacement')}
                      onChange={(id) =>
                        reportedPatch(
                          overlayPlacementSettingsPatch(id, parseOverlayLayout(settings.overlayLayout))
                        )
                      }
                    />
                    <p className="mt-3 mb-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">
                      How Métis rests
                    </p>
                    <OverlayChromePicker
                      value={settings.overlayLayout}
                      placement={parseOverlayPlacement(settings.overlayPlacement)}
                      copy={overlayLayoutCopy(parseOverlayPlacement(settings.overlayPlacement))}
                      locked={settings.managedKeys.includes('overlayLayout')}
                      onChange={(id) =>
                        reportedPatch({
                          overlayLayout: id,
                          autoHideOverlay: autoHideOverlayForLayout(id)
                        })
                      }
                    />
                    <ShowOnDisplay
                      value={settings.showOnDisplay}
                      locked={settings.managedKeys.includes('showOnDisplay')}
                      onChange={(next) => reportedPatch({ showOnDisplay: next })}
                    />
                    <ToggleRow
                      label="Always keep answers open"
                      desc={keepAnswersOpenDesc(settings.keepAnswersOpen)}
                      disabled={settings.managedKeys.includes('keepAnswersOpen')}
                      on={settings.keepAnswersOpen}
                      onChange={(v) => reportedPatch({ keepAnswersOpen: v })}
                    />
                    {overlayShowsBarRestPicker(
                      resolveOverlayPresentation({
                        layout: settings.overlayLayout,
                        placement: settings.overlayPlacement
                      }).layout
                    ) ? (
                      <>
                        <p className="mt-3 mb-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">
                          Minimized bar look
                        </p>
                        <OverlayOrbPicker
                          value={settings.overlayOrbStyle}
                          locked={settings.managedKeys.includes('overlayOrbStyle')}
                          onChange={(id) => reportedPatch({ overlayOrbStyle: id })}
                        />
                      </>
                    ) : null}
                    {isWindows || isLinux ? (
                      <ToggleRow
                        label="Keep Métis above other windows"
                        desc={keepOnTopDesc(noAudio)}
                        on={settings.keepOnTop === true}
                        onChange={(v) => reportedPatch({ keepOnTop: v })}
                        disabled={settings.managedKeys.includes('keepOnTop')}
                        icon={Sparkles}
                      />
                    ) : null}
                  </div>
                </Section>
                <Section title="Language" icon={MessageSquare}>
                  {answerLanguageNote(aiIsConnected(settings)) ? (
                    <p className="m-0 mb-2 px-1 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
                      {answerLanguageNote(aiIsConnected(settings))}
                    </p>
                  ) : null}
                  <label className="mb-1 block text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                    Live answers
                  </label>
                  <select
                    value={settings.outputLanguage}
                    onChange={(e) => reportedPatch({ outputLanguage: e.target.value })}
                    disabled={settings.managedKeys.includes('outputLanguage')}
                    aria-label="Answers and live assist language"
                    className={'w-full ' + ctl}
                  >
                    <option value="auto">
                      {aiIsConnected(settings) ? 'Auto · match the conversation' : 'Auto'}
                    </option>
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <label className="mb-1 mt-3 block text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                    Saved summary
                  </label>
                  <select
                    value={settings.summaryLanguage}
                    onChange={(e) => reportedPatch({ summaryLanguage: e.target.value })}
                    disabled={settings.managedKeys.includes('summaryLanguage')}
                    aria-label="Summary and recap language"
                    className={'w-full ' + ctl}
                  >
                    <option value="auto">Same as answers</option>
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                </Section>
                <Section title="Custom instructions" icon={AlignLeft}>
                  <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                    {customInstructionsNote(aiIsConnected(settings))}
                  </p>
                  {aiIsConnected(settings) || settings.managedKeys.includes('systemPrompt') ? (
                    <LazyTextarea
                      value={settings.systemPrompt}
                      onCommit={(v) => reportedPatch({ systemPrompt: v })}
                      disabled={settings.managedKeys.includes('systemPrompt')}
                      rows={3}
                      spellCheck={false}
                      aria-label="Custom instructions"
                      placeholder="Nothing extra is added"
                      className={'mt-1.5 w-full resize-y ' + ctl}
                    />
                  ) : (
                    <details className="mode-instructions mt-1.5">
                      <summary className="cursor-pointer text-[12px] text-[color:var(--cl-muted-foreground)]">
                        Edit the instructions
                      </summary>
                      <LazyTextarea
                        value={settings.systemPrompt}
                        onCommit={(v) => reportedPatch({ systemPrompt: v })}
                        rows={3}
                        spellCheck={false}
                        aria-label="Custom instructions"
                        placeholder="Nothing extra is added"
                        className={'mt-1.5 w-full resize-y ' + ctl}
                      />
                    </details>
                  )}
                </Section>
                {/* ProfileEditor moved to the Profile tab */}
              </div>
            )}

            {tab === 'audio' && (
              <AudioTab settings={settings} patch={reportedPatch} refreshSettings={refreshSettings} />
            )}

            {tab === 'privacy' && (
              <div className="flex flex-col gap-6">
                <Section title="Screen capture" icon={Camera}>
                  {screenShareHideSupported(settingsCopyPlatform()) ? (
                    <ToggleRow
                      label="Hide from screen capture"
                      desc={hideFromCaptureHint(screenReader)}
                      on={settings.contentProtection}
                      onChange={(v) => reportedPatch({ contentProtection: v })}
                      disabled={settings.managedKeys.includes('contentProtection')}
                      icon={Camera}
                    />
                  ) : (
                    <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
                      Hide from screen capture. {SCREEN_SHARE_HIDE_UNAVAILABLE}
                    </p>
                  )}
                  <ToggleRow
                    label="Private View"
                    // MQA-036: the bar's eye button toggles contentProtection (whether OTHERS can see the
                    // overlay), not this setting (whether MÉTIS can see your screen). Claiming they are
                    // the same switch is what made the eye button read as a privacy control.
                    desc={privateViewDesc(screenReader)}
                    on={settings.privateView}
                    onChange={(v) => reportedPatch({ privateView: v })}
                    disabled={settings.managedKeys.includes('privateView')}
                  >
                    <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {privateViewEyeNote(settingsCopyPlatform())}
                    </div>
                  </ToggleRow>
                </Section>
                <Section title="Screen access" icon={Eye}>
                  {screenReader === 'off' ? (
                    <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
                      Let Métis see your screen on request. {screenAskHint('off')}
                    </p>
                  ) : (
                  <ToggleRow
                    label="Let Métis see your screen on request"
                    desc={screenAskHint(screenReader)}
                    on={settings.screenAsk}
                    onChange={(v) => reportedPatch({ screenAsk: v })}
                    disabled={settings.managedKeys.includes('screenAsk')}
                    managedChip={settings.managedKeys.includes('screenAsk')}
                    icon={Eye}
                  />
                  )}
                </Section>
                <PrivacyObservationSections />
                <MeetingAudioSection settings={settings} patch={reportedPatch} />
                <Section title="Conversation memory" icon={MessageSquare}>
                  <ToggleRow
                    label="Carry context into follow-up questions"
                    on={settings.askFollowUpMemory}
                    onChange={(v) => reportedPatch({ askFollowUpMemory: v })}
                    disabled={settings.managedKeys.includes('askFollowUpMemory')}
                  >
                    <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {followUpMemoryDesc(noAudio)}
                    </div>
                  </ToggleRow>
                  <ToggleRow
                    label="Keep my chats on this computer"
                    on={settings.askSaveConversations}
                    onChange={(v) => reportedPatch({ askSaveConversations: v })}
                    disabled={settings.managedKeys.includes('askSaveConversations')}
                  >
                    <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {keepChatsDesc(settings.askSaveConversations)}
                    </div>
                  </ToggleRow>
                  <UserMemorySection
                    canAsk={
                      settings.providerReady || settings.localSuggestReady || settings.localFallbackReady
                    }
                  />
                </Section>
                <Section
                  title="Recording consent"
                  desc={recordingConsentSectionDesc(noAudio)}
                  notice="consent"
                  icon={ShieldCheck}
                >
                  <ToggleRow
                    label="I will inform participants before recording"
                    on={settings.recordingConsent}
                    onChange={(v) => reportedPatch({ recordingConsent: v })}
                    disabled={settings.managedKeys.includes('recordingConsent')}
                    managedChip={settings.managedKeys.includes('recordingConsent')}
                  >
                    <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {recordingAcknowledgement(noAudio)}
                    </p>
                  </ToggleRow>
                  <ToggleRow
                    label="Require consent reminder"
                    on={settings.requireConsentIndicator}
                    onChange={(v) => reportedPatch({ requireConsentIndicator: v })}
                    disabled={settings.managedKeys.includes('requireConsentIndicator')}
                    managedChip={settings.managedKeys.includes('requireConsentIndicator')}
                  >
                    <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {consentReminderDesc(noAudio)}
                    </p>
                  </ToggleRow>
                </Section>
                <div id="settings-data-handling">
                  <SensitiveDataSection
                    settings={settings}
                    patch={reportedPatch}
                    readerOff={screenReader === 'off'}
                  />
                </div>
                <Section title="Permissions" icon={ShieldCheck}>
                  <PermissionsSection />
                </Section>
                <SupportBundleSection />
                <Section
                  title="Organisation reporting"
                  desc={organisationReportingDesc(settings.operatorReporting, reportingView)}
                  notice="privacy"
                  icon={Settings2}
                >
                  <OperatorReportingSection
                    settings={settings}
                    patch={patch}
                    reportedPatch={reportedPatch}
                    refreshSettings={refreshSettings}
                    reportingView={reportingView}
                  />
                </Section>
              </div>
            )}

            {tab === 'meetings' && <MeetingsTab settings={settings} patch={reportedPatch} onSignOut={onLogout} />}

            {tab === 'intelligence' && (
              <IntelligenceTab
                settings={settings}
                patch={reportedPatch}
                clearKey={clearKey}
                refreshSettings={refreshSettings}
                onOpenIntelligence={onOpenIntelligence}
                onOpenHistory={onOpenHistory}
                onOpenMeeting={onOpenMeeting}
              />
            )}

            {tab === 'coach' && <CoachTab settings={settings} patch={reportedPatch} />}

            {tab === 'profile' && (
              <div className="flex flex-col gap-6">
                <OperatorLicenseCard refreshSettings={refreshSettings} showIdentity />
                <OperatorSourceLine />
                <IdentityAccount
                  settings={settings}
                  patch={reportedPatch}
                  clearKey={clearKey}
                  refresh={refreshSettings}
                  onSignOut={onLogout}
                />
                <Section title="About you" icon={User}>
                  <ProfileEditor
                    profile={settings.profile}
                    onChange={(p) => reportedPatch({ profile: p })}
                    disabled={settings.managedKeys.includes('profile')}
                    answersReady={aiIsConnected(settings)}
                  />
                </Section>
                {/* Keybinds live with Profile: both are "how Métis is set up for you". */}
                <ExpandableSection title="Keyboard shortcuts">
                  <Shortcuts settings={settings} patch={reportedPatch} />
                </ExpandableSection>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (signedIn === false && microsoftConfigured === false) {
                        jumpTo('meetings')
                        return
                      }
                      if (signedIn === false) {
                        void (async () => {
                          const result = await window.toto.signIn()
                          if (result?.ok === true && result.configured !== false) {
                            setSignedIn(true)
                            setMicrosoftConfigured(true)
                            setSignInNote(null)
                            return
                          }
                          setSignInNote(result?.error || 'Add your organization’s IDs in Settings → Meetings first.')
                        })()
                        return
                      }
                      void (async () => {
                        const logOut = await confirmAction(navigationGuard, LOG_OUT_CONFIRMATION)
                        if (logOut) onLogout ? onLogout() : void window.toto.signOut()
                      })()
                    }}
                    className={[
                      'no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-border)]',
                      'bg-white/[0.03] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)]',
                      'transition-colors hover:border-[var(--cl-input)] hover:bg-white/[0.08]'
                    ].join(' ')}
                  >
                    {signedIn === false ? (
                      <LogIn size={13} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                    ) : (
                      <LogOut size={13} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                    )}
                    {signedIn === false
                      ? microsoftConfigured === false
                        ? 'Open Meetings'
                        : 'Sign in with Microsoft'
                      : 'Sign out of Métis'}
                  </button>
                  {signedIn === false && microsoftConfigured === false ? (
                    <p className="w-full text-[11px] text-[color:var(--cl-muted-foreground)]">
                      Add your organization’s IDs in Settings → Meetings first.
                    </p>
                  ) : null}
                  {signInNote && (
                    <p className="w-full text-[11px] text-[color:var(--cl-muted-foreground)]">{signInNote}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => (onQuit ? onQuit() : void window.toto.quit())}
                    className={[
                      'no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border',
                      'border-[var(--cl-destructive)]/30 bg-[var(--cl-destructive)]/5 px-3 py-2 text-[12px]',
                      'text-[color:var(--cl-destructive)] transition-colors hover:bg-[var(--cl-destructive)]/15'
                    ].join(' ')}
                  >
                    <Power size={13} className="shrink-0" />
                    Quit
                  </button>
                </div>
              </div>
            )}

            {tab === 'about' && (
              <AboutTab
                onOpenPrivacy={() => jumpTo('privacy')}
                onOpenDataHandling={() => {
                  setPrivacyAnchor('settings-data-handling')
                  jumpTo('privacy')
                }}
              />
            )}
          </div>
        </TabIconContext.Provider>
      </main>

      {/* Footer — secondary actions left, Done right */}
      <footer className="cl-footer flex h-14 shrink-0 items-center gap-2 rounded-b-2xl px-4">
        {listening ? <ReplayHint id={replayHintId} /> : null}
        {replayState.error ? (
          <p
            role="alert"
            className="m-0 mr-1 max-w-[250px] text-[11px] leading-snug text-[color:var(--cl-destructive)]"
          >
            {replayState.error}
          </p>
        ) : null}
        <button
          type="button"
          // Act 6 (Ready, MQA-283): "Replay onboarding" — re-arms the SAME gate App.tsx checks
          // (`!settings.onboardingDone`), so the very next render remounts the six-act experience fresh
          // from hero, exactly like a first run. Nothing else is touched: no other setting is cleared.
          // The invoke must settle before main replaces this transparent BrowserWindow with the opaque
          // onboarding stage. `onboardingEnter` is deliberately a one-way IPC after that durable write.
          onClick={() => void replayOnboarding()}
          disabled={replayState.busy || listening}
          aria-describedby={listening ? replayHintId : undefined}
          className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.03] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] transition-colors hover:border-[var(--cl-input)] hover:bg-white/[0.08] disabled:opacity-60"
        >
          <RotateCcw size={13} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
          {replayState.busy ? 'Starting setup…' : 'Replay onboarding'}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="no-drag cl-focus ml-auto rounded-[10px] bg-[var(--cl-primary)] px-5 py-2 text-[13px] font-semibold text-white hover:opacity-90"
        >
          Done
        </button>
      </footer>
    </div>
  )
}
