/**
 * AiConnectCard.tsx: the ONE Connect CLI card, shared by Settings and onboarding. One button sweeps the AI
 * command-line tools on this computer (read-only: installed, signed in), connects every signed-in one and picks
 * Claude Code first when it is signed in. Each tool found is one line: name, real state, one action.
 * Nothing is ever installed from here: a missing tool only offers "How to install".
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  aiCliStatusText,
  isUsableAiCli,
  mergeCliConnected,
  pickBestAiCli,
  type AiCliFound,
  type AiCliKey
} from '@shared/ai-clis'
import { answerSourceCli } from '@shared/cli-autoselect'
import { GEMINI_CLI_UNAVAILABLE, geminiCliAskState, geminiCliHeld } from '@shared/cli-extra-providers'
import { CLI_PROVIDER_IDS, type CliProviderId } from '@shared/ask-routing'
import type { PublicSettings } from '@shared/ipc'
import { AiConnectConnector, CLI_FALLBACK_LINE, type ConnectorRow } from './AiConnectConnector'
import { limitRowFor, ProviderLimitLine } from '../features/settings/ProviderLimitLine'
import { onAppActive } from '../lib/permission-ask'
import { pickReadyProvider } from '../features/settings/provider-readiness'

type Variant = 'settings' | 'onboarding'
const AI_DETECT_TIMEOUT_MS = 8_000
/** The least time between two looks for a missing tool on the way back to Métis. */
const LOOK_AGAIN_MS = 10_000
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
  'font-medium text-[color:var(--color-accent-text)] hover:opacity-80'
].join(' ')
const ONBOARDING_STYLE = {
  primary: CONNECT_PRIMARY,
  soft: CONNECT_SOFT,
  muted: 'text-[color:var(--color-ink-3)]',
  text: 'text-[color:var(--color-ink)]',
  selected: 'border-[var(--color-accent)] bg-[var(--color-accent)]/10',
  row: 'border-white/10'
}

/** Both surfaces list every tool the sweep returned, including one that is not installed. */
export function rowsToShow(found: AiCliFound[], _variant: Variant): AiCliFound[] {
  return [...found]
}

function rowStatus(
  f: AiCliFound,
  held: boolean,
  blocked: boolean,
  isSel: boolean,
  limitRow: ReturnType<typeof limitRowFor>
): string {
  if (!f.installed) return aiCliStatusText(f, false)
  if (held) return GEMINI_CLI_UNAVAILABLE
  if (blocked) return 'Restricted by your organization'
  if (isSel) return limitRow ? 'Limit reached' : 'Connected'
  return aiCliStatusText(f, false)
}

function settingsStatus(status: string): string {
  return status === 'Not signed in' ? 'Found, sign-in needed' : status
}

type ChoiceSnapshot = Pick<PublicSettings, 'lastClickedCli' | 'cliConnected'> &
  Partial<Pick<PublicSettings, 'provider' | 'hasKeys' | 'dustWorkspaceId' | 'providerModels' | 'allowedProviders'>>

/** The keys the user changed, applied to the map that exists when the write runs. */
function patchForChoice(
  delta: Record<string, boolean>,
  live: ChoiceSnapshot,
  providerAtClick: PublicSettings['provider'] | undefined
): Partial<PublicSettings> {
  const merged = mergeCliConnected(live.cliConnected, delta)
  const lastId = Object.keys(delta).at(-1) as CliProviderId | undefined
  const body: Partial<PublicSettings> = { cliConnected: { ...delta } }
  if (!lastId) return body
  if (delta[lastId]) {
    body.lastClickedCli = lastId
    body.provider = lastId
    return body
  }
  const clicked = live.lastClickedCli
  body.lastClickedCli =
    clicked && clicked !== lastId && merged[clicked]
      ? clicked
      : (CLI_PROVIDER_IDS.find((other) => other !== lastId && merged[other]) ?? null)
  if (providerAtClick && providerAtClick !== lastId) body.provider = providerAtClick
  else {
    body.provider = pickReadyProvider(
      lastId,
      live.hasKeys ?? {},
      merged,
      live.dustWorkspaceId ?? '',
      live.providerModels ?? {},
      live.allowedProviders ?? null
    )
  }
  return body
}

export function AiConnectCard({
  settings,
  patch,
  variant = 'settings',
  onDisconnect,
  initialFound
}: {
  settings: Pick<PublicSettings, 'lastClickedCli' | 'cliConnected' | 'allowedProviders' | 'managedKeys'> &
    Partial<Pick<PublicSettings, 'unhealthyProviders' | 'provider' | 'hasKeys' | 'dustWorkspaceId' | 'providerModels'>>
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  variant?: Variant
  /** Settings only: stop using one connected tool (it stays installed). */
  onDisconnect?: (id: CliProviderId) => void
  /** A known sweep result to show at once (server render, tests); the live sweep replaces it. */
  initialFound?: AiCliFound[]
}): JSX.Element {
  const st = ONBOARDING_STYLE
  const [found, setFound] = useState<AiCliFound[] | null>(initialFound ?? null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const detectSettled = useRef(initialFound != null)
  const detectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sweepEpoch = useRef(0)
  const connectGen = useRef(0)
  const connectBusy = useRef(false)
  const choiceSerial = useRef(0)
  const choiceDelta = useRef<Record<string, boolean>>({})
  const choiceProvider = useRef<PublicSettings['provider'] | undefined>(undefined)
  const choiceWrite = useRef<Promise<unknown>>(Promise.resolve())
  const [picked, setPicked] = useState<string | null>(null)
  const [seenCli, setSeenCli] = useState(settings.lastClickedCli)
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

  // A tool is installed in a terminal, outside Métis. Look again when the person comes back, so a row does not
  // keep saying "Not installed" until they find a button.
  const missing = useRef(false)
  missing.current = !!found?.some((f) => !f.installed)
  useEffect(() => {
    let live = true
    let looking = false
    let lookedAt = -LOOK_AGAIN_MS
    const off = onAppActive(() => {
      if (!missing.current || looking || connectBusy.current) return
      // A look starts a process per tool, and some tools are never installed. Quick window switching does not repeat it.
      if (Date.now() - lookedAt < LOOK_AGAIN_MS) return
      lookedAt = Date.now()
      looking = true
      const epoch = sweepEpoch.current
      void window.toto.aiClisDetect().then(
        (next) => {
          looking = false
          if (live && sweepEpoch.current === epoch) setFound(next)
        },
        () => {
          looking = false
        }
      )
    })
    return () => {
      live = false
      off()
    }
  }, [])

  const connect = useCallback(async () => {
    const epoch = ++sweepEpoch.current
    const gen = ++connectGen.current
    choiceDelta.current = {}
    const choiceAt = choiceSerial.current
    connectBusy.current = true
    setBusy(true)
    try {
      const r = await window.toto.aiClisConnect()
      const interrupted = choiceSerial.current !== choiceAt
      // The sweep already wrote. Replay only the keys toggled while it ran, onto the map it left.
      if (interrupted) {
        await choiceWrite.current
        const read = window.toto.getSettings
        const live = typeof read === 'function' ? await read() : settings
        await patch(patchForChoice({ ...choiceDelta.current }, live, choiceProvider.current))
      }
      if (sweepEpoch.current !== epoch) return
      detectSettled.current = true
      if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
      if (!interrupted) setPicked(r.selected)
      const signedIn = r.found.some((item) => item.signedIn === true)
      setNotice(!interrupted && signedIn ? 'Connected' : null)
      setFound(r.found)
    } catch {
      if (sweepEpoch.current !== epoch) return
      setNotice('Could not connect.')
    } finally {
      if (connectGen.current === gen) connectBusy.current = false
      if (sweepEpoch.current === epoch) setBusy(false)
    }
  }, [patch, settings])

  const rescan = useCallback(async () => {
    const epoch = ++sweepEpoch.current
    setBusy(true)
    setNotice(null)
    try {
      const next = await window.toto.aiClisDetect()
      if (sweepEpoch.current !== epoch) return
      detectSettled.current = true
      if (detectTimer.current !== undefined) clearTimeout(detectTimer.current)
      setNotice(null)
      setFound(next)
    } catch {
      if (sweepEpoch.current !== epoch) return
      setNotice(AI_DETECT_UNAVAILABLE)
    } finally {
      if (sweepEpoch.current === epoch) setBusy(false)
    }
  }, [])

  // Ask source writes lastClickedCli on its own. Drop a local pick that no longer matches, so the switch follows it.
  const externalChoice = seenCli !== settings.lastClickedCli
  const pickedLive = externalChoice && picked !== settings.lastClickedCli ? null : picked
  if (externalChoice) {
    setSeenCli(settings.lastClickedCli)
    if (picked !== settings.lastClickedCli) setPicked(null)
  }
  const saved =
    settings.lastClickedCli && settings.cliConnected[settings.lastClickedCli] ? settings.lastClickedCli : null
  // Once the user has turned a tool off, do not paint another signed-in tool as the default on their behalf.
  const explicitOff = (found ?? []).some(
    (item) => item.askProvider != null && settings.cliConnected[item.askProvider] === false
  )
  const preferred = explicitOff ? null : (pickBestAiCli(found ?? [], allowed)?.askProvider ?? null)
  const selected = pickedLive ?? saved ?? preferred
  const geminiState = geminiCliAskState()
  const geminiHeld =
    geminiCliHeld() && geminiState.state === 'unavailable' && geminiState.message === GEMINI_CLI_UNAVAILABLE
  const applyChoice = (id: CliProviderId, on: boolean): void => {
    choiceSerial.current += 1
    choiceDelta.current = { ...choiceDelta.current, [id]: on }
    choiceProvider.current = settings.provider
    if (on) setPicked(id)
    else {
      setPicked(null)
      setNotice(null)
    }
    // While the sweep is in flight, write only this key. The replay after it returns sets the selection.
    if (connectBusy.current) {
      const job = patch({ cliConnected: { [id]: on } })
      choiceWrite.current = choiceWrite.current.then(
        () => job,
        () => job
      )
      return
    }
    if (!on && onDisconnect) {
      onDisconnect(id)
      return
    }
    void patch(patchForChoice({ [id]: on }, settings, settings.provider))
  }
  const use = (f: AiCliFound): void => {
    if (!f.askProvider || (f.key === 'gemini-cli' && geminiHeld)) return
    applyChoice(f.askProvider, true)
  }
  const turnOff = (id: CliProviderId): void => {
    applyChoice(id, false)
  }
  const onToggle = (key: AiCliKey, on: boolean): void => {
    const tool = found?.find((item) => item.key === key)
    if (!tool) return
    if (on) use(tool)
    else if (tool.askProvider) turnOff(tool.askProvider)
  }
  const onUseFirst = (key: AiCliKey): void => {
    const tool = found?.find((item) => item.key === key)
    if (!tool?.askProvider || !tool.label.trim() || selected === tool.askProvider) return
    use(tool)
  }
  const anyUsable = !!found?.some((f) => isUsableAiCli(f, allowed))
  const anySignedIn = !!found?.some((item) => item.signedIn === true)
  const shownNotice =
    variant === 'settings' && notice === AI_DETECT_UNAVAILABLE
      ? 'Could not check local AI tools. Press Connect your AI CLIs to try again.'
      : notice
  const statusText = locked
    ? 'Managed by your organization.'
    : busy
      ? variant === 'settings'
        ? 'Checking…'
        : 'Connecting…'
      : shownNotice
        ? shownNotice
        : selected
          ? 'Connected'
          : anySignedIn
            ? null
            : found && !anyUsable
              ? 'No signed-in AI tool found. Sign in to one, then press again.'
              : null

  if (variant === 'settings') {
    const rows: ConnectorRow[] = found
      ? rowsToShow(found, 'settings').map((f) => {
          const held = f.key === 'gemini-cli' && geminiHeld
          const isSel = !held && !!f.askProvider && selected === f.askProvider
          const blocked = !!f.askProvider && !!allowed && !allowed.includes(f.askProvider)
          const limitRow = isSel && f.askProvider ? limitRowFor(settings.unhealthyProviders ?? [], f.askProvider) : null
          const toggleDisabled = locked || held || blocked || !f.askProvider || (!isSel && !isUsableAiCli(f, allowed))
          const canBeFirst =
            f.label.trim().length > 0 && !!f.askProvider && !held && !blocked && (isUsableAiCli(f, allowed) || isSel)
          return {
            key: f.key,
            label: f.label,
            version: f.installed ? f.version : null,
            status: settingsStatus(rowStatus(f, held, blocked, isSel, limitRow)),
            how: !f.installed && !held ? f.installHow : null,
            selected: isSel,
            toggleOn: isSel,
            toggleDisabled,
            ariaLabel: toggleDisabled ? `${f.label} is not available to answer` : `Use ${f.label} as the default`,
            useFirst: canBeFirst ? { pressed: isSel, disabled: locked } : null,
            limit:
              limitRow && f.askProvider ? (
                <ProviderLimitLine
                  row={limitRow}
                  onCheckAgain={() =>
                    window.toto.cliTest(f.askProvider as CliProviderId).then(() => window.toto.cliVerifySessions())
                  }
                />
              ) : null
          }
        })
      : []
    return (
      <AiConnectConnector
        busy={busy}
        locked={locked}
        status={statusText}
        showList={found !== null}
        rows={rows}
        fallback={found && found.length > 0 && answerSourceCli(settings) ? CLI_FALLBACK_LINE : null}
        onConnect={() => void connect()}
        onRescan={() => void rescan()}
        onToggle={onToggle}
        onUseFirst={onUseFirst}
      />
    )
  }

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
          {statusText}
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
