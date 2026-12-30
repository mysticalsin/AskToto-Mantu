import { Fragment, memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, Copy, FileText } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import type { RecordItem } from '@shared/meeting-record'
import { speechRouteDivider, type SpeechRoute } from '@shared/speech-route'
import { liveSpeechRoute } from '../../lib/speech-route-live'
import { MeetingRecordPanel } from '../MeetingRecordPanel'
import { canNameLiveVoice } from '@shared/speaker-names'
import { SavedOwnNotes } from './SavedOwnNotes'
import { VoiceNamesLaterLine } from '../VoiceNamesLaterLine'
import { ReviewMarks } from './ReviewMarks'
import { SpeakerLabel, useSavedSpeakerRename } from './SpeakerLabel'
import { TextButton } from '../ui'
import { transcriptDisplayText } from '@shared/inverse-text-normalisation'
import { SpeakerNameChoices, useStableSpeakerChoices } from '../SpeakerNameChoices'
import { useMeetingAttendeeNames } from '../../lib/use-meeting-attendees'
import { findPassage, saidMoreThanOnce } from '@shared/source-open'
import { sourcePassage } from '../../lib/source-passage'
import { clock, clockMinutes, speakerConfirmationBadge, speakerDisplay } from './review-format'

/** The Review screen's transcript disclosure: a one-click "Show Transcript" button while collapsed,
 *  the full speech transcript with a Copy action once opened. Presentational only; Review owns the state. */
type TranscriptProps = {
  speechLines: TranscriptLine[]
  open: boolean
  onOpenChange: (open: boolean) => void
  copied: boolean
  copyError: string | null
  onCopy: () => void
}

const passageLine = (text: string): JSX.Element => (
  <p role="status" className="text-[13px] text-[color:var(--color-ink-2)]">
    {text}
  </p>
)
const notFoundLine = passageLine('The passage was not found in this meeting.')
const saidTwiceLine = passageLine('These words were said more than once in this meeting, so no line is marked.')

/** The passage asked for in this meeting: its line number, -1 when the words are not there, null when none was asked. A new
 *  object for each request, so asking again scrolls there again. */
function useAskedPassage(
  savedFile: string | null | undefined,
  lines: TranscriptLine[]
): { line: number; twice: boolean } | null {
  const asked = useSyncExternalStore(sourcePassage.subscribe, sourcePassage.get, sourcePassage.get)
  // Another meeting coming on screen ends the request. Only that change: while the asked one loads, the old one is
  // still here.
  useEffect(() => {
    const pending = sourcePassage.get()
    if (pending && savedFile && pending.file !== savedFile) sourcePassage.set(null)
  }, [savedFile])
  return useMemo(
    () =>
      asked?.passage && asked.file === savedFile
        ? { line: findPassage(lines, asked.passage) ?? -1, twice: saidMoreThanOnce(lines, asked.passage) }
        : null,
    [asked, savedFile, lines]
  )
}

/** For a meeting that kept no transcript: a passage asked for there is still answered in words. */
export function PassageNotFound({ savedPath }: { savedPath: string | null | undefined }): JSX.Element | null {
  const file = savedPath?.split(/[\\/]/).pop()
  const asked = useAskedPassage(file, [])
  return (
    <>
      {file ? <SavedOwnNotes file={file} /> : null}
      {asked === null ? null : notFoundLine}
    </>
  )
}

/** A reopened meeting has its whole saved file. One just recorded has it for the person's own notes, once saved, and
 *  takes a name press there too, unless only the summary is kept: that file has no line to rename. */
export function reviewFiles(
  savedPath: string | null | undefined,
  past: boolean | undefined,
  summaryOnly?: boolean
): { savedFile: string | null; notesFile: string | null; renameFile: string | null } {
  const file = savedPath?.split(/[\\/]/).pop() ?? null
  return { savedFile: past ? file : null, notesFile: file, renameFile: summaryOnly ? null : file }
}

/** The saved meeting's structured record (G78) above the transcript; a citation chip opens the transcript and
 *  scrolls to the cited line. Hidden for a live meeting, which has no saved file yet. */
export function ReviewTranscript({
  savedFile,
  notesFile = savedFile,
  renameFile = notesFile,
  startedAt,
  ...props
}: TranscriptProps & {
  savedFile?: string | null
  notesFile?: string | null
  renameFile?: string | null
  startedAt?: number | null
}): JSX.Element {
  const jump = (item: RecordItem): void => {
    if (!item.citation) return
    props.onOpenChange(true)
    const t = item.citation.fromT
    setTimeout(() => document.querySelector(`[data-t="${t}"]`)?.scrollIntoView({ block: 'center' }), 50)
  }
  // A saved meeting carries its speech route in its record; a meeting not saved yet has it in this window (LS-2).
  const [saved, setSaved] = useState<{ file: string; route?: SpeechRoute; startedAt: number | null } | null>(null)
  const live = useSyncExternalStore(liveSpeechRoute.subscribe, liveSpeechRoute.get, liveSpeechRoute.get)
  const source = savedFile ? (saved?.file === savedFile ? saved : null) : live
  const divider = speechRouteDivider(
    source?.route,
    source?.startedAt,
    props.speechLines.map((line) => line.t)
  )
  const jumpToLine = (t: number): void => {
    props.onOpenChange(true)
    setTimeout(() => document.querySelector(`[data-t="${t}"]`)?.scrollIntoView({ block: 'center' }), 50)
  }
  const asked = useAskedPassage(savedFile, props.speechLines)
  const passage = asked?.line ?? null
  const { onOpenChange } = props
  useEffect(() => {
    if (!asked || asked.line < 0) return
    onOpenChange(true)
    // After the transcript is drawn and the Review has settled.
    const timer = setTimeout(() => document.querySelector('[data-passage]')?.scrollIntoView({ block: 'center' }), 150)
    return () => clearTimeout(timer)
  }, [asked, onOpenChange])
  // The record is read from disk and lands late: above a closed transcript it pushed "Show Transcript" away under the
  // pointer. So it waits below until the transcript opens. The keys let React move both without reading the file again.
  const record = savedFile ? (
    <MeetingRecordPanel
      key="record"
      file={savedFile}
      onJump={jump}
      onLoaded={(record) => setSaved({ file: savedFile, route: record.speechRoute, startedAt: record.startedAt })}
    />
  ) : null
  const transcript = (
    <TranscriptDisclosure
      key="transcript"
      {...props}
      onOpenChange={(open) => {
        onOpenChange(open)
        // The record changes sides, so what was pressed is brought back to where the person looks.
        const block = open ? 'start' : 'nearest'
        setTimeout(() => document.querySelector('[data-transcript]')?.scrollIntoView({ block }), 0)
      }}
      divider={divider}
      passage={passage}
      file={savedFile}
      renameFile={renameFile}
      startedAt={startedAt ?? undefined}
    />
  )
  return (
    <>
      {passage === -1 ? (asked?.twice ? saidTwiceLine : notFoundLine) : null}
      {notesFile ? (
        <SavedOwnNotes
          file={notesFile}
          speechLines={props.speechLines}
          onJump={jumpToLine}
          before={
            savedFile ? null : <ReviewMarks startedAt={startedAt} speechLines={props.speechLines} onJump={jumpToLine} />
          }
        />
      ) : (
        <ReviewMarks startedAt={startedAt} speechLines={props.speechLines} onJump={jumpToLine} />
      )}
      {props.open ? [record, transcript] : [transcript, record]}
    </>
  )
}

/** The one marker Review shows where a meeting moved from cloud to on-device speech. It is drawn from the saved route, never a transcript line. */
export function SpeechRouteDivider({ at }: { at: number }): JSX.Element {
  return (
    <div role="separator" className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-3)]">
      <span className="h-px flex-1 bg-[var(--color-hair-soft)]" />
      <span>Continued with on-device speech at {clockMinutes(at)}</span>
      <span className="h-px flex-1 bg-[var(--color-hair-soft)]" />
    </div>
  )
}

/** Memoized, with flat props: a recap streaming above an open transcript must not rebuild a long meeting. */
const TranscriptRows = memo(function TranscriptRows({
  speechLines,
  dividerIndex,
  dividerAt,
  choiceLabels,
  passage,
  file,
  renameFile = file
}: {
  file?: string | null
  renameFile?: string | null
  speechLines: TranscriptLine[]
  dividerIndex?: number
  dividerAt?: number
  choiceLabels: readonly string[]
  passage?: number | null
}): JSX.Element {
  const rename = useSavedSpeakerRename(renameFile, () => speechLines.map((line) => speakerDisplay(line)))
  return (
    <>
      {speechLines.map((l, i) => (
        <Fragment key={i}>
          {dividerAt !== undefined && dividerIndex === i ? <SpeechRouteDivider at={dividerAt} /> : null}
          <div
            data-t={l.t}
            data-passage={passage === i ? true : undefined}
            className={
              'flex gap-2 text-[13px] leading-snug' + (passage === i ? ' rounded-md bg-white/[0.12] px-1 py-0.5' : '')
            }
          >
            <span className="shrink-0 font-mono text-[11px] text-[color:var(--color-ink-3)]">{clock(l.t)}</span>
            <span
              className={
                'shrink-0 text-[11px] font-semibold uppercase ' +
                (l.speaker === 'them' ? 'text-[color:var(--color-ink-2)]' : 'text-[color:var(--color-ink-3)]')
              }
            >
              <SpeakerLabel file={file} label={speakerDisplay(l)} onRename={rename} />
              {/* Once saved, a press renames in the file, which holds the names shown. Before that it renames the live
                  voice, where there is one. */}
              {(file || canNameLiveVoice(l)) && (
                <SpeakerNameChoices
                  labels={choiceLabels}
                  current={speakerDisplay(l)}
                  onChoose={renameFile ? (to) => void rename(speakerDisplay(l), to) : undefined}
                />
              )}
              {speakerConfirmationBadge(l) ? (
                <span
                  data-speaker-badge="confirmed"
                  className={
                    'ml-1 rounded-full px-1.5 py-px text-[11px] font-semibold uppercase ' +
                    'tracking-wide text-[color:var(--color-ink-3)]'
                  }
                  style={{ border: '1px solid var(--color-hair-soft)' }}
                >
                  Confirmed
                </span>
              ) : null}
            </span>
            <span className="min-w-0 flex-1 break-words text-[color:var(--color-ink)]">{transcriptDisplayText(l)}</span>
          </div>
        </Fragment>
      ))}
      {dividerAt !== undefined && (dividerIndex ?? 0) >= speechLines.length ? (
        <SpeechRouteDivider at={dividerAt} />
      ) : null}
    </>
  )
})

export function TranscriptDisclosure({
  speechLines,
  open,
  onOpenChange,
  copied,
  copyError,
  onCopy,
  divider = null,
  passage,
  file,
  renameFile,
  startedAt
}: TranscriptProps & {
  divider?: { index: number; at: number } | null
  passage?: number | null
  file?: string | null
  renameFile?: string | null
  startedAt?: number
}): JSX.Element {
  // `file` is set on a meeting opened from History: its invitees are not asked for.
  const meetingAttendees = useMeetingAttendeeNames(open && !file, startedAt)
  const choiceLabels = useStableSpeakerChoices(speechLines, meetingAttendees)
  if (!open) {
    return (
      // Summary-first: the full transcript is hidden behind a one-click disclosure unless the user has
      // opted in (Settings → showFullTranscriptInReview). The notes above are the payoff.
      <button
        data-transcript
        type="button"
        onClick={() => onOpenChange(true)}
        className="no-drag focus-ring flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-[color:var(--color-ink-3)] hover:bg-white/[0.06] hover:text-[color:var(--color-ink-2)]"
      >
        <FileText size={12} />
        Show Transcript
        <span className="text-[color:var(--color-ink-3)]">· {speechLines.length} lines</span>
        <ChevronDown size={12} className="-rotate-90" />
      </button>
    )
  }
  return (
    <section data-transcript>
      <div className="mb-1.5 flex items-center justify-between">
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="no-drag focus-ring flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink-2)]"
        >
          <FileText size={12} /> Full transcript · {speechLines.length} lines <ChevronDown size={12} />
        </button>
        <TextButton onClick={onCopy}>
          {copied ? <Check size={11} className="text-[var(--color-success)]" /> : <Copy size={11} />}
          {copied ? 'Copied' : 'Copy'}
        </TextButton>
      </div>
      {copyError && (
        <div className="mb-2 rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-2 py-1 text-[11px] text-[var(--color-danger)]">
          {copyError}
        </div>
      )}
      {/* No inner scroll: the transcript flows in full and the single review panel scrolls as one, so the
        whole Overview + transcript is visible without fighting a nested 300px scroll box. */}
      <VoiceNamesLaterLine />
      <div className="flex flex-col gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] p-3">
        {speechLines.length === 0 ? (
          <div className="text-[13px] text-[color:var(--color-ink-2)]">No transcript captured.</div>
        ) : (
          <>
            <TranscriptRows
              speechLines={speechLines}
              dividerIndex={divider?.index}
              dividerAt={divider?.at}
              choiceLabels={choiceLabels}
              passage={passage}
              file={file}
              renameFile={renameFile}
            />
          </>
        )}
      </div>
    </section>
  )
}
