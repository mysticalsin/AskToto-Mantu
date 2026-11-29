/**
 * AiConnectCard.tsx: the ONE "Connect your AI" card, shared by Settings > AI and onboarding's setup row. A single
 * button sweeps the AI command-line tools on this computer (read-only: installed, signed in), connects every
 * signed-in one and picks the best in the app's order (Claude Code, Codex, Gemini; Cursor agent, Grok and Dust are
 * listed only) unless the organisation's allowlist says otherwise. Each tool found is one line: name, status, one
 * action. Nothing is ever installed from here: a missing tool only offers "How to install".
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { aiCliStatusText, aiConnectEmptyNote, isUsableAiCli, type AiCliFound, type AiCliKey } from '@shared/ai-clis'
import { GEMINI_CLI_UNAVAILABLE, geminiCliAskState, geminiCliHeld } from '@shared/cli-extra-providers'
import type { CliProviderId } from '@shared/ask-routing'
import type { PublicSettings } from '@shared/ipc'
import { limitRowFor, ProviderLimitLine } from '../features/settings/ProviderLimitLine'

type Variant = 'settings' | 'onboarding'
const AI_DETECT_TIMEOUT_MS = 8_000
const CLI_COLOR: Record<AiCliKey, string> = {
  'claude-cli': '--color-cli-claude',
  'codex-cli': '--color-cli-codex',
  'gemini-cli': '--color-cli-gemini',
  'cursor-cli': '--color-cli-cursor',
  'grok-cli': '--color-cli-grok',
  'dust-cli': '--color-cli-dust'
}

/** Colour variable for one Connect-your-AI row. The dot and the border use it; the label stays ink. */
export function cliColor(id: AiCliKey): string {
  return `var(${CLI_COLOR[id]})`
}
const AI_DETECT_UNAVAILABLE = 'Could not check local AI tools. Press Connect your AI to try again.'
const STYLE: Record<
  Variant,
  { primary: string; soft: string; muted: string; text: string; selected: string; row: string }
> = {
  settings: {
    primary: [
      'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px]',
      'font-medium text-white hover:opacity-90 disabled:opacity-50'
    ].join(' '),
    soft: [
      'no-drag cl-focus rounded-full bg-[var(--cl-primary-soft)] px-2.5 py-0.5 text-[11px]',
      'font-medium text-[color:var(--cl-primary)] hover:opacity-80'
    ].join(' '),
    muted: 'text-[color:var(--cl-muted-foreground)]',
    text: 'text-[color:var(--cl-foreground)]',
    selected: 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/40',
    row: 'border-[var(--cl-border)] bg-white/[0.02]'
  },
  onboarding: {
    primary: [
      'no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px]',
      'font-semibold text-white hover:brightness-110 disabled:opacity-60'
    ].join(' '),
    soft: [
      'no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2 py-0.5 text-[11px]',
      'font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25'
    ].join(' '),
    muted: 'text-[color:var(--color-ink-3)]',
    text: 'text-[color:var(--color-ink)]',
    selected: 'border-[var(--color-accent)] bg-[var(--color-accent)]/10',
    row: 'border-white/10'
  }
}

/** Settings lists every tool Ask can use; onboarding stays short: what is installed, or the options when nothing is. */
export function rowsToShow(found: AiCliFound[], variant: Variant): AiCliFound[] {
  if (variant === 'settings') return found.filter((f) => f.installed || f.askProvider)
  const installed = found.filter((f) => f.installed)
  return installed.length ? installed : found.filter((f) => f.askProvider)
}

export function AiConnectCard({
  settings,
  patch,
  variant = 'settings',
  onDisconnect,
  initialFound
}: {
  settings: Pick<PublicSettings, 'lastClickedCli' | 'cliConnected' | 'allowedProviders' | 'managedKeys'> &
    Partial<Pick<PublicSettings, 'unhealthyProviders'>>
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  variant?: Variant
  /** Settings only: stop using one connected tool (it stays installed). */
  onDisconnect?: (id: CliProviderId) => void
  /** A known sweep result to show at once (server render, tests); the live sweep replaces it. */
  initialFound?: AiCliFound[]
}): JSX.Element {
  const st = STYLE[variant]
  const [found, setFound] = useState<AiCliFound[] | null>(initialFound ?? null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const detectSettled = useRef(initialFound != null)
  const detectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [picked, setPicked] = useState<string | null>(null)
  const [howOpen, setHowOpen] = useState<string | null>(null)
  const locked = settings.managedKeys.includes('provider')
  const allowed = settings.allowedProviders ?? null
  // initialFound is a seed. A parent that passes a new array each render must not restart the sweep.
  const foundSeed = initialFound ? `1:${initialFound.map((item) => item.key).join('\0')}` : '0'

  useEffect(() => {
    let live = true
    detectSettled.current = initialFound != null
    if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
    detectTimer.current = detectSettled.current
      ? undefined
      : setTimeout(() => {
          if (!live || detectSettled.current) return
          setNotice(AI_DETECT_UNAVAILABLE)
        }, AI_DETECT_TIMEOUT_MS)
    void window.toto.aiClisDetect().then(
      (f) => {
        if (!live) return
        detectSettled.current = true
        if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
        setNotice(null)
        setFound(f)
      },
      () => {
        if (!live) return
        detectSettled.current = true
        if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
        setNotice(null)
        setFound([])
      }
    )
    return () => {
      live = false
      if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
    }
  }, [foundSeed])

  const connect = useCallback(async () => {
    setBusy(true)
    try {
      const r = await window.toto.aiClisConnect()
      detectSettled.current = true
      if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
      setNotice(null)
      setFound(r.found)
      setPicked(r.selected)
    } catch {
      /* the sweep is read-only; the list simply stays as it was */
    } finally {
      setBusy(false)
    }
  }, [])

  const selected =
    picked ??
    (settings.lastClickedCli && settings.cliConnected[settings.lastClickedCli] ? settings.lastClickedCli : null)
  const geminiState = geminiCliAskState()
  const geminiHeld =
    geminiCliHeld() && geminiState.state === 'unavailable' && geminiState.message === GEMINI_CLI_UNAVAILABLE
  const use = (f: AiCliFound): void => {
    if (!f.askProvider || (f.key === 'gemini-cli' && geminiHeld)) return
    setPicked(f.askProvider)
    void patch({
      provider: f.askProvider,
      lastClickedCli: f.askProvider,
      cliConnected: { ...settings.cliConnected, [f.askProvider]: true }
    })
  }
  const anyUsable = !!found?.some((f) => isUsableAiCli(f, allowed))

  return (
    <div className="flex flex-col gap-1.5" data-ai-connect={variant}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={st.primary} disabled={busy || locked} onClick={() => void connect()}>
          {busy ? 'Looking…' : 'Connect your AI'}
        </button>
        <span className={`text-[11px] ${st.muted}`} role="status">
          {locked
            ? 'Managed by your organization.'
            : notice
              ? notice
              : found == null
                ? 'Checking whether an AI tool is installed on this computer.'
                : !anyUsable
                  ? aiConnectEmptyNote(found, geminiHeld)
                  : null}
        </span>
      </div>
      {found && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {rowsToShow(found, variant).map((f) => {
            const held = f.key === 'gemini-cli' && geminiHeld
            const isSel = !held && !!f.askProvider && selected === f.askProvider
            const blocked = !!f.askProvider && !!allowed && !allowed.includes(f.askProvider)
            const accent = cliColor(f.key)
            const limitRow =
              isSel && f.askProvider ? limitRowFor(settings.unhealthyProviders ?? [], f.askProvider) : null
            return (
              <li
                key={f.key}
                data-ai-cli={f.key}
                data-selected={isSel ? 'true' : undefined}
                style={{ borderColor: accent }}
                className={`flex flex-col rounded-[8px] border px-2.5 py-1 ${isSel ? st.selected : st.row}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      data-cli-dot=""
                      data-ready={isSel ? 'true' : undefined}
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: accent }}
                    />
                    <span className={`truncate text-[12px] font-medium ${st.text}`}>{f.label}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={`text-[11px] ${isSel ? st.text : st.muted}`}>
                      {held
                        ? GEMINI_CLI_UNAVAILABLE
                        : blocked
                          ? 'Restricted by your organization'
                          : isSel && limitRow
                            ? 'Limit reached'
                            : aiCliStatusText(f, isSel)}
                    </span>
                    {held ? null : !f.installed ? (
                      <button
                        type="button"
                        className={st.soft}
                        onClick={() => setHowOpen(howOpen === f.key ? null : f.key)}
                      >
                        How to install
                      </button>
                    ) : isSel && onDisconnect && f.askProvider && !locked ? (
                      <button
                        type="button"
                        className={st.soft}
                        onClick={() => onDisconnect(f.askProvider as CliProviderId)}
                      >
                        Disconnect
                      </button>
                    ) : isUsableAiCli(f, allowed) && !isSel && !locked ? (
                      <button type="button" className={st.soft} onClick={() => use(f)}>
                        Use
                      </button>
                    ) : null}
                  </span>
                </div>
                {limitRow && f.askProvider && (
                  <ProviderLimitLine
                    row={limitRow}
                    onCheckAgain={() =>
                      window.toto.cliTest(f.askProvider as CliProviderId).then(() => window.toto.cliVerifySessions())
                    }
                  />
                )}
                {howOpen === f.key && (
                  <span className={`select-text break-all text-[11px] ${st.muted}`}>
                    {f.installHow.startsWith('npm ') || f.installHow.startsWith('curl ')
                      ? `In a terminal, run ${f.installHow}`
                      : f.installHow}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
