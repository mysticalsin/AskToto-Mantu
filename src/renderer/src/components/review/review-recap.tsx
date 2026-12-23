import { certainOwners } from '@shared/recap-certain-owners'
import type { TranscriptLine } from '@shared/transcript-line'
import { Markdown } from '../Markdown'
import { ModeRecapView, modeRecapSections } from '../ModeRecap'
import { stripHiddenRecapSections, updateRecapTagsInMarkdown } from '../recap-section-parser'
export { updateRecapTagsInMarkdown }

export const INCOMPLETE_RECAP_COPY = 'This summary may be incomplete. Review it before using it, or retry.'

/** An in-place recap edit that was saved, paired with the recap text it replaced. */
export type EditedRecap = { base: string; text: string }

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
  onTagsChange
}: {
  text: string
  mode: string
  editable?: boolean
  onDoubleClickEdit?: () => void
  onTagsChange?: (nextTags: string[]) => void
}): JSX.Element {
  const sections = modeRecapSections(text, mode)
  if (sections.length >= 2) {
    return (
      <ModeRecapView
        mode={mode}
        sections={sections}
        editable={editable}
        onDoubleClickEdit={onDoubleClickEdit}
        onTagsChange={onTagsChange}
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

/** Persist an inline recap mutation (such as adding/removing tags) to disk via the same path as Save. */
export function applyInlineRecapTags(args: {
  savedPath: string | null | undefined
  savedPathRef: { current: string | null | undefined }
  recapSaving: boolean
  recapText: string
  recapBase: string
  prevEdited: EditedRecap | null
  nextTags: string[]
  setEditedRecap: (next: EditedRecap | null) => void
  setRecapEditError: (err: string | null) => void
  onUpdateRecap?: (file: string, text: string) => Promise<{ ok: boolean; error?: string }>
  onRecapSaved?: (text: string) => void
}): void {
  if (!args.savedPath || args.recapSaving || args.savedPathRef.current !== args.savedPath) return
  const updated = updateRecapTagsInMarkdown(args.recapText, args.nextTags)
  if (updated === args.recapText) return
  const targetPath = args.savedPath
  args.setEditedRecap({ base: args.recapBase, text: updated })
  args.setRecapEditError(null)
  const file = targetPath.split(/[/\\]/).pop() ?? targetPath
  const save = args.onUpdateRecap ? args.onUpdateRecap(file, updated) : window.toto.recallUpdateRecap(file, updated)
  void save.then(
    (r) => {
      if (args.savedPathRef.current !== targetPath) return
      if (r.ok) args.onRecapSaved?.(updated)
      else {
        args.setEditedRecap(args.prevEdited)
        args.setRecapEditError(r.error || 'Could not save tag changes.')
      }
    },
    (e) => {
      if (args.savedPathRef.current !== targetPath) return
      args.setEditedRecap(args.prevEdited)
      args.setRecapEditError(`Could not save tag changes: ${e instanceof Error ? e.message : String(e)}`)
    }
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
