import { useEffect, useId, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown, Lock, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import type { DetectApiKeyResponse, ProfileRecoveryResult, PublicSettings, TestKeyResponse } from '@shared/ipc'
import { classifyApiKey, type KeyVerdict } from '@shared/api-key-shape'
import { PROVIDERS, PROVIDER_IDS, requiresUserBaseUrl, type ProviderId } from '@shared/providers'
import { InlineOrb } from '../../components/AgentStatus'
import { ctl } from '../../ui/ctl'
import { LazyInput } from '../../ui/LazyText'
import { ManagedChip, managedChipCls } from '../../ui/ManagedChip'
import { ProviderLogoOrb } from '../../ui/ProviderLogo'
import { Section } from '../../ui/Section'
import { apiKeyAreaCopy, apiKeyStorageNote, isProfileUnlockError, PROFILE_CREDENTIAL_STORE } from './credential-store'
import { CustomEndpointField } from './CustomEndpointField'
import { activationPatch, cleanKeyInput, endpointAddress } from './key-input'
import { pickReadyProvider } from './provider-readiness'

type Phase =
  | { kind: 'idle' }
  | { kind: 'detecting' }
  | { kind: 'checking'; provider: ProviderId }
  | { kind: 'works'; provider: ProviderId }
  | { kind: 'choice'; providers: ProviderId[]; note?: string }
  | { kind: 'error'; message: string; provider?: ProviderId }
  | { kind: 'address'; note: string }

const ENV_KEY = 'This provider’s key is set in the environment. Remove it there before pasting one here.'
const NON_API_PROVIDERS = new Set<ProviderId>(['dust', 'claude-cli', 'codex-cli', 'gemini-cli', 'local'])

function ProviderMark({ id }: { id: ProviderId }): JSX.Element {
  return <ProviderLogoOrb id={id} size={20} />
}

function shownTail(tail: string | undefined): string {
  if (!tail || !/^[A-Za-z0-9_-]{4}$/.test(tail)) return '••••'
  return `•••• ${tail}`
}

function rowStatus(id: ProviderId, phase: Phase, unhealthy: PublicSettings['unhealthyProviders']): string {
  if (phase.kind === 'works' && phase.provider === id) return 'Works ✓'
  if (unhealthy.some((row) => row.provider === id && row.reason === 'auth')) return 'Not working'
  return 'Saved'
}

/** Merge curated models first, then any live-discovered models and the user's current choice. */
function modelOptions(id: ProviderId, current: string, discovered?: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (model: string): void => {
    if (!model || seen.has(model)) return
    seen.add(model)
    out.push(model)
  }
  if (current) add(current)
  for (const model of PROVIDERS[id].models) add(model)
  if (discovered) {
    for (const model of discovered) add(model)
  }
  return out
}

/** Anthropic's models are a cost guardrail, not a choice. Empty model lists have nothing to pick. */
function choosesModel(id: ProviderId, discovered?: readonly string[]): boolean {
  return id !== 'anthropic' && (PROVIDERS[id].models.length > 0 || (discovered?.length ?? 0) > 0)
}

const rowBtn = [
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03]',
  'px-2.5 py-1 text-[11px] font-medium text-[color:var(--cl-foreground)] hover:bg-white/[0.07]'
].join(' ')

function savedKeyRow(args: {
  id: ProviderId
  settings: PublicSettings
  phase: Phase
  discovered?: readonly string[]
  providerLocked: boolean
  modelsLocked: boolean
  confirmRemove: ProviderId | null
  onUse: (id: ProviderId) => void
  onTest: (id: ProviderId) => Promise<void>
  onRemove: (id: ProviderId) => Promise<void>
  onArmRemove: (id: ProviderId) => void
  onCancelRemove: () => void
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const { id, settings, phase, discovered, providerLocked, modelsLocked, confirmRemove } = args
  const label = PROVIDERS[id].label
  const fromEnv = settings.envKeys.includes(id)
  const allowed = !settings.allowedProviders || settings.allowedProviders.includes(id)
  const active = settings.provider === id
  const currentModel = settings.providerModels[id] ?? ''
  const showMenu = choosesModel(id, discovered)
  const options = showMenu ? modelOptions(id, currentModel, discovered) : []
  const quickPicks = PROVIDERS[id].models.slice(0, 3)
  const statusText = fromEnv ? 'Environment' : rowStatus(id, phase, settings.unhealthyProviders)
  const statusTone =
    statusText === 'Works ✓'
      ? 'text-[color:var(--cl-success)]'
      : statusText === 'Not working'
        ? 'text-[color:var(--cl-destructive)]'
        : 'text-[color:var(--cl-muted-foreground)]'

  return (
    <li
      key={id}
      data-provider={id}
      className={[
        'flex min-w-0 flex-col gap-2.5 rounded-[10px] border p-3 text-[12px] transition-colors',
        active
          ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/25'
          : 'border-[var(--cl-border)] bg-white/[0.02]'
      ].join(' ')}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ProviderMark id={id} />
        <span className="min-w-0 flex-1 truncate font-medium text-[color:var(--cl-foreground)]">{label}</span>
        <span className="shrink-0 font-mono text-[11px] text-[color:var(--cl-muted-foreground)]">
          {shownTail(settings.keyTails?.[id])}
        </span>
        <span className={`shrink-0 text-[11px] font-medium ${statusTone}`}>{statusText}</span>
        {active ? (
          <span className="shrink-0 rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]">
            In use
          </span>
        ) : !allowed ? (
          <span className="shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)]">Restricted</span>
        ) : providerLocked ? null : (
          <button type="button" className={rowBtn} onClick={() => args.onUse(id)}>
            Use
          </button>
        )}
        <button
          type="button"
          aria-label={`Test ${label} connection`}
          disabled={phase.kind === 'checking' || phase.kind === 'detecting'}
          onClick={() => void args.onTest(id)}
          className={rowBtn + ' disabled:opacity-50'}
        >
          Test
        </button>
        {fromEnv ? null : confirmRemove === id ? (
          <>
            <button
              type="button"
              onClick={() => void args.onRemove(id)}
              className={
                'no-drag cl-focus rounded-[8px] border border-[var(--cl-destructive)]/40 ' +
                'px-2 py-1 text-[11px] font-medium text-[color:var(--cl-destructive)]'
              }
            >
              Remove key
            </button>
            <button type="button" onClick={args.onCancelRemove} className={rowBtn}>
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            aria-label={`Remove ${label} key`}
            onClick={() => args.onArmRemove(id)}
            className={
              'no-drag cl-focus rounded-[8px] border border-[var(--cl-destructive)]/30 ' +
              'p-1.5 text-[color:var(--cl-destructive)] hover:bg-white/[0.04]'
            }
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}
        {phase.kind === 'works' && phase.provider === id ? (
          <Check size={13} aria-hidden="true" className="shrink-0 text-[color:var(--cl-success)]" />
        ) : null}
      </div>

      {phase.kind === 'error' && phase.provider === id ? (
        <p role="alert" className="m-0 text-[11px] text-[color:var(--cl-destructive)]">
          {phase.message}
        </p>
      ) : null}

      {id === 'anthropic' ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
          <span className="rounded-full border border-[var(--cl-border)] bg-white/[0.03] px-2 py-0.5">Fast: Haiku</span>
          <span className="rounded-full border border-[var(--cl-border)] bg-white/[0.03] px-2 py-0.5">
            Deep: Sonnet
          </span>
        </div>
      ) : null}

      {showMenu ? (
        <div className="flex min-w-0 flex-col gap-2 border-t border-[var(--cl-border)]/70 pt-2">
          {quickPicks.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {quickPicks.map((model) => {
                const selected = (currentModel || PROVIDERS[id].fastModel || PROVIDERS[id].defaultModel) === model
                return (
                  <button
                    key={model}
                    type="button"
                    disabled={modelsLocked}
                    aria-pressed={selected}
                    onClick={() => args.patch({ providerModels: { ...settings.providerModels, [id]: model } })}
                    className={[
                      'no-drag cl-focus rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50',
                      selected
                        ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] font-medium text-[color:var(--cl-foreground)]'
                        : 'border-[var(--cl-border)] bg-white/[0.02] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]'
                    ].join(' ')}
                  >
                    {model}
                  </button>
                )
              })}
            </div>
          ) : null}
          <label className="flex min-w-0 items-center gap-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
            <span className="shrink-0 font-medium">Model</span>
            <select
              aria-label={`${label} model`}
              value={currentModel}
              disabled={modelsLocked}
              onChange={(event) =>
                args.patch({ providerModels: { ...settings.providerModels, [id]: event.target.value } })
              }
              className={'min-w-0 flex-1 ' + ctl + (modelsLocked ? ' opacity-60' : '')}
            >
              <option value="">Default</option>
              {options.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            {discovered && discovered.length > PROVIDERS[id].models.length ? (
              <span className="shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
                {options.length} live
              </span>
            ) : null}
          </label>
        </div>
      ) : null}

      {id === 'custom' ? (
        <CustomEndpointField
          value={settings.customBaseUrl}
          required={settings.provider === 'custom'}
          disabled={settings.managedKeys.includes('customBaseUrl')}
          patch={args.patch}
        />
      ) : null}
    </li>
  )
}

export function ApiKeyOne({
  settings,
  saveKey,
  clearKey,
  testKey,
  detectKey,
  patch,
  recoverEncryptedProfile,
  confirmRemove,
  onArmRemove,
  onCancelRemove,
  onActivate
}: {
  settings: PublicSettings
  saveKey: (provider: ProviderId, key: string) => Promise<void>
  clearKey: (provider: ProviderId) => Promise<void>
  testKey: (provider: ProviderId, key: string) => Promise<TestKeyResponse>
  detectKey?: (key: string) => Promise<DetectApiKeyResponse>
  patch: (p: Partial<PublicSettings>) => void
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  confirmRemove: ProviderId | null
  onArmRemove: (id: ProviderId) => void
  onCancelRemove: () => void
  /** When set, Use asks the parent. */
  onActivate?: (id: ProviderId) => void
}): JSX.Element {
  const provider = settings.provider
  const [draft, setDraft] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [discoveredModels, setDiscoveredModels] = useState<Partial<Record<ProviderId, string[]>>>({})
  const [advOpen, setAdvOpen] = useState(requiresUserBaseUrl(provider))
  useEffect(() => {
    if (requiresUserBaseUrl(provider)) setAdvOpen(true)
  }, [provider])
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null)
  const gen = useRef(0)
  const pasted = useRef<string | null>(null)
  const modelInputId = useId()
  const inputId = 'api-key-one'
  const saved = PROVIDER_IDS.filter(
    (id) => PROVIDERS[id].kind !== 'cli' && PROVIDERS[id].kind !== 'local' && !!settings.hasKeys[id]
  )

  const recordModels = (provider: ProviderId, models: string[] | undefined): void => {
    if (!models || models.length === 0) return
    setDiscoveredModels((prev) => ({ ...prev, [provider]: models }))
  }

  const nextTicket = (): number => {
    gen.current += 1
    return gen.current
  }

  const activateAfterSave = async (provider: ProviderId, ticket: number, url: string): Promise<void> => {
    if (gen.current !== ticket) return
    const allowed = settings.allowedProviders
    const locked = settings.managedKeys.includes('provider') || !!settings.modelPolicyCapabilities.askChat
    if (!locked && (!allowed || allowed.includes(provider))) {
      try {
        await patch(activationPatch(provider, url))
      } catch {
        // The key is already in the keystore. A failed switch must not look like a rejected key.
      }
    }
    if (gen.current !== ticket) return
    setDraft('')
    setPhase({ kind: 'works', provider })
  }

  const detectAndSave = async (
    secret: string,
    fallbackProviders: ProviderId[],
    ticket: number,
    resolver: (key: string) => Promise<DetectApiKeyResponse>
  ): Promise<void> => {
    if (gen.current !== ticket) return
    setRecoveryAvailable(false)
    setPhase({ kind: 'detecting' })
    let res: DetectApiKeyResponse
    try {
      res = await resolver(secret)
    } catch {
      if (gen.current !== ticket) return
      setPhase({
        kind: 'choice',
        providers: fallbackProviders,
        note: 'Could not verify this key automatically. Pick a provider below.'
      })
      return
    }
    if (gen.current !== ticket) return
    if (!res.ok || !res.provider) {
      const candidates = res.candidates && res.candidates.length > 0 ? res.candidates : fallbackProviders
      setPhase({
        kind: 'choice',
        providers: candidates,
        note: res.error || 'Could not verify this key automatically. Pick a provider below.'
      })
      return
    }
    if (settings.envKeys.includes(res.provider)) {
      setPhase({ kind: 'error', provider: res.provider, message: ENV_KEY })
      return
    }
    recordModels(res.provider, res.models)
    try {
      await saveKey(res.provider, secret)
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not save the key.'
      setPhase({ kind: 'error', provider: res.provider, message })
      setRecoveryAvailable(isProfileUnlockError(message))
      return
    }
    await activateAfterSave(res.provider, ticket, settings.customBaseUrl)
  }

  /** `url` is the own endpoint's address: passed in when the field below has just saved a new one. */
  const verifyAndSave = async (
    provider: ProviderId,
    secret: string,
    ticket: number,
    url: string = settings.customBaseUrl
  ): Promise<void> => {
    if (gen.current !== ticket) return
    if (settings.envKeys.includes(provider)) {
      setPhase({ kind: 'error', provider, message: ENV_KEY })
      return
    }
    setRecoveryAvailable(false)
    // The check goes to the person's own endpoint, so it needs the address first.
    if (provider === 'custom' && !endpointAddress(url)) {
      setPhase({ kind: 'address', note: 'Enter your endpoint address. The key is checked after that.' })
      return
    }
    setPhase({ kind: 'checking', provider })
    let res: TestKeyResponse
    try {
      res = await testKey(provider, secret)
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not verify this key.'
      setPhase({ kind: 'error', provider, message })
      setRecoveryAvailable(isProfileUnlockError(message))
      return
    }
    if (gen.current !== ticket) return
    if (!res.ok) {
      setPhase({ kind: 'error', provider, message: res.error || 'This key did not work.' })
      return
    }
    recordModels(provider, res.models)
    try {
      await saveKey(provider, secret)
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not save the key.'
      setPhase({ kind: 'error', provider, message })
      setRecoveryAvailable(isProfileUnlockError(message))
      return
    }
    await activateAfterSave(provider, ticket, url)
  }

  const onKeyChange = (value: string): void => {
    const cleaned = cleanKeyInput(value)
    const ticket = nextTicket()
    const allowed = settings.allowedProviders
    const verdict: KeyVerdict = classifyApiKey(cleaned, allowed)
    const id = verdict.kind === 'one' ? verdict.provider : null
    setDraft(cleaned)
    if (!cleaned) {
      setPhase({ kind: 'idle' })
      return
    }
    if (id && (!allowed || allowed.includes(id))) {
      if (settings.envKeys.includes(id)) {
        setPhase({ kind: 'error', provider: id, message: ENV_KEY })
        return
      }
      void verifyAndSave(id, cleaned, ticket)
      return
    }
    if (verdict.kind === 'choice') {
      const resolver =
        detectKey ??
        (typeof window !== 'undefined' && typeof window.toto?.detectApiKey === 'function'
          ? window.toto.detectApiKey
          : undefined)
      if (resolver) {
        void detectAndSave(cleaned, verdict.providers, ticket, resolver)
        return
      }
      setPhase({ kind: 'choice', providers: verdict.providers })
      return
    }
    if (verdict.kind === 'blocked') {
      setPhase({ kind: 'error', message: 'That provider is restricted by your organization.' })
      return
    }
    // An own endpoint may use a short key of any shape: offer it, and check nothing until it is chosen.
    if (verdict.kind === 'short' && (!allowed || allowed.includes('custom')) && /^\S{4,}$/.test(cleaned)) {
      const note = 'Paste a full API key. For a short key of your own endpoint, choose Custom below.'
      setPhase({ kind: 'choice', providers: ['custom'], note })
      return
    }
    setPhase({ kind: 'error', message: 'Paste a full API key.' })
  }

  const onSave = async (): Promise<void> => {
    const secret = cleanKeyInput(draft)
    if (!secret) {
      nextTicket()
      setPhase({ kind: 'error', message: 'Paste a key above to save it.' })
      return
    }
    onKeyChange(secret)
  }

  const recover = async (): Promise<void> => {
    setRecoveryBusy(true)
    setRecoveryMessage(null)
    try {
      const result = await recoverEncryptedProfile()
      if (!result.ok) {
        setRecoveryMessage(result.error || 'Could not create a new local profile.')
        return
      }
      setRecoveryAvailable(false)
      await onSave()
    } catch (error) {
      setRecoveryMessage(error instanceof Error ? error.message : 'Could not create a new local profile.')
    } finally {
      setRecoveryBusy(false)
    }
  }

  const onRemove = async (id: ProviderId): Promise<void> => {
    onCancelRemove()
    await clearKey(id)
    if (settings.provider !== id) return
    await patch({
      provider: pickReadyProvider(
        id,
        { ...settings.hasKeys, [id]: false },
        settings.cliConnected ?? {},
        settings.dustWorkspaceId,
        settings.providerModels,
        settings.allowedProviders
      )
    })
  }

  const askChatPolicy = settings.modelPolicyCapabilities.askChat
  const modelPolicyLocked = !!askChatPolicy
  const providerLocked = settings.managedKeys.includes('provider') || modelPolicyLocked
  const modelsLocked = modelPolicyLocked || settings.managedKeys.includes('providerModels')
  const def = PROVIDERS[provider]
  const showAdvanced = !NON_API_PROVIDERS.has(provider) && (saved.includes(provider) || provider === 'custom')

  const onUse = (id: ProviderId): void => {
    if (providerLocked) return
    const allowed = settings.allowedProviders
    if (allowed && !allowed.includes(id)) return
    if (onActivate) {
      onActivate(id)
      return
    }
    void patch(activationPatch(id, settings.customBaseUrl))
  }

  const onTest = async (id: ProviderId): Promise<void> => {
    const ticket = nextTicket()
    setPhase({ kind: 'checking', provider: id })
    try {
      const res = await testKey(id, '')
      if (gen.current !== ticket) return
      if (!res.ok) {
        setPhase({ kind: 'error', provider: id, message: res.error || 'This key did not work.' })
        return
      }
      recordModels(id, res.models)
      setPhase({ kind: 'works', provider: id })
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not verify this key.'
      setPhase({ kind: 'error', provider: id, message })
    }
  }

  const detected = phase.kind === 'checking' || phase.kind === 'works' || phase.kind === 'error' ? phase.provider : null
  const livePreview = draft.trim() ? classifyApiKey(draft, settings.allowedProviders) : null
  const previewProvider = !detected && livePreview?.kind === 'one' ? livePreview.provider : null
  const storage = apiKeyAreaCopy(
    apiKeyStorageNote(settings.hasEncryption, settings.masterKeyInKeychain),
    settings.hasEncryption
  )
  const activeModels = modelOptions(provider, settings.providerModels[provider] ?? '', discoveredModels[provider])

  return (
    <Section title="API keys" desc={storage.short} notice="privacy" icon={Lock}>
      <label htmlFor={inputId} className="mb-1.5 block text-[12px] font-medium text-[color:var(--cl-foreground)]">
        Paste any API key
      </label>
      <input
        id={inputId}
        type="password"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder="Paste any API key"
        aria-label="Paste any API key"
        value={draft}
        onChange={(event) => {
          const value = event.target.value
          if (pasted.current !== null && cleanKeyInput(value) === pasted.current) return
          pasted.current = null
          setDraft(value)
          nextTicket()
          setPhase({ kind: 'idle' })
        }}
        onPaste={(event) => {
          const raw = event.clipboardData?.getData('text') ?? ''
          const text = cleanKeyInput(raw)
          if (!text) return
          event.preventDefault?.()
          pasted.current = text
          onKeyChange(text)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void onSave()
        }}
        className={'w-full ' + ctl}
      />

      {previewProvider ? (
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--cl-primary)]/35 bg-[var(--cl-primary-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]">
          <ProviderMark id={previewProvider} />
          <span>Detected {PROVIDERS[previewProvider].label}</span>
        </div>
      ) : null}

      {detected ? (
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--cl-border)] bg-white/[0.04] px-2.5 py-0.5 text-[12px] text-[color:var(--cl-foreground)]">
          <ProviderMark id={detected} />
          <span>{PROVIDERS[detected].label}</span>
        </div>
      ) : null}

      <div role="status" aria-live="polite" className="mt-2 text-[12px]">
        {phase.kind === 'detecting' ? (
          <span className="inline-flex items-center gap-2 text-[color:var(--cl-muted-foreground)]">
            <InlineOrb kind="loading" />
            Auto-detecting provider…
          </span>
        ) : null}
        {phase.kind === 'checking' ? (
          <span className="inline-flex items-center gap-2 text-[color:var(--cl-muted-foreground)]">
            <InlineOrb kind="loading" />
            Checking {PROVIDERS[phase.provider].label}…
          </span>
        ) : null}
        {phase.kind === 'address' ? <span>{phase.note}</span> : null}
        {phase.kind === 'works' ? <span className="font-medium text-[color:var(--cl-success)]">Works ✓</span> : null}
        {phase.kind === 'error' ? (
          <span className="flex items-start gap-1.5 text-[color:var(--cl-destructive)]">
            <AlertCircle size={13} aria-hidden="true" />
            {phase.message}
          </span>
        ) : null}
      </div>

      {phase.kind === 'address' ||
      (phase.kind === 'error' && phase.provider === 'custom' && !settings.hasKeys.custom) ? (
        <div className="mt-2 flex">
          <CustomEndpointField
            value={endpointAddress(settings.customBaseUrl)}
            required
            disabled={settings.managedKeys.includes('customBaseUrl')}
            patch={patch}
            onSaved={(url) => {
              const secret = cleanKeyInput(draft)
              if (secret) void verifyAndSave('custom', secret, nextTicket(), url)
            }}
          />
        </div>
      ) : null}

      {phase.kind === 'choice' ? (
        <div className="mt-2 flex flex-col gap-2">
          {phase.note ? <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">{phase.note}</p> : null}
          <div role="group" aria-label="Which provider is this key for?" className="flex flex-wrap gap-1.5">
            {phase.providers.map((id) => (
              <button
                key={id}
                type="button"
                className={
                  'no-drag cl-focus inline-flex items-center gap-1.5 rounded-full border ' +
                  'border-[var(--cl-border)] bg-white/[0.03] px-2.5 py-1 text-[11px] ' +
                  'text-[color:var(--cl-foreground)] hover:border-[var(--cl-primary)] hover:bg-white/[0.06]'
                }
                onClick={() => void verifyAndSave(id, cleanKeyInput(draft), nextTicket())}
              >
                <ProviderMark id={id} />
                {PROVIDERS[id].label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {recoveryAvailable ? (
        <div
          className={
            'mt-2 flex flex-col gap-2 rounded-[10px] border border-[var(--cl-primary)]/35 ' +
            'bg-[var(--cl-primary-soft)]/40 p-3 text-[12px]'
          }
        >
          <div className="flex items-start gap-1.5">
            <ShieldCheck size={13} className="mt-0.5 shrink-0 text-[color:var(--color-accent-text)]" />
            <span>
              This install cannot unlock the existing encrypted profile. You can restore {PROFILE_CREDENTIAL_STORE}{' '}
              access and try again, or create a fresh local profile.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void recover()}
            disabled={recoveryBusy}
            className={
              'no-drag cl-focus inline-flex w-fit items-center gap-1.5 rounded-[8px] ' +
              'bg-[var(--cl-primary)] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50'
            }
          >
            {recoveryBusy ? <InlineOrb kind="loading" /> : <RotateCcw size={13} />}
            {recoveryBusy ? 'Creating new profile…' : 'Create new local profile & retry'}
          </button>
          {recoveryMessage ? (
            <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">{recoveryMessage}</div>
          ) : null}
        </div>
      ) : null}

      {storage.detail ? (
        <details className="mt-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
          <summary className="no-drag cl-focus w-fit cursor-pointer list-none text-[12px] text-[color:var(--color-accent-text)]">
            Learn more
          </summary>
          <p className="m-0 mt-1 max-w-[42rem] leading-relaxed">{storage.detail}</p>
        </details>
      ) : null}

      {saved.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2 border-t border-[var(--cl-border)] pt-3">
          {saved.map((id) =>
            savedKeyRow({
              id,
              settings,
              phase,
              discovered: discoveredModels[id],
              providerLocked,
              modelsLocked,
              confirmRemove,
              onUse,
              onTest,
              onRemove,
              onArmRemove,
              onCancelRemove,
              patch
            })
          )}
        </ul>
      ) : null}

      {showAdvanced ? (
        <div className="mt-3 border-t border-[var(--cl-border)] pt-2.5">
          <button
            type="button"
            onClick={() => setAdvOpen((open) => !open)}
            className="no-drag cl-focus flex items-center gap-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
          >
            <ChevronDown size={12} className={advOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
            Thinking &amp; advanced ({def.label})
          </button>
          {advOpen ? (
            <div className="mt-2.5 flex flex-col gap-2.5">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={modelInputId}
                  className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]"
                >
                  Base model · fast, cheap
                </label>
                <div className="flex items-center gap-2">
                  <LazyInput
                    id={modelInputId}
                    list={`m-${provider}`}
                    value={settings.providerModels[provider] ?? ''}
                    disabled={
                      provider === 'anthropic' || modelPolicyLocked || settings.managedKeys.includes('providerModels')
                    }
                    onCommit={(v) => patch({ providerModels: { ...settings.providerModels, [provider]: v } })}
                    placeholder={def.fastModel || 'base model id'}
                    className={[
                      'flex-1 min-w-0',
                      ctl,
                      provider === 'anthropic' || modelPolicyLocked || settings.managedKeys.includes('providerModels')
                        ? 'opacity-60'
                        : ''
                    ].join(' ')}
                  />
                  <ManagedChip keys={settings.managedKeys} k="providerModels" />
                  {modelPolicyLocked && <span className={managedChipCls}>Managed by the Operator portal</span>}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={`think-${provider}`}
                  className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]"
                >
                  Thinking model · hard, coding questions
                </label>
                <LazyInput
                  id={`think-${provider}`}
                  list={`m-${provider}`}
                  value={settings.providerModelsThinking[provider] ?? ''}
                  disabled={
                    provider === 'anthropic' ||
                    modelPolicyLocked ||
                    settings.managedKeys.includes('providerModelsThinking')
                  }
                  onCommit={(v) =>
                    patch({
                      providerModelsThinking: { ...settings.providerModelsThinking, [provider]: v }
                    })
                  }
                  placeholder={def.thinkModel || def.defaultModel || 'thinking model id'}
                  className={[
                    'w-full',
                    ctl,
                    provider === 'anthropic' ||
                    modelPolicyLocked ||
                    settings.managedKeys.includes('providerModelsThinking')
                      ? 'opacity-60'
                      : ''
                  ].join(' ')}
                />
              </div>
              {provider === 'anthropic' ? (
                <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  Locked: base always answers as Haiku, thinking as Sonnet, a cost guardrail. Hard questions use Sonnet
                  too, never a larger model.
                </p>
              ) : null}
              <datalist id={`m-${provider}`}>
                {activeModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <label className="flex items-center justify-between gap-3 px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">
                <span className="flex items-center gap-2">
                  Creativity · {settings.temperature.toFixed(1)}
                  <ManagedChip keys={settings.managedKeys} k="temperature" />
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={settings.temperature}
                  disabled={settings.managedKeys.includes('temperature')}
                  onChange={(e) => patch({ temperature: Number(e.target.value) })}
                  className={[
                    'no-drag accent-[var(--cl-primary)]',
                    settings.managedKeys.includes('temperature') ? 'opacity-60' : ''
                  ].join(' ')}
                />
              </label>
            </div>
          ) : null}
        </div>
      ) : null}
    </Section>
  )
}
