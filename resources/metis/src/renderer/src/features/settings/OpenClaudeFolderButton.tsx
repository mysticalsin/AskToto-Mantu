import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { openClaudeFolderMessage } from '../../lib/open-outcome-copy'

/** "Open the folder for Claude": reveals the published wiki, and says why when main could not. */
export function OpenClaudeFolderButton(): JSX.Element {
  const [message, setMessage] = useState<string | null>(null)
  const open = (): void => {
    setMessage(null)
    void window.toto.openBrainForClaude().then(
      (r) => setMessage(openClaudeFolderMessage(r)),
      () => setMessage("Métis couldn't open the folder. Try again.")
    )
  }
  return (
    <>
      <button
        type="button"
        onClick={open}
        className="no-drag cl-focus flex items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1]"
      >
        <FolderOpen size={12} /> Open the folder for Claude
      </button>
      {message && (
        <p role="alert" className="mt-1.5 text-[11px] leading-snug text-[color:var(--color-danger)]">
          {message}
        </p>
      )}
    </>
  )
}
