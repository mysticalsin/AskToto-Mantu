import { useRef, useState } from 'react'
import { AlertCircle, Check, Lock, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import type { ProfileRecoveryResult, PublicSettings, TestKeyResponse } from '@shared/ipc'
import { classifyApiKey, type KeyVerdict } from '@shared/api-key-shape'
import { PROVIDERS, PROVIDER_IDS, type ProviderId } from '@shared/providers'
import { InlineOrb } from '../../components/AgentStatus'
import { ctl } from '../../ui/ctl'
import { Section } from '../../ui/Section'
import { apiKeyAreaCopy, apiKeyStorageNote, isProfileUnlockError, PROFILE_CREDENTIAL_STORE } from './credential-store'
import { CustomEndpointField } from './CustomEndpointField'
import { pickReadyProvider } from './provider-readiness'

const MARK: Partial<Record<ProviderId, string>> = {
  anthropic: 'var(--color-provider-anthropic)',
  openai: 'var(--color-provider-openai)',
  nvidia: 'var(--color-provider-nvidia)',
  deepseek: 'var(--color-provider-deepseek)',
  qwen: 'var(--color-provider-qwen)',
  minimax: 'var(--color-provider-minimax)',
  kimi: 'var(--color-provider-kimi)',
  openrouter: 'var(--color-provider-openrouter)',
  groq: 'var(--color-provider-groq)',
  mistral: 'var(--color-provider-mistral)',
  grok: 'var(--color-provider-grok)',
  dust: 'var(--color-provider-dust)',
  gemini: 'var(--color-provider-gemini)',
  cloudflare: 'var(--color-provider-cloudflare)',
  custom: 'var(--color-provider-custom)'
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'checking'; provider: ProviderId }
  | { kind: 'works'; provider: ProviderId }
  | { kind: 'choice'; providers: ProviderId[] }
  | { kind: 'error'; message: string; provider?: ProviderId }

const ENV_KEY = 'This provider’s key is set in the environment. Remove it there before pasting one here.'
const CUSTOM_ENDPOINT_PLACEHOLDER = 'https://your-endpoint/v1'

/** Custom is rejected unless customBaseUrl is already https. Seed the placeholder in that case only. */
function activationPatch(provider: ProviderId, customBaseUrl: string): Partial<PublicSettings> {
  if (provider === 'custom' && !/^https:\/\//i.test(customBaseUrl)) {
    return { provider, customBaseUrl: CUSTOM_ENDPOINT_PLACEHOLDER }
  }
  return { provider }
}

function ProviderMark({ id }: { id: ProviderId }): JSX.Element {
  const letter = PROVIDERS[id].label.replace(/[^A-Za-z]/g, '').slice(0, 1) || '?'
  return (
    <span
      aria-hidden="true"
      className={
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ' +
        'text-[11px] font-semibold text-white'
      }
      style={{ background: MARK[id] ?? 'var(--cl-primary)' }}
    >
      {letter}
    </span>
  )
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

/** Anthropic's models are a cost guardrail, not a choice. Empty model lists have nothing to pick. */
function choosesModel(id: ProviderId): boolean {
  return id !== 'anthropic' && PROVIDERS[id].models.length > 0
}

function modelOptions(id: ProviderId, current: string): string[] {
  const known = PROVIDERS[id].models
  if (current && !known.includes(current)) return [current, ...known]
  return [...known]
}

const rowBtn = [
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-border)]',
  'px-2 py-1 text-[11px] text-[color:var(--cl-foreground)]'
].join(' ')

function savedKeyRow(args: {
  id: ProviderId
  settings: PublicSettings
  phase: Phase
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
  const { id, settings, phase, providerLocked, modelsLocked, confirmRemove } = args
  const label = PROVIDERS[id].label
  const fromEnv = settings.envKeys.includes(id)
  const allowed = !settings.allowedProviders || settings.allowedProviders.includes(id)
  const active = settings.provider === id
  const currentModel = settings.providerModels[id] ?? ''
  const showMenu = choosesModel(id)
  return (
    <li key={id} data-provider={id} className="flex min-w-0 flex-col gap-1.5 text-[12px]">
      <div className="flex min-w-0 items-center gap-2">
        <ProviderMark id={id} />
        <span className="min-w-0 flex-1 truncate text-[color:var(--cl-foreground)]">{label}</span>
        <span className="shrink-0 text-[color:var(--cl-muted-foreground)]">{shownTail(settings.keyTails?.[id])}</span>
        <span className="shrink-0 text-[color:var(--cl-muted-foreground)]">
          {fromEnv ? 'Environment' : rowStatus(id, phase, settings.unhealthyProviders)}
        </span>
        {active ? (
          <span className="shrink-0 text-[11px] font-medium text-[color:var(--cl-primary)]">In use</span>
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
          disabled={phase.kind === 'checking'}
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
                'px-2 py-1 text-[11px] text-[color:var(--cl-destructive)]'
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
              'p-1.5 text-[color:var(--cl-destructive)]'
            }
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}
        {phase.kind === 'works' && phase.provider === id ? <Check size={13} aria-hidden="true" /> : null}
      </div>
      {phase.kind === 'error' && phase.provider === id ? (
        <p role="alert" className="m-0 text-[11px] text-[color:var(--cl-destructive)]">
          {phase.message}
        </p>
      ) : null}
      {showMenu ? (
        <label className="flex min-w-0 items-center gap-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
          Model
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
            {modelOptions(id, currentModel).map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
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
  patch: (p: Partial<PublicSettings>) => void
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  confirmRemove: ProviderId | null
  onArmRemove: (id: ProviderId) => void
  onCancelRemove: () => void
  /** When set, Use asks the parent. Cloudflare login stays on that path. */
  onActivate?: (id: ProviderId) => void
}): JSX.Element {
  const [draft, setDraft] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null)
  const gen = useRef(0)
  const pasted = useRef<string | null>(null)
  const inputId = 'api-key-one'
  const saved = PROVIDER_IDS.filter(
    (id) => PROVIDERS[id].kind !== 'cli' && PROVIDERS[id].kind !== 'local' && !!settings.hasKeys[id]
  )

  const nextTicket = (): number => {
    gen.current += 1
    return gen.current
  }

  const verifyAndSave = async (provider: ProviderId, secret: string, ticket: number): Promise<void> => {
    if (gen.current !== ticket) return
    if (settings.envKeys.includes(provider)) {
      setPhase({ kind: 'error', provider, message: ENV_KEY })
      return
    }
    setRecoveryAvailable(false)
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
    try {
      await saveKey(provider, secret)
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not save the key.'
      setPhase({ kind: 'error', provider, message })
      setRecoveryAvailable(isProfileUnlockError(message))
      return
    }
    if (gen.current !== ticket) return
    const allowed = settings.allowedProviders
    const locked = settings.managedKeys.includes('provider') || !!settings.modelPolicyCapabilities.askChat
    if (!locked && (!allowed || allowed.includes(provider))) {
      try {
        await patch(activationPatch(provider, settings.customBaseUrl))
      } catch {
        // The key is already in the keystore. A failed switch must not look like a rejected key.
      }
    }
    if (gen.current !== ticket) return
    setDraft('')
    setPhase({ kind: 'works', provider })
  }

  const onKeyChange = (value: string): void => {
    const ticket = nextTicket()
    const allowed = settings.allowedProviders
    const verdict: KeyVerdict = classifyApiKey(value, allowed)
    const id = verdict.kind === 'one' ? verdict.provider : null
    setDraft(value)
    if (!value.trim()) {
      setPhase({ kind: 'idle' })
      return
    }
    if (id && (!allowed || allowed.includes(id))) {
      if (settings.envKeys.includes(id)) {
        setPhase({ kind: 'error', provider: id, message: ENV_KEY })
        return
      }
      void verifyAndSave(id, value.trim(), ticket)
      return
    }
    if (verdict.kind === 'choice') {
      setPhase({ kind: 'choice', providers: verdict.providers })
      return
    }
    if (verdict.kind === 'blocked') {
      setPhase({ kind: 'error', message: 'That provider is restricted by your organization.' })
      return
    }
    setPhase({ kind: 'error', message: 'Paste a full API key.' })
  }

  const onSave = async (): Promise<void> => {
    const secret = draft.trim()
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

  const providerLocked = settings.managedKeys.includes('provider') || !!settings.modelPolicyCapabilities.askChat
  const modelsLocked = !!settings.modelPolicyCapabilities.askChat || settings.managedKeys.includes('providerModels')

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
      setPhase({ kind: 'works', provider: id })
    } catch (error) {
      if (gen.current !== ticket) return
      const message = error instanceof Error ? error.message : 'Could not verify this key.'
      setPhase({ kind: 'error', provider: id, message })
    }
  }

  const detected = phase.kind === 'checking' || phase.kind === 'works' || phase.kind === 'error' ? phase.provider : null
  const storage = apiKeyAreaCopy(
    apiKeyStorageNote(settings.hasEncryption, settings.masterKeyInKeychain),
    settings.hasEncryption
  )

  return (
    <Section title="API keys" desc={storage.short} notice="privacy" icon={Lock}>
      <label htmlFor={inputId} className="mb-1 block text-[12px] font-medium text-[color:var(--cl-foreground)]">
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
          if (pasted.current !== null && value.trim() === pasted.current.trim()) return
          pasted.current = null
          setDraft(value)
          nextTicket()
          setPhase({ kind: 'idle' })
        }}
        onPaste={(event) => {
          const text = event.clipboardData?.getData('text') ?? ''
          if (!text.trim()) return
          pasted.current = text
          onKeyChange(text)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void onSave()
        }}
        className={'w-full ' + ctl}
      />
      {detected && (
        <div className="mt-2 flex items-center gap-1.5 text-[12px] text-[color:var(--cl-foreground)]">
          <ProviderMark id={detected} />
          <span>{PROVIDERS[detected].label}</span>
        </div>
      )}
      <div role="status" aria-live="polite" className="mt-2 text-[12px]">
        {phase.kind === 'checking' && (
          <span className="text-[color:var(--cl-muted-foreground)]">Checking {PROVIDERS[phase.provider].label}…</span>
        )}
        {phase.kind === 'works' && <span className="text-[color:var(--cl-success)]">Works ✓</span>}
        {phase.kind === 'error' && (
          <span className="flex items-start gap-1.5 text-[color:var(--cl-destructive)]">
            <AlertCircle size={13} aria-hidden="true" />
            {phase.message}
          </span>
        )}
      </div>
      {phase.kind === 'choice' && (
        <div role="group" aria-label="Which provider is this key for?" className="mt-2 flex flex-wrap gap-1.5">
          {phase.providers.map((id) => (
            <button
              key={id}
              type="button"
              className={
                'no-drag cl-focus inline-flex items-center gap-1 rounded-full border ' +
                'border-[var(--cl-border)] bg-white/[0.03] px-2 py-1 text-[11px] ' +
                'text-[color:var(--cl-foreground)] hover:bg-white/[0.06]'
              }
              onClick={() => void verifyAndSave(id, draft.trim(), nextTicket())}
            >
              <ProviderMark id={id} />
              {PROVIDERS[id].label}
            </button>
          ))}
        </div>
      )}
      {recoveryAvailable && (
        <div
          className={
            'mt-2 flex flex-col gap-2 rounded-[10px] border border-[var(--cl-primary)]/35 ' +
            'bg-[var(--cl-primary-soft)]/40 p-3 text-[12px]'
          }
        >
          <div className="flex items-start gap-1.5">
            <ShieldCheck size={13} className="mt-0.5 shrink-0 text-[color:var(--cl-primary)]" />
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
          {recoveryMessage && (
            <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">{recoveryMessage}</div>
          )}
        </div>
      )}
      {storage.detail ? (
        <details className="mt-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
          <summary className="no-drag cl-focus w-fit cursor-pointer list-none text-[12px] text-[color:var(--cl-primary)]">
            Learn more
          </summary>
          <p className="m-0 mt-1 max-w-[42rem] leading-relaxed">{storage.detail}</p>
        </details>
      ) : null}
      {saved.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5 border-t border-[var(--cl-border)] pt-3">
          {saved.map((id) =>
            savedKeyRow({
              id,
              settings,
              phase,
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
      )}
    </Section>
  )
}
