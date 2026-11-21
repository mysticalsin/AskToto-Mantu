import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { ALLOW_TEMP_SSO_SKIP } from '@shared/temporary-sso-skip'
import { ssoProfileDraft } from '../lib/onboarding-profile-confirm'
import { OnboardingClose } from './OnboardingClose'

/** Confirm the signed-in name. Title starts empty unless the caller already has one. */
export function OnboardingProfileConfirm({
  name,
  title,
  onSave,
  onClose
}: {
  name: string
  title: string
  onSave: (name: string, title: string) => void
  onClose?: () => void
}): JSX.Element {
  const [displayName, setDisplayName] = useState(name)
  const [jobTitle, setJobTitle] = useState(title)
  const [titleEdited, setTitleEdited] = useState(false)
  useEffect(() => {
    if (!titleEdited) setJobTitle(title)
  }, [title, titleEdited])
  return (
    <form
      className="onboard-profile-confirm flex w-full max-w-[420px] flex-col items-stretch gap-4 text-left"
      onSubmit={(event) => {
        event.preventDefault()
        if (!displayName.trim()) return
        onSave(displayName.trim(), jobTitle.trim())
      }}
    >
      {onClose && <OnboardingClose onClose={() => onSave(displayName.trim() || name, jobTitle.trim() || title)} />}
      <h1 className="m-0 text-center text-[22px] font-semibold text-[color:var(--color-ink)]">Confirm your details</h1>
      <label className="flex flex-col gap-1 text-[13px] text-[color:var(--color-ink)]">
        Name
        <input
          aria-label="Your name"
          required
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          className="rounded-[12px] border border-[color:var(--onboard-field-border)] bg-transparent px-3 py-2 text-[14px] text-[color:var(--color-ink)]"
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px] text-[color:var(--color-ink)]">
        Job title
        <input
          aria-label="Job title"
          value={jobTitle}
          onChange={(event) => {
            setTitleEdited(true)
            setJobTitle(event.target.value)
          }}
          className="rounded-[12px] border border-[color:var(--onboard-field-border)] bg-transparent px-3 py-2 text-[14px] text-[color:var(--color-ink)]"
        />
      </label>
      <button type="submit" className="onboard-cta no-drag focus-ring">
        Continue
      </button>
    </form>
  )
}

export function signedInProfileStep(input: {
  confirmed: boolean
  setConfirmed: (next: boolean) => void
  settings: PublicSettings
  accountName?: string
  signedIn?: boolean
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onClose?: () => void
}): JSX.Element | null {
  const named = (input.settings?.profile?.name || '').trim()
  if (!input.signedIn || input.confirmed) return null
  const draft = ssoProfileDraft({ accountName: input.accountName || named, jobTitle: input.settings.profile?.role })
  return (
    <div className="onboard-bed relative flex h-full min-h-full w-full items-center justify-center px-8">
      <OnboardingProfileConfirm
        name={draft.name}
        title={draft.role}
        onClose={ALLOW_TEMP_SSO_SKIP ? () => input.setConfirmed(true) : undefined}
        onSave={(name, title) => {
          const kept = input.settings.profile ?? {
            name: '',
            role: '',
            company: '',
            resume: '',
            jobDescription: '',
            notes: ''
          }
          const profile = { ...kept, name: name.trim() || kept.name, role: title.trim() || kept.role }
          void input.patch({ profile }).then(() => input.setConfirmed(true))
        }}
      />
    </div>
  )
}
