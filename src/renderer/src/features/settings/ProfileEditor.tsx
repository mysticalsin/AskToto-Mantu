import { useId } from 'react'
import type { Profile } from '@shared/ipc'
import { LazyInput, LazyTextarea } from '../../ui/LazyText'
import { ctl } from '../../ui/ctl'
import { ManagedNote } from '../../ui/ManagedChip'

const LABEL = 'text-[11px] font-medium text-[color:var(--cl-muted-foreground)]'
const HELP = 'm-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]'

/**
 * Your name, then the profile the Sales, Cold call, Interview and custom meeting types read (specs/006-settings-focus,
 * D-4).
 * The prompt builder adds the profile only for those types and never to recaps or summaries
 * (src/main/personas.ts, `profileTail`); the name also labels you in transcripts. Keys and values are unchanged.
 */
export function ProfileEditor({
  profile,
  onChange,
  disabled = false
}: {
  profile: Profile
  onChange: (p: Profile) => void
  disabled?: boolean
}): JSX.Element {
  const set = (k: keyof Profile, v: string): void => {
    if (disabled) return
    onChange({ ...profile, [k]: v })
  }
  const inputCls = [ctl, disabled ? 'opacity-60' : ''].join(' ')
  const nameId = useId()
  const roleId = useId()
  const companyId = useId()
  const jdId = useId()
  const resumeId = useId()
  const notesId = useId()
  return (
    <div className={['flex flex-col gap-3', disabled ? 'opacity-80' : ''].join(' ')}>
      <ManagedNote locked={disabled} />
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className={LABEL}>
          Your name
        </label>
        <LazyInput
          id={nameId}
          disabled={disabled}
          className={inputCls}
          value={profile.name}
          onCommit={(v) => set('name', v)}
        />
        <p className={HELP}>Shown instead of “You” in transcripts, and used to recognise you among attendees.</p>
      </div>
      <div className="flex flex-col gap-1">
        <details className="group">
          <summary className="cl-focus cursor-pointer text-[12px] font-medium text-[color:var(--cl-foreground)]">
            Sales and interview profile
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={roleId} className={LABEL}>
                  Your role
                </label>
                <LazyInput
                  id={roleId}
                  disabled={disabled}
                  className={inputCls}
                  value={profile.role}
                  onCommit={(v) => set('role', v)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={companyId} className={LABEL}>
                  Your company
                </label>
                <LazyInput
                  id={companyId}
                  disabled={disabled}
                  className={inputCls}
                  value={profile.company}
                  onCommit={(v) => set('company', v)}
                />
              </div>
            </div>
            <label htmlFor={jdId} className={LABEL}>
              Job you are interviewing for
            </label>
            <LazyTextarea
              id={jdId}
              disabled={disabled}
              className={inputCls + ' h-16 w-full resize-none'}
              placeholder="Paste the job posting"
              value={profile.jobDescription}
              onCommit={(v) => set('jobDescription', v)}
            />
            <label htmlFor={resumeId} className={LABEL}>
              Your background or CV
            </label>
            <LazyTextarea
              id={resumeId}
              disabled={disabled}
              className={inputCls + ' h-20 w-full resize-none'}
              value={profile.resume}
              onCommit={(v) => set('resume', v)}
            />
            <label htmlFor={notesId} className={LABEL}>
              Anything else Métis should know
            </label>
            <LazyTextarea
              id={notesId}
              disabled={disabled}
              className={inputCls + ' h-12 w-full resize-none'}
              value={profile.notes}
              onCommit={(v) => set('notes', v)}
            />
          </div>
        </details>
        <p className={HELP}>
          Only the Sales, Cold call, Interview and custom meeting types read this, to tailor live suggestions. Meeting
          summaries never use it.
        </p>
      </div>
    </div>
  )
}
