/**
 * Setup-scene Code section: Claude Code or Codex, restored with the Settings connect flow.
 * Connected is shown only after canShowConnected (binary present and a successful test).
 * createCliCardFlow calls cliDetect, then cliInstall / cliLogin, then cliTest.
 */
import { useEffect, useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { PROVIDERS } from '@shared/providers'
import { canShowConnected, cliSetupChip } from '@shared/cli-setup-status'
import { providerTileDisabledReason } from '../lib/onboarding-readiness-copy'
import { createCliCardFlow, type CliCardFlow, type CliCardState, type CliId } from '../features/settings/cli-card-flow'

const IDLE: CliCardState = { phase: 'idle', msg: null, version: null }
const CLI_IDS = ['claude-cli', 'codex-cli'] as const

export function OnboardingCodeSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
}): JSX.Element {
  const [claude, setClaude] = useState<CliCardState>(IDLE)
  const [codex, setCodex] = useState<CliCardState>(IDLE)
  const providerRef = useRef(settings.provider)
  providerRef.current = settings.provider
  const patchRef = useRef(patch)
  patchRef.current = patch
  const flowRef = useRef<CliCardFlow | null>(null)
  if (flowRef.current == null) {
    flowRef.current = createCliCardFlow({
      api: () => window.toto,
      write: (id, state) => (id === 'claude-cli' ? setClaude(state) : setCodex(state)),
      getProvider: () => providerRef.current,
      onConnected: (id) => patchRef.current({ provider: id, lastClickedCli: id })
    })
  }
  const flow = flowRef.current
  useEffect(() => flow.mount(), [flow])

  const locked = settings.managedKeys.includes('provider')
  const allowed = settings.allowedProviders

  return (
    <section
      className="glass-strong flex w-full max-w-[440px] flex-col gap-2 rounded-[12px] px-3.5 py-3 text-left"
      aria-label="Code"
      data-onboarding-code="section"
    >
      <div className="flex items-center gap-2">
        <Terminal size={16} aria-hidden="true" className="shrink-0 text-[color:var(--color-ink-2)]" />
        <h3 className="m-0 text-[13px] font-semibold text-[color:var(--color-ink)]">Code</h3>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-ink-2)]">
          No key needed
        </span>
      </div>
      <p className="m-0 text-[11px] leading-snug text-[color:var(--color-ink-3)]">
        Already use Claude Code or Codex in your terminal? Connect it. Nothing extra to pay, nothing to paste.
      </p>
      {CLI_IDS.map((id) => (
        <CodeConnectCard
          key={id}
          id={id}
          state={id === 'claude-cli' ? claude : codex}
          locked={locked}
          pathAllowed={!allowed || allowed.includes(id)}
          flow={flow}
        />
      ))}
    </section>
  )
}

function CodeConnectCard({
  id,
  state,
  locked,
  pathAllowed,
  flow
}: {
  id: CliId
  state: CliCardState
  locked: boolean
  pathAllowed: boolean
  flow: CliCardFlow
}): JSX.Element {
  const label = PROVIDERS[id]?.label ?? id
  const busy = state.phase === 'installing' || state.phase === 'connecting'
  const reason = providerTileDisabledReason({ providerLocked: locked, pathAllowed, busy })
  const proved = canShowConnected({
    binaryPresent: state.binaryPresent === true,
    testOk: state.testOk === true
  })
  const chip = cliSetupChip({
    binaryPresent: state.binaryPresent === true,
    testOk: state.testOk === true,
    installing: state.phase === 'installing',
    loginOpened: state.phase === 'waiting-for-login' || state.phase === 'setup-opened',
    error: state.phase === 'error' || state.phase === 'install-error' ? state.msg : null
  })
  const status = proved ? 'Connected' : chip.kind === 'connected' ? '' : chip.label

  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-white/10 px-2.5 py-2" data-code-provider={id}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[color:var(--color-ink)]">{label}</span>
        {status ? (
          <span
            className="text-[11px] text-[color:var(--color-ink-2)]"
            data-code-status={proved ? 'connected' : chip.kind}
          >
            {status}
          </span>
        ) : null}
      </div>
      {reason === 'org' ? (
        <p className="m-0 text-[11px] text-[color:var(--color-ink-3)]">Managed by your organization.</p>
      ) : null}
      {state.phase === 'confirming' ? (
        <div className="flex gap-2">
          <button
            type="button"
            className="no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px] font-semibold text-white"
            onClick={() => void flow.runInstall(id)}
          >
            Continue
          </button>
          <button
            type="button"
            className="no-drag focus-ring rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-ink-2)]"
            onClick={() => flow.cancel(id)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="no-drag focus-ring w-fit rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] disabled:opacity-50"
          disabled={reason !== null}
          onClick={() => {
            if (state.phase === 'waiting-for-login' || state.phase === 'setup-opened' || state.phase === 'error') {
              void flow.connect(id)
              return
            }
            flow.startSetup(id)
          }}
        >
          {proved ? `Reconnect ${label}` : `Connect ${label}`}
        </button>
      )}
    </div>
  )
}

export type { ProviderId }
