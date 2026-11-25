/**
 * AskSourceNote.tsx: Settings > AI says where answers come from, and lets the user switch.
 *
 * Métis connects the user's own signed-in Claude Code or Codex at start (main/cli-autoselect.ts), so Ask works with no
 * setup. This is the one place that says so, and the switch moves the first source between the connected logins.
 * Company AI only steps in when that login hits its limit; nothing here asks for a key.
 */
import type { PublicSettings } from '@shared/ipc'
import { CLI_AUTO_ORDER, answerSourceCli, answerSourceSentence, cliLoginLabel } from '@shared/cli-autoselect'

export function AskSourceNote({
  settings,
  patch
}: {
  settings: Pick<PublicSettings, 'cliConnected' | 'lastClickedCli'>
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element | null {
  const sentence = answerSourceSentence(settings)
  const active = answerSourceCli(settings)
  if (!sentence || !active) return null
  return (
    <div
      data-ask-source
      className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)]/40 p-3"
    >
      <div className="flex flex-col gap-0.5 pr-2">
        <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{sentence}</span>
        <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          If it reaches its usage limit, Métis switches to your other login, then to company AI.
        </span>
      </div>
      <div
        role="radiogroup"
        aria-label="Where answers come from"
        className="flex shrink-0 items-center rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] p-0.5"
      >
        {CLI_AUTO_ORDER.map((id) => {
          const connected = settings.cliConnected?.[id] === true
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={active === id}
              disabled={!connected}
              title={connected ? undefined : `${cliLoginLabel(id)} is not signed in on this computer`}
              onClick={() => patch({ provider: id, lastClickedCli: id })}
              className={[
                'no-drag cl-focus rounded-[6px] px-3 py-1 text-[12px] font-medium transition-colors disabled:opacity-40',
                active === id
                  ? 'bg-[var(--cl-primary)] text-white'
                  : 'text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
              ].join(' ')}
            >
              {cliLoginLabel(id)}
            </button>
          )
        })}
      </div>
    </div>
  )
}
