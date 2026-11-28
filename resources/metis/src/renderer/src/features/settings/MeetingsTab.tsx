import { useEffect, useId, useState } from 'react'
import { AlertCircle, Check, CircleCheck, FolderCog, FolderOpen, X } from 'lucide-react'
import type { MeetingsFolderPickResult, TeamFolderRefusal } from '@shared/contracts/settings-os-state'
import { encryptionAtRestCopy, settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import type { PublicSettings } from '@shared/ipc'
import { MEETINGS_FOLDER_SIGN_IN } from '@shared/meetings-folder-open'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { unreportedPatch } from '../../lib/report-settings-patch'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { CalendarTab } from './CalendarTab'
import { DangerZoneSection } from './DangerZoneSection'
import { DataRightsSection } from './DataRightsSection'
import { meetingsFolderOutcome } from './meetings-folder'
import { LINUX_LOGIN_UNSUPPORTED, loginItemView, useSettingsOsState } from './os-state'
import { OsSettingsHint } from './OsSettingsHint'

/** Inline reason for a refused meetings-folder choice; null when nothing needs saying (saved or cancelled). */
export function meetingsFolderPickError(result: MeetingsFolderPickResult): string | null {
  if (result.ok || result.reason === 'cancelled') return null
  if (result.reason === 'not-writable') {
    return "Métis can't save meetings in that folder. Choose a folder you can write to. The current folder is unchanged."
  }
  return MEETINGS_FOLDER_SIGN_IN
}

/** Inline reason a picked team folder was refused; null for a settings snapshot (added, cancelled, signed out). */
export function teamFolderAddError(result: PublicSettings | TeamFolderRefusal): string | null {
  return 'ok' in result && result.ok === false ? result.message : null
}

/** The always-saved card. A check means a meeting can be written. With no audio, there is nothing to write. */
export function meetingsAlwaysSaved(noAudio: boolean | null): { title: string; body: string; marked: boolean } {
  if (noAudio == null) {
    return {
      title: 'Meetings',
      body: 'Checking whether a microphone or speaker is connected.',
      marked: false
    }
  }
  if (noAudio) {
    return {
      title: 'No meeting to save',
      body: 'No microphone or speaker was found, so there is no meeting to write to the folder above.',
      marked: false
    }
  }
  return {
    title: 'Meetings are always saved',
    body: 'Every meeting’s transcript and notes are written to the folder above when it ends. Remove any you don’t want from History.',
    marked: true
  }
}

export const NEW_MEETINGS_ENCRYPTED =
  'New meetings are encrypted at rest. Meetings saved before you turned this on stay as they were.'

/** The success line under encryption. A check means a new meeting can be written. */
export function encryptionCoverageNote(
  noAudio: boolean | null,
  savedMeetings?: number | null
): { text: string; marked: boolean } {
  if (noAudio == null) {
    return { text: 'Checking whether a microphone or speaker is connected.', marked: false }
  }
  if (noAudio) {
    const none = 'No microphone or speaker was found, so there is no new meeting to encrypt.'
    if (savedMeetings === 0 || savedMeetings === null) return { text: none, marked: false }
    return {
      text: `${none} Meetings saved before you turned this on stay as they were.`,
      marked: false
    }
  }
  return { text: NEW_MEETINGS_ENCRYPTED, marked: true }
}

/** Dust reads the published copy, not the saved files while they are encrypted or unpublished. */
export function meetingsFolderNotice(
  encrypted: boolean,
  published: boolean,
  noAudio: boolean | null = false
): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) {
    const dust = published
      ? 'Dust reads the published copy from Settings → Brain.'
      : 'Dust cannot read this folder until you publish a copy in Settings → Brain.'
    return `No microphone or speaker was found, so there is no meeting to save here. ${dust}`
  }
  if (published && encrypted) {
    return 'Meetings are saved here and stay encrypted. Dust reads the published copy from Settings → Brain.'
  }
  if (published) {
    return 'Meetings are saved here as notes. Dust reads the published copy from Settings → Brain.'
  }
  if (encrypted) {
    return 'Meetings are saved here and stay encrypted. Dust cannot read them until you publish a copy in Settings → Brain.'
  }
  return 'Meetings are saved here as notes. Dust cannot read them until you publish a copy in Settings → Brain.'
}

/** The team-folder card. It does not say your own meetings are in the folder above when none can be saved. */
export function teamFolderIntro(noAudio: boolean | null, folderCount?: number | null): string {
  const reads =
    folderCount === 0
      ? "Add a folder of someone else's meetings. Nothing is read until a folder is added."
      : "Add a folder of someone else's meetings. Métis reads those transcripts and labels them with the folder name."
  if (noAudio !== false) return reads
  return `${reads} Your own meetings stay in the folder above.`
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
  const teamFolderErrId = useId()
  // After a successful change: old meetings are not moved, listed or cleaned up any more (multi-folder
  // management is a later release), so say so instead of leaving it to be discovered.
  const [folderChangedNote, setFolderChangedNote] = useState(false)
  const folderErrId = useId()
  const loginHintId = useId()
  // `patch({})` re-reads the settings snapshot after main changed a folder. It is a refresh, not a save, so it
  // goes around the reporting wrapper: its failure is not "couldn't save this change".
  const refreshSettings = (): void => void unreportedPatch(patch)({}).catch(() => undefined)
  const { osState, refreshOsState } = useSettingsOsState()
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  const alwaysSaved = meetingsAlwaysSaved(noAudio)
  const [savedMeetings, setSavedMeetings] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    const read = window.toto?.recallList
    if (typeof read !== 'function') return
    void Promise.resolve(read())
      .then((list) => {
        if (alive) setSavedMeetings(Array.isArray(list) ? list.length : null)
      })
      .catch(() => {
        if (alive) setSavedMeetings(null)
      })
    return () => {
      alive = false
    }
  }, [])
  const encryptionNote = encryptionCoverageNote(noAudio, savedMeetings)
  const loginItem = loginItemView(settings.launchAtLogin, settings.loginItemOpenAtLogin, osState?.loginItem)
  return (
    <>
      <CalendarTab settings={settings} patch={patch} onSignOut={onSignOut} />
      <Section
        title="Meetings & transcripts"
        desc={meetingsFolderNotice(settings.encryptTranscripts, settings.publishBrainPages, noAudio)}
        notice="privacy"
        icon={FolderOpen}
      >
        <div className="cl-card px-3 py-2.5">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="shrink-0 text-[color:var(--cl-primary)]" />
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
              disabled={settings.managedKeys.includes('meetingsFolder')}
              onClick={async () => {
                setFolderOpen(meetingsFolderOutcome(await window.toto.openMeetingsFolder()))
              }}
              className={[
                'no-drag cl-focus flex items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1]',
                settings.managedKeys.includes('meetingsFolder') ? 'opacity-60 cursor-not-allowed' : ''
              ].join(' ')}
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
        {/* Team transcripts — shared folders whose meetings are ALSO ingested into this brain,
                    attributed by folder name (settings.teamTranscriptFolders). Centralizes the team's calls
                    without touching where the user's OWN meetings are saved. */}
        <div className="cl-card mt-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="shrink-0 text-[color:var(--cl-primary)]" />
            <span className="min-w-0 flex-1 text-[12px] text-[color:var(--cl-foreground)]">Team transcripts</span>
            <ManagedChip keys={settings.managedKeys} k="teamTranscriptFolders" />
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {teamFolderIntro(noAudio, (settings.teamTranscriptFolders ?? []).length)}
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
                    title="Remove this folder"
                    aria-label={`Remove ${folder}`}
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
              {alwaysSaved.marked ? <Check size={14} className="text-[var(--color-accent-text)]" /> : null}
              {alwaysSaved.title}
            </div>
            <div className="mt-0.5 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {alwaysSaved.body}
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
            on={settings.encryptTranscripts}
            onChange={(v) => patch({ encryptTranscripts: v })}
            disabled={settings.managedKeys.includes('encryptTranscripts')}
            managedChip={settings.managedKeys.includes('encryptTranscripts')}
          >
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {encryptionAtRestCopy(settingsCopyPlatform(), settings.masterKeyInKeychain, noAudio)}
            </p>
            {settings.encryptTranscripts && (
              <div
                className={[
                  'mt-1 flex items-start gap-1.5 px-1 text-[11px] leading-snug',
                  encryptionNote.marked
                    ? 'text-[color:var(--cl-success)]'
                    : 'text-[color:var(--cl-muted-foreground)]'
                ].join(' ')}
              >
                {encryptionNote.marked ? <CircleCheck size={12} className="mt-0.5 shrink-0" /> : null}
                {encryptionNote.text}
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
            disabled={
              settings.managedKeys.includes('launchAtLogin') || loginItem.hint === LINUX_LOGIN_UNSUPPORTED
            }
            managedChip={settings.managedKeys.includes('launchAtLogin')}
            describedBy={loginItem.hint ? loginHintId : undefined}
          />
          {loginItem.hint && <OsSettingsHint id={loginHintId} text={loginItem.hint} pane="loginItems" />}
        </div>
      </Section>
      <DangerZoneSection settings={settings} patch={patch} savedMeetings={savedMeetings} />
      <DataRightsSection savedMeetings={savedMeetings} />
    </>
  )
}
