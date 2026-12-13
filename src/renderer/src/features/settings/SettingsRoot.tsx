import { Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clearOnboardingResumeSetup } from '../../components/OnboardingScreenSetup'
import { confirmAction, type NavigationGuardService } from '../../lib/navigation-guard'
import { isWindows } from '../../lib/keys'
import { ShowOnDisplay } from './ShowOnDisplay'
import {
  AlignLeft,
  Camera,
  Eye,
  FileSearch,
  LogOut,
  MessageSquare,
  Power,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  User,
  Wand2,
  X
} from 'lucide-react'
import { autoHideOverlayForLayout, overlayLayoutCopy } from '@shared/overlay-chrome'
import { overlayShowsBarRestPicker } from '@shared/overlay-orb'
import { CHAT_PLACEMENT } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import { OverlayChromePicker } from '../../components/OverlayChromePicker'
import { OverlayOrbPicker } from '../../components/OverlayOrbPicker'
import { overlayOpacityStatus, reportingPatch } from '../../lib/report-settings-patch'
import type { PublicSettings, TestKeyResponse, ProfileRecoveryResult } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { QuickKind } from '../../components/QuickActions'
import { LANGUAGE_OPTIONS } from '@shared/lang-id'
import { MetisMark } from '../../components/MetisMark'
import { Section, TabIconContext } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { LazyTextarea } from '../../ui/LazyText'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { ReplayHint, SaveErrorLine } from './SettingsNotices'
import { SettingsReportHeaderButton, SettingsReportSidebarFooter } from './SettingsReportModal'
import { useReporterOpen } from '../feedback/ReporterForm'
import { LOG_OUT_CONFIRMATION, REPLAY_ONBOARDING_CONFIRMATION } from './settings-confirmations'
import { SAVED_PANE_IDS, TABS, resolveSettingsTab, searchSettingsTabs, type TabId } from './settings-tabs'
import { pickReadyProvider } from './provider-readiness'
import { searchInput } from './settings-search'
import { haltAllOnboardingAudio, unlockOnboardingAudio } from '../../lib/onboarding-music'
import { readLastSettingsPane, writeLastSettingsPane } from '../../lib/settings-last-pane'
import { SETTINGS_SHEET_FRAME_CLASS } from '../../ui/PanelLoading'
import {
  AboutTab,
  AiSection,
  AudioTab,
  CoachTab,
  CommandsSection,
  IntelligenceTab,
  MeetingAudioSection,
  MeetingsTab,
  MicrosoftAccountSection,
  OperatorLicenseCard,
  OperatorReportingSection,
  OperatorSourceLine,
  PermissionsSection,
  PersonalizeModes,
  PrivacyObservationSections,
  ProfileEditor,
  SensitiveDataSection,
  SettingsReportModal,
  Shortcuts,
  SupportBundleSection,
  UserMemorySection,
  preloadSettingsReportModal,
  preloadSettingsTab
} from '@settings-tabs'

// Kept importable from here via tiny leaf modules so heavy tab bundles stay code-split.
export { pickReadyProvider, searchSettingsTabs }
export { screenRecordingJustGranted } from './screen-recording-just-granted'
export { asrImportModelDescription, WhisperQualityRow } from './WhisperQualityRow'
export { detectHint } from './detect-hint'
export {
  CoreAsrAssetsRow,
  OFFICIAL_METIS_INSTALLER_URL,
  coreAsrAssetsView,
  readCoreAsrAssetsStatus,
  retryCoreAsrAssets
} from './CoreAsrAssetsRow'
export { parseAsrCorrections, sameAsrCorrections, serializeAsrCorrections } from '../../lib/asr-corrections'
export { METIS_FEEDBACK_EMAIL } from './feedback-email'

/** Settings tabpanel scroll classes. Vertical scroll only; overflow-x must stay hidden/clip. */
export const SETTINGS_CONTENT_SCROLL_CLASS = 'cl-content scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden'

const OVERFLOW_X_CLIP = new Set(['overflow-x-hidden', 'overflow-x-clip'])
const OVERFLOW_X_ALLOW = new Set(['overflow-x-auto', 'overflow-x-scroll', 'overflow-x-visible'])
const OVERFLOW_Y_SCROLL = new Set(['overflow-y-auto', 'overflow-y-scroll'])

/** True when a Settings scroll-root class allows Y scroll and clips X (no sideways bar/pan). */
export function settingsScrollClipsOverflowX(className: string): boolean {
  const tokens = className.trim().split(/\s+/)
  return (
    tokens.some((t) => OVERFLOW_Y_SCROLL.has(t)) &&
    tokens.some((t) => OVERFLOW_X_CLIP.has(t)) &&
    !tokens.some((t) => OVERFLOW_X_ALLOW.has(t))
  )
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
  initialTabSeq,
  notice,
  onQuit,
  onLogout,
  listening = false,
  navigationGuard,
  onOpenIntelligence,
  onOpenHistory,
  onOpenMeeting,
  onToggleListen,
  onCapture,
  onQuickAction,
  onToggleStealth,
  onOpenCoachTool,
  onReset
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
  initialTabSeq?: number
  onOpenIntelligence?: () => void
  onOpenHistory?: () => void
  onOpenMeeting?: (file: string) => void
  onToggleListen?: () => void
  onCapture?: () => void
  onQuickAction?: (kind: QuickKind) => void
  onToggleStealth?: () => void
  onOpenCoachTool?: (tool: 'prep' | 'demo', company?: string) => void
  onReset?: () => void
  navigationGuard: NavigationGuardService
  notice?: string
  onQuit?: () => void
  onLogout?: () => void
  listening?: boolean
}): JSX.Element {
  // HIG: Settings reopens on the most recently viewed pane unless a caller targets one.
  // A moved tab id (the old 'calendar') is mapped before the saved pane is validated, so it never falls back.
  const initialTarget = resolveSettingsTab(initialTab)
  const [tab, setTab] = useState<TabId>(
    () => initialTarget ?? resolveSettingsTab(readLastSettingsPane(SAVED_PANE_IDS)) ?? 'personalize'
  )
  // Guided search: matches the tab label plus its real card keywords (see TABS above) and opens the tab
  // as soon as exactly one matches.
  const [query, setQuery] = useState('')
  // Tabs get `reportedPatch`; fields that explain a failure themselves use the raw `patch`.
  const [saveError, setSaveError] = useState<string | null>(null)
  const reportedPatch = useMemo(() => reportingPatch(patch, setSaveError), [patch])
  const replayHintId = useId()
  const opacityStatus = overlayOpacityStatus(settings.overlayOpacity)
  const [replayState, setReplayState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const [quickReportKind, setQuickReportKind] = useReporterOpen()
  const [localNotice, setLocalNotice] = useState<{ tab: TabId; text: string } | null>(null)
  const mountedRef = useRef(true)
  const listeningRef = useRef(listening)
  listeningRef.current = listening
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const searchMatches = useMemo(() => searchSettingsTabs(query), [query])
  const jumpTo = (id: TabId, nextNotice?: string): void => {
    setTab(id)
    setQuery('')
    setLocalNotice(nextNotice ? { tab: id, text: nextNotice } : null)
  }
  const openQuickReporter = (): void => {
    // Always open the inline SettingsReportModal overlay from every tab (including About) so the
    // user stays in place instead of jumping/scrolling to an embedded form in the main About flow.
    preloadSettingsReportModal()
    setQuickReportKind('bug')
  }
  const replayOnboarding = async (): Promise<void> => {
    if (replayState.busy || listeningRef.current) return
    // A deliberately chosen, reversible action: two buttons (Cancel, Replay), Replay is the default.
    const replay = await confirmAction(navigationGuard, REPLAY_ONBOARDING_CONFIRMATION)
    if (!replay || !mountedRef.current || listeningRef.current) return
    setReplayState({ busy: true, error: null })
    try {
      const saved = await patch({ onboardingDone: false })
      if (!mountedRef.current) return
      // Auth/managed policy can return a valid snapshot while refusing this mutation. Never replace the
      // current Settings window unless the reply proves the gate is actually re-armed.
      if (saved.onboardingDone !== false) throw new Error('onboarding replay was not saved')
      haltAllOnboardingAudio()
      unlockOnboardingAudio()
      try {
        clearOnboardingResumeSetup(window.localStorage)
      } catch {
        /* storage unavailable */
      }
      window.toto.onboardingEnter()
    } catch {
      if (mountedRef.current) {
        setReplayState({ busy: false, error: "Métis couldn't start setup again. Try again." })
      }
      return
    }
    if (mountedRef.current) setReplayState({ busy: false, error: null })
  }
  // Re-sync whenever the caller deep-links to a tab (including repeated jumps to the same tab via initialTabSeq).
  useEffect(() => {
    if (initialTarget) {
      setTab(initialTarget)
      setLocalNotice(null)
    }
  }, [initialTarget, initialTabSeq])
  const activeNotice =
    localNotice && localNotice.tab === tab
      ? localNotice.text
      : notice && tab === (initialTarget ?? 'personalize')
        ? notice
        : null
  const managed = settings.managedKeys.length > 0
  // Switching tabs must land at the top of the new tab's content — the scroll container otherwise
  // keeps whatever scroll position the previous tab was left at. useLayoutEffect (not useEffect) so this
  // runs before the browser paints the new tab, avoiding a one-frame flash at the old scroll offset.
  const contentRef = useRef<HTMLElement>(null)
  const prevTabIdxRef = useRef(TABS.findIndex((t) => t.id === tab))
  const curTabIdx = TABS.findIndex((t) => t.id === tab)
  const navDir =
    curTabIdx === prevTabIdxRef.current ? undefined : curTabIdx > prevTabIdxRef.current ? 'forward' : 'backward'
  useLayoutEffect(() => {
    prevTabIdxRef.current = curTabIdx
    if (contentRef.current) contentRef.current.scrollTop = 0
    writeLastSettingsPane(tab)
  }, [tab, curTabIdx])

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
        <SettingsReportHeaderButton onClick={openQuickReporter} />
        <div className="relative w-[168px]">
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
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                e.stopPropagation()
                setQuery('')
                e.currentTarget.blur()
              }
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
      {activeNotice && (
        <div className="no-drag shrink-0 border-b border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] px-3.5 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
          {activeNotice}
        </div>
      )}

      {/* Left sidebar rail beside the scrollable right content pane: all 11 focused sections visible at once. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="cl-sidebar no-drag flex w-[188px] shrink-0 flex-col border-r border-[var(--cl-border)]">
          <nav
            role="tablist"
            aria-label="Settings sections"
            aria-orientation="vertical"
            className="scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2.5"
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
                  onPointerEnter={() => preloadSettingsTab(t.id)}
                  onFocus={() => preloadSettingsTab(t.id)}
                  onClick={() => jumpTo(t.id)}
                  onKeyDown={(e) => {
                    const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight'
                    const backward = e.key === 'ArrowUp' || e.key === 'ArrowLeft'
                    if (!forward && !backward && e.key !== 'Home' && e.key !== 'End') return
                    e.preventDefault()
                    const nextIndex =
                      e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? TABS.length - 1
                          : (i + (forward ? 1 : -1) + TABS.length) % TABS.length
                    const next = TABS[nextIndex]
                    setTab(next.id)
                    document.getElementById(`settings-tab-${next.id}`)?.focus()
                  }}
                  className={[
                    'cl-focus flex w-full shrink-0 items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors',
                    active
                      ? 'bg-[var(--cl-primary)] text-white'
                      : matched
                        ? 'text-[color:var(--cl-foreground)] ring-1 ring-inset ring-[var(--cl-primary)]/60'
                        : query.trim() !== ''
                          ? 'text-[color:var(--color-ink-3)]'
                          : 'text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]'
                  ].join(' ')}
                >
                  <t.icon size={14} className="shrink-0" />
                  <span className="truncate">{t.label}</span>
                </button>
              )
            })}
          </nav>
          <SettingsReportSidebarFooter onClick={openQuickReporter} />
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Search results replace nothing: with no query the panel starts immediately at the top. */}
          {query.trim() !== '' && (
            <div className="flex shrink-0 flex-col gap-0.5 border-b border-[var(--cl-border)] px-3 py-1.5">
              {searchMatches.length === 0 ? (
                <p className="m-0 px-1.5 py-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
                  No matching settings.
                </p>
              ) : (
                searchMatches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onPointerEnter={() => preloadSettingsTab(m.id)}
                    onFocus={() => preloadSettingsTab(m.id)}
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
              <div key={tab} data-nav-dir={navDir} className="flex min-w-0 max-w-full flex-col gap-4 px-5 pt-4 pb-6">
                {tab === 'personalize' && (
                  <div className="flex flex-col gap-4">
                    <Section title="Appearance" icon={Sparkles}>
                      <label className="flex items-center justify-between gap-3 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
                        <span className="flex items-center gap-2">
                          {opacityStatus}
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
                      <div className="mt-1 flex items-center gap-2 rounded-[12px] border border-[var(--color-hair)] bg-[var(--color-chip-wash-quiet)] px-3 py-2.5">
                        <MetisMark size={16} />
                        <span className="text-[12px] text-[color:var(--color-ink)]">
                          This is how the overlay bar will look.
                        </span>
                      </div>
                      <div className="settings-appearance-body mt-3 px-1">
                        <p className="mt-3 mb-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">
                          How Métis rests
                        </p>
                        <OverlayChromePicker
                          value={settings.overlayLayout}
                          placement={CHAT_PLACEMENT}
                          copy={overlayLayoutCopy(CHAT_PLACEMENT)}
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
                          desc="An answer stays on screen when the pointer moves away, instead of resting. Esc or Close still closes it."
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
                        {isWindows ? (
                          <ToggleRow
                            label="Keep Métis above other windows"
                            desc="On: Métis floats over every app, like a copilot during calls. Off: an ordinary window you can minimize from the taskbar."
                            on={settings.keepOnTop === true}
                            onChange={(v) => reportedPatch({ keepOnTop: v })}
                            disabled={settings.managedKeys.includes('keepOnTop')}
                            icon={Sparkles}
                          />
                        ) : null}
                      </div>
                    </Section>
                    <Section title="Language" icon={MessageSquare}>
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
                        <option value="auto">Auto · match the conversation</option>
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
                      <LazyTextarea
                        value={settings.systemPrompt}
                        onCommit={(v) => reportedPatch({ systemPrompt: v })}
                        disabled={settings.managedKeys.includes('systemPrompt')}
                        rows={3}
                        spellCheck={false}
                        placeholder="Blank uses the defaults"
                        className={'w-full resize-y ' + ctl}
                      />
                    </Section>
                  </div>
                )}

                <Suspense fallback={null}>
                  {tab === 'profile' && (
                    <div className="flex flex-col gap-4">
                      <OperatorLicenseCard refreshSettings={refreshSettings} showIdentity />
                      <OperatorSourceLine />
                      <MicrosoftAccountSection onSignOut={onLogout} />
                      <Section title="About you" icon={User}>
                        <ProfileEditor
                          profile={settings.profile}
                          onChange={(p) => reportedPatch({ profile: p })}
                          disabled={settings.managedKeys.includes('profile')}
                        />
                      </Section>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            void confirmAction(navigationGuard, LOG_OUT_CONFIRMATION).then((logOut) => {
                              if (!logOut) return
                              if (onLogout) onLogout()
                              else void Promise.resolve(window.toto.signOut()).catch(() => undefined)
                            })
                          }}
                          className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.03] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] transition-colors hover:border-[var(--cl-input)] hover:bg-white/[0.08]"
                        >
                          <LogOut size={13} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                          Sign out of Métis
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onQuit ? onQuit() : void Promise.resolve(window.toto.quit()).catch(() => undefined)
                          }
                          className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-destructive)]/30 bg-[var(--cl-destructive)]/5 px-3 py-2 text-[12px] text-[color:var(--cl-destructive)] transition-colors hover:bg-[var(--cl-destructive)]/15"
                        >
                          <Power size={13} className="shrink-0" />
                          Quit
                        </button>
                      </div>
                    </div>
                  )}

                  {tab === 'modes' && (
                    <div className="flex flex-col gap-4">
                      <Section title="Modes" icon={Wand2}>
                        <PersonalizeModes settings={settings} patch={reportedPatch} />
                      </Section>
                      <CoachTab settings={settings} patch={reportedPatch} />
                    </div>
                  )}

                  {tab === 'ai' && (
                    <div className="flex flex-col gap-4">
                      <AiSection
                        settings={settings}
                        patch={reportedPatch}
                        saveKey={saveKey}
                        recoverEncryptedProfile={recoverEncryptedProfile}
                        clearKey={clearKey}
                        testKey={testKey}
                        refresh={refreshSettings}
                        onSignOut={onLogout}
                      />
                    </div>
                  )}

                  {tab === 'connections' && (
                    <div className="flex flex-col gap-4">
                      <IntelligenceTab
                        section="connections"
                        settings={settings}
                        patch={reportedPatch}
                        clearKey={clearKey}
                        refreshSettings={refreshSettings}
                        onOpenIntelligence={onOpenIntelligence}
                        onOpenHistory={onOpenHistory}
                        onOpenMeeting={onOpenMeeting}
                      />
                    </div>
                  )}

                  {tab === 'intelligence' && (
                    <div className="flex flex-col gap-4">
                      <IntelligenceTab
                        section="intelligence"
                        settings={settings}
                        patch={reportedPatch}
                        clearKey={clearKey}
                        refreshSettings={refreshSettings}
                        onOpenIntelligence={onOpenIntelligence}
                        onOpenHistory={onOpenHistory}
                        onOpenMeeting={onOpenMeeting}
                      />
                    </div>
                  )}

                  {tab === 'audio' && (
                    <div className="flex flex-col gap-4">
                      <AudioTab settings={settings} patch={reportedPatch} refreshSettings={refreshSettings} />
                    </div>
                  )}

                  {tab === 'meetings' && (
                    <div className="flex flex-col gap-4">
                      <MeetingsTab settings={settings} patch={reportedPatch} onSignOut={onLogout} />
                    </div>
                  )}

                  {tab === 'shortcuts' && (
                    <div className="flex flex-col gap-4">
                      <CommandsSection
                        settings={settings}
                        patch={reportedPatch}
                        listening={listening}
                        onClose={onClose}
                        onJumpTab={(target, jumpNotice) => jumpTo(target, jumpNotice)}
                        onToggleListen={onToggleListen}
                        onCapture={onCapture}
                        onQuickAction={onQuickAction}
                        onOpenIntelligence={onOpenIntelligence}
                        onOpenHistory={onOpenHistory}
                        onOpenMeeting={onOpenMeeting}
                        onToggleStealth={onToggleStealth}
                        onOpenCoachTool={onOpenCoachTool}
                        onReset={onReset}
                      />
                      <Section title="Keyboard shortcuts" icon={Settings2}>
                        <Shortcuts settings={settings} patch={reportedPatch} />
                      </Section>
                    </div>
                  )}

                  {tab === 'privacy' && (
                    <div className="flex flex-col gap-4">
                      <Section title="Screen capture" icon={Camera}>
                        <ToggleRow
                          label="Hide from screen capture"
                          desc="Hides the Métis window from screen capture and sharing so people you share with never see it. Screen questions still work."
                          on={settings.contentProtection}
                          onChange={(v) => reportedPatch({ contentProtection: v })}
                          disabled={settings.managedKeys.includes('contentProtection')}
                          icon={Camera}
                        />
                        <ToggleRow
                          label="Private View"
                          // MQA-036: the bar's eye button toggles contentProtection (whether OTHERS can see the
                          // overlay), not this setting (whether MÉTIS can see your screen). Claiming they are
                          // the same switch is what made the eye button read as a privacy control.
                          desc="Métis won't look at or capture your screen while this is on. Screen questions answer from context only."
                          on={settings.privateView}
                          onChange={(v) => reportedPatch({ privateView: v })}
                          disabled={settings.managedKeys.includes('privateView')}
                        >
                          <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                            Separate from the eye button on the bar, which only hides Métis in a screen share.
                          </div>
                        </ToggleRow>
                      </Section>
                      <Section title="Screen access" icon={Eye}>
                        <ToggleRow
                          label="Let Métis see your screen on request"
                          desc="Covers the Capture button, its shortcut, quick actions and Enter on an empty box. Typed questions never capture your screen."
                          on={settings.screenAsk}
                          onChange={(v) => reportedPatch({ screenAsk: v })}
                          disabled={settings.managedKeys.includes('screenAsk')}
                          icon={Eye}
                        />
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
                            On by default. Follow-ups can refer back to the recent answers of this chat and expire after
                            10 idle minutes. During a live meeting, the meeting context is always kept.
                          </div>
                        </ToggleRow>
                        <ToggleRow
                          label="Keep my chats on this computer"
                          on={settings.askSaveConversations}
                          onChange={(v) => reportedPatch({ askSaveConversations: v })}
                          disabled={settings.managedKeys.includes('askSaveConversations')}
                        >
                          <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                            Off by default. When on, your questions and answers are saved on this computer and come back
                            after you restart. When off, nothing from your chats is saved. Needs the follow-up setting
                            above to be on.
                          </div>
                        </ToggleRow>
                        <ToggleRow
                          label="Cache general answers (0 LLM tokens)"
                          on={settings.generalAnswerCache}
                          onChange={(v) => reportedPatch({ generalAnswerCache: v })}
                          disabled={settings.managedKeys.includes('generalAnswerCache')}
                        >
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                            <span>
                              On by default. Reuses encrypted on-device answers for repeated general questions without
                              calling the LLM. Never caches meetings, screen asks, files, personal context, or live
                              data.
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void Promise.resolve(window.toto.answerCacheClear?.()).catch(() => undefined)
                              }
                              className="focus-ring rounded-md border border-[var(--color-hair)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)] hover:text-[color:var(--color-ink)]"
                            >
                              Clear cache
                            </button>
                          </div>
                        </ToggleRow>
                        <UserMemorySection />
                      </Section>
                      <Section
                        title="Recording consent"
                        desc="This reminder is for you. It does not notify other participants, and getting their consent is on you."
                        notice="consent"
                        icon={ShieldCheck}
                      >
                        <ToggleRow
                          label="I will inform participants before recording"
                          desc="Your acknowledgement that you follow company policy and the law when recording."
                          on={settings.recordingConsent}
                          onChange={(v) => reportedPatch({ recordingConsent: v })}
                          disabled={settings.managedKeys.includes('recordingConsent')}
                        />
                        <ToggleRow
                          label="Require consent reminder"
                          desc='Show the "other participants are being recorded" reminder every time Listen starts, not once a day.'
                          on={settings.requireConsentIndicator}
                          onChange={(v) => reportedPatch({ requireConsentIndicator: v })}
                          disabled={settings.managedKeys.includes('requireConsentIndicator')}
                        >
                          <div className="mt-1.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                            Sensitive topics (health, legal, financial) are not flagged. Everything spoken is
                            transcribed the same way.
                          </div>
                        </ToggleRow>
                      </Section>
                      <SensitiveDataSection settings={settings} patch={reportedPatch} />
                      <Section title="Permissions" icon={ShieldCheck}>
                        <PermissionsSection />
                      </Section>
                      <Section
                        title="Usage"
                        desc="On-device performance and quality. Never leaves this device."
                        notice="privacy"
                        icon={FileSearch}
                      >
                        <SupportBundleSection />
                      </Section>
                      <Section
                        title="Organisation reporting"
                        desc="What this device reports to your organisation."
                        notice="privacy"
                        icon={Settings2}
                      >
                        <OperatorReportingSection
                          settings={settings}
                          patch={patch}
                          reportedPatch={reportedPatch}
                          refreshSettings={refreshSettings}
                        />
                      </Section>
                    </div>
                  )}

                  {tab === 'about' && <AboutTab onOpenReport={openQuickReporter} />}
                </Suspense>
              </div>
            </TabIconContext.Provider>
          </main>
          {quickReportKind ? (
            <Suspense fallback={null}>
              <SettingsReportModal kind={quickReportKind} onClose={() => setQuickReportKind(null)} />
            </Suspense>
          ) : null}
        </div>
      </div>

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
