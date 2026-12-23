/**
 * The cloud speech token: write-only, saved on Enter, on blur, or when Settings closes under the cursor. The
 * field keeps what was pasted until the save is confirmed.
 */
import { useEffect, useRef, useState } from 'react'
import { SPEECH_TOKEN_ID } from '@shared/providers'
import { TextButton } from '../../components/ui'
import { ctl } from '../../ui/ctl'

const NOT_SAVED = 'The token was not saved. Paste it again.'
/** A save that failed as the field was closing is said the next time it opens. */
let unreported: string | null = null

/** Null once the token is stored, else what to tell the person. */
export async function saveSpeechToken(token: string): Promise<string | null> {
  try {
    const { hasKeys } = await window.toto.setApiKey(SPEECH_TOKEN_ID, token)
    return hasKeys[SPEECH_TOKEN_ID] ? null : NOT_SAVED
  } catch {
    return NOT_SAVED
  }
}

export function SpeechTokenField({ saved, onChanged }: { saved: boolean; onChanged: () => void }): JSX.Element {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(unreported)
  const pending = useRef('')
  const mounted = useRef(true)

  const commit = async (): Promise<void> => {
    const token = pending.current.trim()
    if (!token) return
    pending.current = '' // Enter then blur must save once
    const failed = await saveSpeechToken(token)
    if (!failed) onChanged()
    if (!mounted.current) {
      unreported = failed
      return
    }
    setError(failed)
    if (failed) pending.current = token
    else setDraft('')
  }
  const remove = async (): Promise<void> => {
    try {
      const { hasKeys } = await window.toto.clearApiKey(SPEECH_TOKEN_ID)
      setError(hasKeys[SPEECH_TOKEN_ID] ? 'The token is still set on this device.' : null)
      onChanged()
    } catch {
      setError('The token was not removed. Try again.')
    }
  }
  const flush = useRef(commit)
  flush.current = commit
  useEffect(() => {
    mounted.current = true
    unreported = null
    return () => {
      mounted.current = false
      void flush.current()
    }
  }, [])

  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
        Cloudflare account token
        <input
          type="password"
          autoComplete="off"
          placeholder="Paste to save"
          aria-label="Cloudflare account token for Nova"
          className={'w-full ' + ctl}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            pending.current = e.target.value
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commit()
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {error}
        </p>
      )}
      {saved && (
        <TextButton onClick={() => void remove()} ariaLabel="Remove the Cloudflare account token">
          Remove
        </TextButton>
      )}
    </div>
  )
}
