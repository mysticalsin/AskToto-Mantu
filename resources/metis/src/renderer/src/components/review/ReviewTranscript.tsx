import { Fragment, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, Copy, FileText } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import type { RecordItem } from '@shared/meeting-record'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { speechRouteDivider, type SpeechRoute } from '@shared/speech-route'
import { liveSpeechRoute } from '../../lib/speech-route-live'
import { MeetingRecordPanel } from '../MeetingRecordPanel'
import { TextButton } from '../ui'
import { clock, clockMinutes, speakerConfirmationBadge } from './review-format'
import { applySpeakerRename } from '../../lib/listen-speaker-lines'
import { SpeakerChip } from '../speaker/SpeakerChip'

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

/** The saved meeting's structured record (G78) above the transcript; a citation chip opens the transcript and
 *  scrolls to the cited line. Hidden for a live meeting, which has no saved file yet. */
export function ReviewTranscript({
  savedFile,
  ...props
}: TranscriptProps & { savedFile?: string | null }): JSX.Element {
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
  return (
    <>
      {savedFile ? (
        <MeetingRecordPanel
          file={savedFile}
          onJump={jump}
          onLoaded={(record) => setSaved({ file: savedFile, route: record.speechRoute, startedAt: record.startedAt })}
        />
      ) : null}
      <TranscriptDisclosure {...props} savedFile={savedFile} divider={divider} />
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

export function TranscriptDisclosure({
  speechLines,
  open,
  onOpenChange,
  copied,
  copyError,
  onCopy,
  divider = null,
  savedFile = null
}: TranscriptProps & { divider?: { index: number; at: number } | null; savedFile?: string | null }): JSX.Element {
  // Speakers renamed from a chip in this window, applied over the lines Review passed in until it loads the meeting again.
  const [renames, setRenames] = useState<Array<{ from: string; to: string }>>([])
  const lines = renames.reduce((acc, { from, to }) => applySpeakerRename(acc, from, to), speechLines)
  const scope = savedFile ? (): SpeakerScope => ({ kind: 'saved', file: savedFile }) : undefined
  if (!open) {
    return (
      // Summary-first: the full transcript is hidden behind a one-click disclosure unless the user has
      // opted in (Settings → showFullTranscriptInReview). The notes above are the payoff.
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        className="no-drag focus-ring flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-[color:var(--color-ink-3)] hover:bg-white/[0.06] hover:text-[color:var(--color-ink-2)]"
      >
        <FileText size={12} />
        Show Transcript
        <span className="text-[color:var(--color-ink-3)] opacity-60">· {speechLines.length} lines</span>
        <ChevronDown size={12} className="-rotate-90" />
      </button>
    )
  }
  return (
    <section>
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
      <div className="flex flex-col gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] p-3">
        {speechLines.length === 0 ? (
          <div className="text-[13px] text-[color:var(--color-ink-2)]">No transcript captured.</div>
        ) : (
          <>
            {lines.map((l, i) => (
              <Fragment key={i}>
                {divider?.index === i ? <SpeechRouteDivider at={divider.at} /> : null}
                <div data-t={l.t} className="flex gap-2 text-[13px] leading-snug">
                  <span className="shrink-0 font-mono text-[10px] text-[color:var(--color-ink-3)]">{clock(l.t)}</span>
                  <SpeakerChip
                    line={l}
                    className={
                      'shrink-0 text-[10px] font-semibold uppercase ' +
                      (l.speaker === 'them' ? 'text-[color:var(--color-ink-2)]' : 'text-[color:var(--color-ink-3)]')
                    }
                    getScope={scope}
                    onRenamed={(change) => setRenames((previous) => [...previous, change])}
                  />
                  {speakerConfirmationBadge(l) ? (
                    <span
                      data-speaker-badge="confirmed"
                      className="ml-1 rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]"
                      style={{ border: '1px solid var(--color-hair-soft)' }}
                    >
                      Confirmed
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1 break-words text-[color:var(--color-ink)]">{l.text}</span>
                </div>
              </Fragment>
            ))}
            {divider && divider.index >= speechLines.length ? <SpeechRouteDivider at={divider.at} /> : null}
          </>
        )}
      </div>
    </section>
  )
}
