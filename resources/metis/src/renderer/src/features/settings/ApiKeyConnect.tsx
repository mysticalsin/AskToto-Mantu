import { useEffect, useId, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import {
  SAVE_KEY_MESSAGE,
  connectBlocked,
  decideConnect,
  decideCustomConnect,
  persistVerifiedKey,
  scrubKey,
  shouldApplyConnect
} from '@shared/provider-key-detect'
import { ctl } from '../../ui/ctl'
import { CustomEndpointField } from './CustomEndpointField'

const KEY_PROVIDERS = new Set<ProviderId>(['anthropic', 'openai', 'gemini'])

export function ApiKeyConnectView({
  notice,
  status,
  models,
  model,
  showModel,
  customBaseUrl,
  keyValue = '',
  busy = false,
  onKeyChange,
  onConnect,
  onModel,
  onCustomBaseUrl,
  onCustomConnect
}: {
  notice: string | null
  status: string | null
  models: readonly string[]
  model: string
  showModel: boolean
  customBaseUrl: string
  keyValue?: string
  busy?: boolean
  onKeyChange?: (value: string) => void
  onConnect?: () => void
  onModel?: (model: string) => void
  onCustomBaseUrl?: (url: string) => void
  onCustomConnect?: () => void
}): JSX.Element {
  const keyId = useId()
  const modelId = useId()
  const options = model && !models.includes(model) ? [model, ...models] : models
  const canConnect = keyValue.trim().length > 0 && !busy
  return (
    <section aria-label="API key" className="flex min-w-0 flex-col gap-2">
      {notice && <p className="text-[12px] text-[color:var(--cl-foreground)]">{notice}</p>}
      <label htmlFor={keyId} className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
        API key
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input
          id={keyId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={keyValue}
          disabled={busy}
          onChange={(e) => onKeyChange?.(e.target.value)}
          placeholder="Paste an Anthropic, OpenAI, or Gemini key"
          className={'min-w-0 flex-1 ' + ctl}
        />
        <button
          type="button"
          onClick={onConnect}
          disabled={!canConnect}
          className={
            'no-drag cl-focus rounded-[10px] bg-[var(--cl-primary)] px-4 py-2.5 text-[13px] ' +
            'font-medium text-white disabled:opacity-50'
          }
        >
          {busy ? 'Checking…' : 'Connect'}
        </button>
      </div>
      <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Stored encrypted on this device. Sent only to the provider Métis detects.
      </p>
      {status && (
        <p role="status" aria-live="polite" className="text-[12px] text-[color:var(--cl-foreground)]">
          {status}
        </p>
      )}
      {showModel && (
        <label htmlFor={modelId} className="flex flex-col gap-1 text-[12px] text-[color:var(--cl-foreground)]">
          Model
          <select
            id={modelId}
            aria-label="Model"
            value={model}
            onChange={(e) => onModel?.(e.target.value)}
            className={ctl}
          >
            {options.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      )}
      <details className="text-[12px] text-[color:var(--cl-muted-foreground)]">
        <summary className="cursor-pointer">Advanced</summary>
        <div className="mt-2 flex flex-col gap-2">
          <CustomEndpointField
            value={customBaseUrl}
            required={false}
            disabled={!onCustomBaseUrl}
            patch={(p) => onCustomBaseUrl?.(p.customBaseUrl ?? '')}
          />
          <button
            type="button"
            onClick={onCustomConnect}
            disabled={!canConnect}
            className="no-drag cl-focus w-fit rounded-[8px] border border-[var(--cl-input)] px-3 py-1.5 text-[12px]"
          >
            Use this endpoint
          </button>
          <p>Custom OpenAI-compatible endpoint. The key above is sent only to that URL.</p>
        </div>
      </details>
    </section>
  )
}

export function ApiKeyConnect({
  settings,
  patch,
  saveKey
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  saveKey: (provider: ProviderId, key: string) => Promise<void>
}): JSX.Element {
  const [key, setKey] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const inFlight = useRef(false)
  const provider = settings.provider
  const showModel = KEY_PROVIDERS.has(provider)
  const detected = showModel ? PROVIDERS[provider].label : null
  const connected = detected && settings.hasKeys[provider] ? `Connected to ${detected}` : null

  useEffect(() => {
    let cancel = false
    void window.toto.removedProviderNotice().then(
      (text) => {
        if (!cancel && text) setNotice(text)
      },
      () => {
        if (!cancel) setNotice(null)
      }
    )
    return () => {
      cancel = true
    }
  }, [])

  const connect = (run: (started: number) => Promise<void>): void => {
    if (inFlight.current) return
    inFlight.current = true
    const started = ++generation.current
    setBusy(true)
    void run(started).finally(() => {
      inFlight.current = false
      if (shouldApplyConnect(started, generation.current)) setBusy(false)
    })
  }

  return (
    <ApiKeyConnectView
      notice={notice}
      status={status ?? connected}
      models={showModel ? PROVIDERS[provider].models : []}
      model={showModel ? settings.providerModels[provider] || PROVIDERS[provider].defaultModel : ''}
      showModel={showModel}
      customBaseUrl={settings.customBaseUrl}
      keyValue={key}
      busy={busy}
      onKeyChange={setKey}
      onConnect={() =>
        connect(async (started) => {
          const trimmed = key.trim()
          const decision = decideConnect(trimmed, settings.allowedProviders)
          if (decision.action === 'reject') {
            setStatus(decision.message)
            return
          }
          const blocked = connectBlocked(
            decision.providerId,
            settings.provider,
            settings.managedKeys,
            !!settings.modelPolicyCapabilities.askChat
          )
          if (blocked) {
            setStatus(blocked)
            return
          }
          try {
            const result = await window.toto.verifyProviderKey(trimmed)
            const saved = await persistVerifiedKey(started, generation.current, trimmed, result, (id, secret) =>
              saveKey(id, secret)
            )
            if (saved.state !== 'saved') {
              if (saved.state === 'error') setStatus(saved.message)
              return
            }
            const existing = (settings.providerModels[saved.providerId] || '').trim()
            patch({
              provider: saved.providerId,
              providerModels: existing
                ? settings.providerModels
                : { ...settings.providerModels, [saved.providerId]: saved.model }
            })
            setStatus(saved.message)
            setKey('')
          } catch (err) {
            if (!shouldApplyConnect(started, generation.current)) return
            const raw = err instanceof Error ? err.message : ''
            setStatus(scrubKey(raw, trimmed).trim() || SAVE_KEY_MESSAGE)
          }
        })
      }
      onModel={(model) => patch({ providerModels: { ...settings.providerModels, [provider]: model } })}
      onCustomBaseUrl={(url) => patch({ customBaseUrl: url })}
      onCustomConnect={() =>
        connect(async (started) => {
          const custom = decideCustomConnect(key, settings.customBaseUrl, settings.allowedProviders)
          if (custom.action === 'reject') {
            setStatus(custom.message)
            return
          }
          const blocked = connectBlocked(
            'custom',
            settings.provider,
            settings.managedKeys,
            !!settings.modelPolicyCapabilities.askChat
          )
          if (blocked) {
            setStatus(blocked)
            return
          }
          try {
            await saveKey('custom', custom.key)
            if (!shouldApplyConnect(started, generation.current)) return
            patch({ provider: 'custom' })
            setStatus('Connected to Custom · OpenAI-compatible')
            setKey('')
          } catch (err) {
            if (!shouldApplyConnect(started, generation.current)) return
            const raw = err instanceof Error ? err.message : ''
            setStatus(scrubKey(raw, custom.key).trim() || SAVE_KEY_MESSAGE)
          }
        })
      }
    />
  )
}
