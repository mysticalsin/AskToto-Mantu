/**
 * AiConnectCard.tsx: the ONE Connect CLI card, shared by Settings and onboarding. One button sweeps the AI
 * command-line tools on this computer (read-only: installed, signed in), connects every signed-in one and picks
 * Claude Code first when it is signed in. Each tool found is one line: name, real state, one action.
 * Nothing is ever installed from here: a missing tool only offers "How to install".
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { aiCliStatusText, isUsableAiCli, pickBestAiCli, type AiCliFound, type AiCliKey } from '@shared/ai-clis'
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
const AI_DETECT_UNAVAILABLE = 'Could not check local AI tools. Press Connect CLI to try again.'
const CONNECT_PRIMARY = [
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px]',
  'font-medium text-white hover:opacity-90 disabled:opacity-50'
].join(' ')
const CONNECT_SOFT = [
  'no-drag cl-focus rounded-full bg-[var(--cl-primary-soft)] px-2.5 py-0.5 text-[11px]',
  'font-medium text-[color:var(--cl-primary)] hover:opacity-80'
].join(' ')
const STYLE: Record<
  Variant,
  { primary: string; soft: string; muted: string; text: string; selected: string; row: string }
> = {
  settings: {
    primary: CONNECT_PRIMARY,
    soft: CONNECT_SOFT,
    muted: 'text-[color:var(--cl-muted-foreground)]',
    text: 'text-[color:var(--cl-foreground)]',
    selected: 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/40',
    row: 'border-[var(--cl-border)] bg-white/[0.02]'
  },
  onboarding: {
    primary: CONNECT_PRIMARY,
    soft: CONNECT_SOFT,
    muted: 'text-[color:var(--color-ink-3)]',
    text: 'text-[color:var(--color-ink)]',
    selected: 'border-[var(--color-accent)] bg-[var(--color-accent)]/10',
    row: 'border-white/10'
  }
}

/** Both surfaces list every tool the sweep returned, including one that is not installed. */
export function rowsToShow(found: AiCliFound[], _variant: Variant): AiCliFound[] {
  return [...found]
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
  const sweepEpoch = useRef(0)
  const [picked, setPicked] = useState<string | null>(null)
  const [howOpen, setHowOpen] = useState<string | null>(null)
  const locked = settings.managedKeys.includes('provider')
  const allowed = settings.allowedProviders ?? null
  // initialFound is a seed. A parent that passes a new array each render must not restart the sweep.
  const foundSeed = initialFound ? `1:${initialFound.map((item) => item.key).join('\0')}` : '0'

  useEffect(() => {
    let live = true
    const epoch = sweepEpoch.current
    detectSettled.current = initialFound != null
    if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
    detectTimer.current = detectSettled.current
      ? undefined
      : setTimeout(() => {
          if (!live || detectSettled.current || sweepEpoch.current !== epoch) return
          setNotice(AI_DETECT_UNAVAILABLE)
        }, AI_DETECT_TIMEOUT_MS)
    void window.toto.aiClisDetect().then(
      (f) => {
        if (!live || sweepEpoch.current !== epoch) return
        detectSettled.current = true
        if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
        setNotice(null)
        setFound(f)
      },
      () => {
        if (!live || sweepEpoch.current !== epoch) return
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
    sweepEpoch.current += 1
    setBusy(true)
    try {
      const r = await window.toto.aiClisConnect()
      detectSettled.current = true
      if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
      setNotice(r.found.some((item) => item.signedIn === true) ? 'Connected' : null)
      setFound(r.found)
      setPicked(r.selected)
    } catch {
      setNotice('Could not connect.')
    } finally {
      setBusy(false)
    }
  }, [])

  const saved =
    settings.lastClickedCli && settings.cliConnected[settings.lastClickedCli] ? settings.lastClickedCli : null
  const preferred = pickBestAiCli(found ?? [], allowed)?.askProvider ?? null
  const selected = picked ?? saved ?? preferred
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
  const anySignedIn = !!found?.some((item) => item.signedIn === true)

  return (
    <div className="flex flex-col gap-1.5" data-ai-connect={variant}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={st.primary}
          disabled={busy || locked}
          aria-busy={busy}
          onClick={() => void connect()}
        >
          {busy ? 'Connecting…' : 'Connect CLI'}
        </button>
        <span className={`text-[11px] ${st.muted}`} role="status">
          {locked
            ? 'Managed by your organization.'
            : busy
              ? 'Connecting…'
              : notice
                ? notice
                : anySignedIn
                  ? 'Connected'
                  : found && !anyUsable
                    ? 'No signed-in AI tool found. Sign in to one, then press again.'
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
                      {!f.installed
                        ? aiCliStatusText(f, false)
                        : held
                          ? GEMINI_CLI_UNAVAILABLE
                          : blocked
                            ? 'Restricted by your organization'
                            : isSel
                              ? limitRow
                                ? 'Limit reached'
                                : 'Connected'
                              : aiCliStatusText(f, false)}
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
                      <button
                        type="button"
                        className={st.soft}
                        aria-label={`Use ${f.label} as the default`}
                        onClick={() => use(f)}
                      >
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
                  <span className={`select-text break-all text-[11px] ${st.muted}`}>{f.installHow}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
