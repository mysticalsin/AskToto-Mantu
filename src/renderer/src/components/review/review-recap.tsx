import { certainOwners } from '@shared/recap-certain-owners'
import type { TranscriptLine } from '@shared/transcript-line'
import { Markdown } from '../Markdown'
import { ModeRecapView, modeRecapSections } from '../ModeRecap'
import { setRecapActionDone, stripHiddenRecapSections, updateRecapTagsInMarkdown } from '../recap-section-parser'
import { draftWithFileOwners } from './useReviewLines'
export { updateRecapTagsInMarkdown }

export const INCOMPLETE_RECAP_COPY = 'This summary may be incomplete. Review it before using it, or retry.'

/** An in-place recap edit that was saved, paired with the recap text it replaced. */
/** `renamed`: only a speaker rename made this copy, so it holds no edit of the person's. */
export type EditedRecap = { base: string; text: string; renamed?: boolean }

/** The recap markdown every consumer reads (Markdown render, Copy Summary, Export JSON/PDF, CRM payload),
 *  so an edit reflects everywhere at once. The in-place copy of a saved edit stands only while App is
 *  still handing back the text that edit was made against: Regenerate re-runs the recap and OVERWRITES
 *  this meeting on disk, and a copy that outlived that write kept the old edited text on screen — and in
 *  every export and the CRM payload — while the file said something else, with no recovery short of
 *  leaving the screen and reopening. Comparing against `base` makes the override yield to the streaming
 *  regeneration and then to the regenerated recap the moment either arrives. */
export function displayedRecapText(
  edited: EditedRecap | null,
  incoming: string | undefined,
  generatedFrom?: readonly TranscriptLine[]
): string {
  const text = incoming ?? ''
  if (edited && edited.base === text) return edited.text
  // With no lines to check them, only the citations come off.
  return certainOwners(text, generatedFrom ?? [])
}

export function RecapBody({
  text,
  mode,
  editable,
  onDoubleClickEdit,
  onChange
}: {
  text: string
  mode: string
  editable?: boolean
  onDoubleClickEdit?: () => void
  /** Saves a small change of the summary text. Absent while it cannot be saved. */
  onChange?: (change: (text: string) => string) => void
}): JSX.Element {
  const sections = modeRecapSections(text, mode)
  if (sections.length >= 2) {
    return (
      <ModeRecapView
        mode={mode}
        sections={sections}
        editable={editable}
        onDoubleClickEdit={onDoubleClickEdit}
        onTagsChange={onChange && ((tags) => onChange((now) => updateRecapTagsInMarkdown(now, tags)))}
        onActionToggle={onChange && ((index, done) => onChange((now) => setRecapActionDone(now, index, done)))}
      />
    )
  }
  return (
    <div
      data-recap-editable={editable ? 'true' : undefined}
      onDoubleClick={onDoubleClickEdit}
      title={editable && onDoubleClickEdit ? 'Double-click to edit summary' : undefined}
      className={editable && onDoubleClickEdit ? 'cursor-text' : undefined}
    >
      <Markdown>{stripHiddenRecapSections(text)}</Markdown>
    </div>
  )
}

type InlineSaves = {
  path: string
  waiting: number
  latest: number
  tail?: Promise<void>
  /** What a failed save goes back to, and the text these saves have put in the file. */
  kept: EditedRecap | null
  written?: string
}
const inlineSaves = new WeakMap<object, InlineSaves>()

/** Persist a small change of the summary (a tag, a tick) to disk via the same path as Save. */
export function applyInlineRecapChange(args: {
  savedPath: string | null | undefined
  savedPathRef: { current: string | null | undefined }
  recapSaving: boolean
  recapText: string
  recapBase: string
  prevEdited: EditedRecap | null
  change: (text: string) => string
  setEditedRecap: (next: EditedRecap | null) => void
  setRecapEditError: (err: string | null) => void
  onUpdateRecap?: (file: string, text: string) => Promise<{ ok: boolean; error?: string }>
  onRecapSaved?: (text: string) => void
}): void {
  if (!args.savedPath || args.recapSaving || args.savedPathRef.current !== args.savedPath) return
  const updated = args.change(args.recapText)
  if (updated === args.recapText) return
  const targetPath = args.savedPath
  args.setEditedRecap({ base: args.recapBase, text: updated })
  args.setRecapEditError(null)
  const file = targetPath.split(/[/\\]/).pop() ?? targetPath
  // The screen may not hold the person's own sections (a summary written again), so the write takes the file's.
  const send = async (): Promise<{ ok: boolean; error?: string }> => {
    const text = await draftWithFileOwners(file, updated, args.recapText, args.recapText)
    return args.onUpdateRecap ? args.onUpdateRecap(file, text) : window.toto.recallUpdateRecap(file, text)
  }
  // One at a time: App reports a save that a newer one overtook as failed.
  let saves = inlineSaves.get(args.savedPathRef)
  if (!saves?.waiting || saves.path !== targetPath) {
    saves = { path: targetPath, waiting: 0, latest: 0, kept: args.prevEdited }
    inlineSaves.set(args.savedPathRef, saves)
  }
  const queue = saves
  const mine = ++queue.latest
  queue.waiting += 1
  const settle = (error: string | null): void => {
    queue.waiting -= 1
    if (error === null) {
      queue.kept = { base: args.recapBase, text: updated }
      queue.written = updated
    }
    // A newer change holds this one too, so only the newest answer reaches the screen.
    if (args.savedPathRef.current !== targetPath || mine !== queue.latest) return
    if (error === null) args.onRecapSaved?.(updated)
    else {
      args.setEditedRecap(queue.kept)
      if (queue.written !== undefined) args.onRecapSaved?.(queue.written)
      args.setRecapEditError(error)
    }
  }
  queue.tail = (queue.tail ? queue.tail.then(send) : send()).then(
    (r) => settle(r.ok ? null : r.error || 'Could not save your changes.'),
    (e) => settle(`Could not save your changes: ${e instanceof Error ? e.message : String(e)}`)
  )
}

/** The line under a save-failure banner. It used to be an unconditional present-tense "Retrying… attempt
 *  N / M" gated on nothing but `attempts > 0`, so once App's backoff ladder stopped scheduling attempts
 *  the screen went on promising a retry that would never come — the user's only cue said "in progress"
 *  while the meeting sat unwritten. A status line may only claim work that is actually pending; when the
 *  ladder has given up it names the Save chip instead, which is armed in exactly this state. */
export function saveStatusLine(attempts: number, max: number, gaveUp: boolean): string | null {
  if (gaveUp) return 'Automatic retries have stopped. Press Save to try again.'
  if (attempts > 0) return `Retrying… attempt ${Math.min(attempts, max)} / ${max}`
  return null
}

/** Cold Calling Mode — whether the coaching notes' "People to invite or send to" section actually names
 *  anyone, so the "Book meetings" action is never offered against an empty section or a "None." verdict.
 *  Line-based (not a single regex): a blank line separating the heading from the next "## " section is
 *  itself whitespace, so a naive `\s*` boundary swallows it and misreads the FOLLOWING section as this
 *  one's body. */
export function coldCallHasPeopleToFollowUp(coachingText: string): boolean {
  const lines = coachingText.split(/\r?\n/)
  const start = lines.findIndex((l) => /^##\s*People to invite or send to\s*:?\s*$/i.test(l.trim()))
  if (start === -1) return false
  const body: string[] = []
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) body.push(lines[i])
  const text = body.join('\n').trim()
  return text.length > 0 && !/^none\.?$/i.test(text)
}
