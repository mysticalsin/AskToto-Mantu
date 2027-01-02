import { useId, useState } from 'react'
import { AlertCircle, Check, CircleCheck, CloudDownload, FolderCog, FolderOpen, Loader2, X } from 'lucide-react'
import type { MeetingsFolderPickResult, TeamFolderRefusal } from '@shared/contracts/settings-os-state'
import { encryptionAtRestCopy } from '@shared/encryption-at-rest-copy'
import type { PublicSettings, TeamsTranscriptPullResult } from '@shared/ipc'
import { isWindows } from '../../lib/keys'
import { unreportedPatch } from '../../lib/report-settings-patch'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { CalendarTab } from './CalendarTab'
import { ConnectedMeetingsSmartSection } from './ConnectedMeetingsSmartSection'
import { DangerZoneSection } from './DangerZoneSection'
import { DataRightsSection } from './DataRightsSection'
import { ImportHistoryCard } from './ImportHistoryCard'
import { meetingsFolderOutcome } from './meetings-folder'
import { loginItemView, useSettingsOsState } from './os-state'
import { OsSettingsHint } from './OsSettingsHint'

/** Inline reason for a refused meetings-folder choice; null when nothing needs saying (saved or cancelled). */
export function meetingsFolderPickError(result: MeetingsFolderPickResult): string | null {
  if (result.ok || result.reason === 'cancelled') return null
  if (result.reason === 'not-writable') {
    return "Métis can't save meetings in that folder. Choose a folder you can write to. The current folder is unchanged."
  }
  return 'Sign in with your Mantu account first.'
}

/** Inline reason a picked team folder was refused; null for a settings snapshot (added, cancelled, signed out). */
export function teamFolderAddError(result: PublicSettings | TeamFolderRefusal): string | null {
  return 'ok' in result && result.ok === false ? result.message : null
}

export const FOLDER_CHANGED_NOTE =
  'Meetings already in the previous folder stay there. Métis now saves, lists and cleans up only this folder.'

/**
 * Settings → Meetings: the calendar connection and alerts first, then where meetings are saved, team transcript
 * folders, encryption, login item, retention.
 */
export function MeetingsTab({
  settings,
  patch,
  onSignOut
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  /** Passed to the calendar cards: the app's full log-out, so a live meeting is flushed first. */
  onSignOut?: () => void | Promise<void>
}): JSX.Element {
  // openMeetingsFolder resolves a non-empty string on failure (e.g. the folder was deleted/unmounted). Either way the
  // click ends in a visible line: the folder opens in the system file manager, which can sit behind the app.
  const [folderOpen, setFolderOpen] = useState<{ ok: boolean; text: string } | null>(null)
  // HIG (Settings): a refused folder is explained next to its control and the last valid folder stays.
  const [folderPickErr, setFolderPickErr] = useState<string | null>(null)
  const [teamFolderErr, setTeamFolderErr] = useState<string | null>(null)
  const [teamsPullBusy, setTeamsPullBusy] = useState(false)
  const [teamsPullResult, setTeamsPullResult] = useState<TeamsTranscriptPullResult | null>(null)
  const teamFolderErrId = useId()
  // After a successful change: old meetings are not moved, listed or cleaned up any more (multi-folder
  // management is a later release), so say so instead of leaving it to be discovered.
  const [folderChangedNote, setFolderChangedNote] = useState(false)
  const folderErrId = useId()
  const loginHintId = useId()
  // `patch({})` re-reads the settings snapshot after main changed a folder. It is a refresh, not a save, so it
  // goes around the reporting wrapper: its failure is not "couldn't save this change".
  const refreshSettings = (): void => void unreportedPatch(patch)({}).catch(() => undefined)
  const runPullTeamsTranscripts = async (signInFirst = false): Promise<void> => {
    if (teamsPullBusy) return
    setTeamsPullBusy(true)
    setTeamsPullResult(null)
    try {
      if (signInFirst) {
        const auth = await window.toto.signIn().catch(() => ({ ok: false, error: 'Sign-in failed.' }))
        if (!auth.ok) {
          setTeamsPullResult({
            ok: false,
            imported: 0,
            skipped: 0,
            checked: 0,
            needsSignIn: true,
            error: auth.error || 'Sign-in failed.'
          })
          return
        }
      }
      const res = await window.toto.teamsPullTranscripts(30)
      setTeamsPullResult(res)
    } catch {
      setTeamsPullResult({
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        error: 'Could not pull Teams transcripts right now. Try again.'
      })
    } finally {
      setTeamsPullBusy(false)
    }
  }
  const { osState, refreshOsState } = useSettingsOsState()
  const loginItem = loginItemView(settings.launchAtLogin, settings.loginItemOpenAtLogin, osState?.loginItem)
  return (
    <>
      <CalendarTab settings={settings} patch={patch} onSignOut={onSignOut} />
      <Section
        title="Meetings & transcripts"
        desc="Meetings are saved here as notes your Dust agents can read."
        notice="privacy"
        icon={FolderOpen}
      >
        <div className="cl-card px-3 py-2.5">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="shrink-0 text-[color:var(--color-accent-text)]" />
            <span
              className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--cl-foreground)]"
              title={settings.resolvedMeetingsFolder}
            >
              {settings.resolvedMeetingsFolder}
            </span>
            <ManagedChip keys={settings.managedKeys} k="meetingsFolder" />
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={settings.managedKeys.includes('meetingsFolder')}
              aria-describedby={folderPickErr ? folderErrId : undefined}
              onClick={async () => {
                const result = await window.toto.pickFolder().catch(() => null)
                setFolderPickErr(
                  result ? meetingsFolderPickError(result) : "Métis couldn't change the folder. Try again."
                )
                setFolderChangedNote(result?.ok === true)
                // A refresh only: a failure here is not the folder choice failing, and must not go unhandled.
                refreshSettings()
              }}
              className={[
                'no-drag cl-focus flex items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1]',
                settings.managedKeys.includes('meetingsFolder') ? 'opacity-60 cursor-not-allowed' : ''
              ].join(' ')}
            >
              <FolderCog size={12} /> Change folder
            </button>
            <button
              type="button"
              onClick={async () => {
                const outcome = await window.toto.openMeetingsFolder().catch(() => 'Could not open the folder.')
                setFolderOpen(meetingsFolderOutcome(outcome))
              }}
              className="no-drag cl-focus flex items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1]"
            >
              <FolderOpen size={12} /> Open
            </button>
          </div>
          {folderPickErr && (
            <div
              id={folderErrId}
              role="alert"
              className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[color:var(--cl-destructive)]"
            >
              <AlertCircle size={12} className="shrink-0" aria-hidden="true" /> {folderPickErr}
            </div>
          )}
          {folderChangedNote && !folderPickErr && (
            <div className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              <CircleCheck size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
              {FOLDER_CHANGED_NOTE}
            </div>
          )}
          {folderOpen && (
            <div
              role="status"
              className={`mt-1.5 flex items-center gap-1.5 text-[11px] ${
                folderOpen.ok ? 'text-[color:var(--cl-muted-foreground)]' : 'text-[color:var(--cl-destructive)]'
              }`}
            >
              {folderOpen.ok ? (
                <CircleCheck size={12} className="shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
              )}{' '}
              {folderOpen.text}
            </div>
          )}
        </div>
        {/* Pull Microsoft Teams transcripts: one-click sync into Métis meetings folder + Mantu Intelligence. */}
        <div className="cl-card mt-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <CloudDownload size={15} className="shrink-0 text-[color:var(--color-accent-text)]" />
              <span className="truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">
                Microsoft Teams transcripts
              </span>
            </div>
            <button
              type="button"
              disabled={teamsPullBusy}
              onClick={() => void runPullTeamsTranscripts(false)}
              className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--cl-primary)] px-2.5 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {teamsPullBusy ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <CloudDownload size={12} aria-hidden="true" />
              )}
              {teamsPullBusy ? 'Pulling...' : 'Pull Teams transcripts'}
            </button>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Centralize your recent Microsoft Teams meeting transcripts (last 30 days) directly into Métis so they appear
            in History and Mantu Intelligence. Already pulled transcripts are skipped automatically.
          </p>
          {teamsPullResult && (
            <div
              role={teamsPullResult.ok ? 'status' : 'alert'}
              className={`mt-2 rounded-lg px-2.5 py-2 text-[11px] leading-snug ${
                teamsPullResult.ok
                  ? 'bg-white/[0.04] text-[color:var(--cl-foreground)]'
                  : 'bg-white/[0.04] text-[color:var(--cl-muted-foreground)]'
              }`}
            >
              {teamsPullResult.ok ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 text-[color:var(--cl-success)]">
                    <CircleCheck size={12} className="shrink-0" aria-hidden="true" />
                    <span>
                      {teamsPullResult.imported > 0
                        ? `Centralized ${teamsPullResult.imported} Teams transcript${teamsPullResult.imported === 1 ? '' : 's'} into Métis${
                            teamsPullResult.skipped > 0 ? ` (${teamsPullResult.skipped} already synced)` : ''
                          }.`
                        : teamsPullResult.skipped > 0
                          ? `All ${teamsPullResult.skipped} recent Teams transcript${teamsPullResult.skipped === 1 ? '' : 's'} are already in Métis.`
                          : `Checked ${teamsPullResult.checked} recent Teams meeting${teamsPullResult.checked === 1 ? '' : 's'}. No new transcripts available yet.`}
                    </span>
                  </div>
                  {/* A pull can succeed for some meetings and not for others: say which part is missing. */}
                  {teamsPullResult.error && <span>{teamsPullResult.error}</span>}
                  {teamsPullResult.meetings && teamsPullResult.meetings.length > 0 && (
                    <ul className="ml-4 list-disc text-[11px] text-[color:var(--cl-muted-foreground)]">
                      {teamsPullResult.meetings.slice(0, 3).map((m) => (
                        <li key={m.file} className="truncate">
                          {m.title}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-start gap-1.5">
                    <AlertCircle
                      size={12}
                      className="mt-0.5 shrink-0 text-[color:var(--color-accent-text)]"
                      aria-hidden="true"
                    />
                    <span>{teamsPullResult.error || 'Could not pull Teams transcripts.'}</span>
                  </span>
                  {teamsPullResult.needsSignIn && (
                    <button
                      type="button"
                      disabled={teamsPullBusy}
                      onClick={() => void runPullTeamsTranscripts(true)}
                      className="no-drag cl-focus rounded-md bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-[color:var(--cl-foreground)] hover:bg-white/[0.14]"
                    >
                      Sign in and pull
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {/* Team transcripts — shared folders whose meetings are ALSO ingested into this brain,
                    attributed by folder name (settings.teamTranscriptFolders). Centralizes the team's calls
                    without touching where the user's OWN meetings are saved. */}
        <div className="cl-card mt-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="shrink-0 text-[color:var(--color-accent-text)]" />
            <span className="min-w-0 flex-1 text-[12px] text-[color:var(--cl-foreground)]">Team transcripts</span>
            <ManagedChip keys={settings.managedKeys} k="teamTranscriptFolders" />
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Shared folders whose meeting transcripts also feed this brain, attributed by folder name. Point one at a
            teammate&apos;s synced meetings folder to centralize the team&apos;s calls automatically.
          </p>
          {(settings.teamTranscriptFolders ?? []).length > 0 && (
            <div className="mt-2 flex flex-col gap-1">
              {(settings.teamTranscriptFolders ?? []).map((folder) => (
                <div key={folder} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2 py-1.5">
                  <FolderOpen size={12} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                  <span
                    className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--cl-foreground)]"
                    title={folder}
                  >
                    {folder}
                  </span>
                  <button
                    type="button"
                    disabled={settings.managedKeys.includes('teamTranscriptFolders')}
                    onClick={async () => {
                      await window.toto.removeTeamTranscriptFolder(folder)
                      refreshSettings()
                    }}
                    title="Stop ingesting this folder"
                    aria-label={`Stop ingesting ${folder}`}
                    className="no-drag cl-focus rounded-md p-1 text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.08] hover:text-[color:var(--cl-foreground)] disabled:opacity-60"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="mt-2">
            <button
              type="button"
              disabled={settings.managedKeys.includes('teamTranscriptFolders')}
              aria-describedby={teamFolderErr ? teamFolderErrId : undefined}
              onClick={async () => {
                setTeamFolderErr(teamFolderAddError(await window.toto.addTeamTranscriptFolder()))
                refreshSettings()
              }}
              className={[
                'no-drag cl-focus flex items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1]',
                settings.managedKeys.includes('teamTranscriptFolders') ? 'opacity-60 cursor-not-allowed' : ''
              ].join(' ')}
            >
              <FolderCog size={12} /> Add shared folder
            </button>
            {teamFolderErr && (
              <div
                id={teamFolderErrId}
                role="alert"
                className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[color:var(--cl-destructive)]"
              >
                <AlertCircle size={12} className="shrink-0" aria-hidden="true" /> {teamFolderErr}
              </div>
            )}
          </div>
        </div>
        <div className="mt-2">
          <div className="rounded-lg bg-white/[0.03] px-3 py-2">
            <div className="flex items-center gap-2 text-[13px] font-medium text-[color:var(--cl-foreground)]">
              <Check size={14} className="text-[var(--color-accent-text)]" />
              Meetings are always saved
            </div>
            <div className="mt-0.5 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Every meeting&rsquo;s transcript and notes are written to the folder above when it ends. Remove any you
              don&rsquo;t want from History.
            </div>
          </div>
          {!settings.encryptTranscripts && (
            <div className="mt-1 flex items-start gap-1.5 px-1 text-[11px] leading-snug text-[color:var(--cl-destructive)]">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              Transcripts are saved as plain text in your chosen folder. If that folder syncs to the cloud, your data
              leaves this device.
            </div>
          )}
          <ToggleRow
            label="Encrypt transcripts at rest"
            desc={encryptionAtRestCopy(isWindows ? 'windows' : 'mac', settings.masterKeyInKeychain)}
            on={settings.encryptTranscripts}
            onChange={(v) => patch({ encryptTranscripts: v })}
            disabled={settings.managedKeys.includes('encryptTranscripts')}
          >
            {settings.encryptTranscripts && (
              <div className="mt-1 flex items-start gap-1.5 px-1 text-[11px] leading-snug text-[color:var(--cl-success)]">
                <CircleCheck size={12} className="mt-0.5 shrink-0" />
                New meetings are encrypted at rest. Meetings saved before you turned this on stay as they were.
              </div>
            )}
          </ToggleRow>
          {/* Shows what the OS will do at login, not only the saved wish (HIG); re-read after every change. */}
          <ToggleRow
            label="Launch at login"
            on={loginItem.on}
            // The refresh runs whether or not the write went through; a rejection is the reporting patch's to
            // announce, and is swallowed here so this derived promise does not surface it a second time.
            onChange={(v) =>
              void patch({ launchAtLogin: v })
                .catch(() => undefined)
                .finally(() => void refreshOsState())
            }
            disabled={settings.managedKeys.includes('launchAtLogin')}
            describedBy={loginItem.hint ? loginHintId : undefined}
          />
          {loginItem.hint && <OsSettingsHint id={loginHintId} text={loginItem.hint} pane="loginItems" />}
        </div>
      </Section>
      <ConnectedMeetingsSmartSection />
      <ImportHistoryCard />
      <DangerZoneSection settings={settings} patch={patch} />
      <DataRightsSection />
    </>
  )
}
