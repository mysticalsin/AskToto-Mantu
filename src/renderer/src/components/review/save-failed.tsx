import { useState } from 'react'

/** Said while the meeting on screen is in no file, with the two ways out: Save again, or another folder. */
export function SaveFailedNotice({
  reason,
  status,
  onSave
}: {
  reason: string
  status: string | null
  onSave?: () => void
}): JSX.Element {
  const [refused, setRefused] = useState(false)
  const chooseFolder = async (): Promise<void> => {
    const picked = await window.toto.pickFolder().catch(() => null)
    setRefused(!!picked && 'reason' in picked && picked.reason === 'not-writable')
    if (picked?.ok) onSave?.()
  }
  return (
    <div
      role="alert"
      className="rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)]"
    >
      <div>Couldn't save the transcript: {reason}</div>
      {status ? <div className="mt-1 text-[11px] opacity-80">{status}</div> : null}
      {refused ? <div className="mt-1 text-[11px]">Métis cannot write to that folder either.</div> : null}
      {onSave && (
        <button type="button" className="no-drag focus-ring mt-1 underline" onClick={() => void chooseFolder()}>
          Choose another folder
        </button>
      )}
    </div>
  )
}
