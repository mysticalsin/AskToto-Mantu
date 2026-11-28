import { useEffect, useId, useRef, useState } from 'react'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Cpu,
  ExternalLink,
  Key,
  Link2,
  Lightbulb,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import type { ProfileRecoveryResult, PublicSettings, TestKeyResponse } from '@shared/ipc'
import {
  PROVIDERS,
  PROVIDER_IDS,
  applyInteractiveGuardrail,
  detectProvider,
  isDustReady,
  requiresUserBaseUrl,
  resolveModelTier,
  type ProviderId
} from '@shared/providers'
import { InlineOrb } from '../../components/AgentStatus'
import { ctl } from '../../ui/ctl'
import { LazyInput } from '../../ui/LazyText'
import { ManagedChip, managedChipCls } from '../../ui/ManagedChip'
import { ExpandableSection, Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { CLI_PROVIDER_IDS, type CliProviderId } from '@shared/ask-routing'
import { AiConnectCard } from '../../components/AiConnectCard'
import { CloudflareConnectError, useCloudflareConnect } from './CloudflareConnect'
import { CustomEndpointField } from './CustomEndpointField'
import { CodingLevelSetting } from './CodingLevelSetting'
import { DustSetup } from './DustSetup'
import { PROFILE_CREDENTIAL_STORE, apiKeyStorageNote, isProfileUnlockError } from './credential-store'
import { prettyModel, providerLimitLabel } from './ai-section-labels'
import { effectiveProviderPriority, pickReadyProvider } from './provider-readiness'
import { AskSourceNote } from './AskSourceNote'

// Providers excluded from generic provider tiles because they have dedicated setup cards.
// The retired on-device provider is also excluded wherever `selectable`/`keyEntrySection` is computed.
const CLI_PROVIDERS = new Set<ProviderId>(['dust', 'claude-cli', 'codex-cli', 'gemini-cli'])
/** These nine are not a menu. A pasted key selects one of them. */
const AUTO_DETECTED_PROVIDERS = new Set<ProviderId>([
  'nvidia',
  'deepseek',
  'qwen',
  'minimax',
  'kimi',
  'openrouter',
  'groq',
  'mistral',
  'grok'
])

/** API tiles without a stored key still need one. Cloudflare signs in through the browser instead. */
export function providerTileNeedsKey(id: ProviderId, hasKey: boolean): boolean {
  return !hasKey && id !== 'cloudflare'
}

/** Cloudflare is not a key tile. Until an account is connected, the tile does not say the company already has one. */
export function cloudflareTileStatus(connected: boolean): string | null {
  return connected ? null : 'Not connected'
}

/** A tile that still needs a key must not switch the provider. The key field detects it. */
export function providerTileDisabled(locked: boolean, id: ProviderId, hasKey: boolean): boolean {
  return locked || providerTileNeedsKey(id, hasKey)
}

/** Drives the small "Best pick" badge on a provider tile. */
function recommendedProvider(settings: PublicSettings): ProviderId {
  if (settings.hasKeys['anthropic']) return 'anthropic'
  if (isDustReady(settings.hasKeys, settings.dustWorkspaceId, settings.providerModels)) return 'dust'
  // Exclude saved-but-unready Dust so it cannot fall through as "ready".
  const ready = PROVIDER_IDS.find(
    (p) => p !== 'dust' && (PROVIDERS[p].kind === 'cli' ? !!settings.cliConnected?.[p] : !!settings.hasKeys[p])
  )
  return ready ?? 'anthropic'
}

/** One selectable provider tile shared by both provider grids. */
function ProviderTile({
  id,
  active,
  recommended,
  hasKey,
  locked,
  cloudflareConnected = false,
  onSelect
}: {
  id: ProviderId
  active: boolean
  recommended: boolean
  hasKey: boolean
  locked: boolean
  cloudflareConnected?: boolean
  onSelect: () => void
}): JSX.Element {
  const held = providerTileDisabled(locked, id, hasKey)
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={held}
      onClick={() => {
        if (held) return
        onSelect()
      }}
      className={[
        'no-drag cl-focus flex min-w-0 w-full flex-col items-start gap-0.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors',
        active
          ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]'
          : 'border-[var(--cl-border)] bg-white/[0.02] hover:bg-white/[0.05]',
        held ? 'opacity-60 cursor-not-allowed' : ''
      ].join(' ')}
    >
      <span className="flex w-full items-center justify-between gap-1.5">
        <span className="truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">
          {PROVIDERS[id].label}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {recommended && (
            <span className="rounded-full bg-[var(--cl-primary-soft)] px-1.5 py-0 text-[11px] font-medium text-[color:var(--cl-primary)]">
              Best pick
            </span>
          )}
          {hasKey && <Check size={14} className="shrink-0 text-[color:var(--cl-success)]" />}
          {providerTileNeedsKey(id, hasKey) && (
            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">Needs a key</span>
          )}
          {id === 'cloudflare' && cloudflareTileStatus(cloudflareConnected) && (
            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              {cloudflareTileStatus(cloudflareConnected)}
            </span>
          )}
        </span>
      </span>
      <span className="w-full min-w-0 break-words text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {PROVIDERS[id].blurb}
      </span>
    </button>
  )
}

/** Friendly hint for an auto-detected or ambiguous pasted key. Exported for a focused test. */
export function detectHint(
  value: string,
  current: ProviderId,
  allowed: string[] | null
): { kind: 'ok' | 'tip'; text: string } | null {
  const v = value.trim()
  if (!v) return null
  const id = detectProvider(v)
  if (id) {
    // Only promise an auto-switch when one will actually happen.
    if (id === current || CLI_PROVIDERS.has(id)) return { kind: 'ok', text: `Detected ${PROVIDERS[id].label}.` }
    // Do not claim "Selected automatically" when the org allowlist blocks the switch.
    if (allowed && !allowed.includes(id))
      return { kind: 'tip', text: `Detected ${PROVIDERS[id].label}, restricted by your organization.` }
    return { kind: 'ok', text: `Detected ${PROVIDERS[id].label}. Selected automatically.` }
  }
  if (/^sk-/.test(v)) {
    return {
      kind: 'tip',
      text: 'This key shape is shared by several providers, so it was not selected automatically.'
    }
  }
  return null
}

/** Why a pasted key was not saved. A bare sk- is shared. Anything else is simply not a key Métis knows. */
export function unrecognizedKeyNote(value: string): string {
  if (/^sk-/.test(value.trim())) {
    return 'This key shape is shared by several providers, so it was not saved.'
  }
  return 'This does not look like a key Métis recognizes, so it was not saved.'
}

export function AiSection({
  settings,
  patch,
  saveKey,
  recoverEncryptedProfile,
  clearKey,
  testKey
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  saveKey: (provider: ProviderId, k: string) => Promise<void>
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  clearKey: (provider: ProviderId) => Promise<void>
  testKey: (provider: ProviderId, k: string) => Promise<TestKeyResponse>
}): JSX.Element {
  const provider = settings.provider
  const def = PROVIDERS[provider]
  const [key, setKey] = useState('')
  const [detectedKey, setDetectedKey] = useState('')
  const [detectNote, setDetectNote] = useState<string | null>(null)
  const focusApiKey = (): void => {
    const field = document.getElementById('settings-api-key')
    field?.scrollIntoView({ block: 'nearest' })
    if (field instanceof HTMLInputElement) field.focus()
  }
  const [saved, setSaved] = useState(false)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null)
  const [test, setTest] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; message?: string }>({
    status: 'idle'
  })
  // Custom/Cloudflare need the Advanced base URL field visible when active.
  const [adv, setAdv] = useState(requiresUserBaseUrl(provider))
  useEffect(() => {
    if (requiresUserBaseUrl(provider)) setAdv(true)
  }, [provider])
  // Reset on provider changes so a confirm armed on one tile cannot affect another.
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  useEffect(() => {
    setConfirmRemove(false)
    setRestoreMsg(null)
  }, [provider])
  const skipClearRef = useRef(false) // don't wipe a freshly-pasted key when detection switches provider
  // Latest `provider` value, readable from inside onSave/onTest's async continuations — those closures
  // capture the provider a save/test was started for, then compare against this ref once the awaited
  // call resolves so a mid-flight provider switch can't attribute a stale result to the wrong tile.
  const providerRef = useRef(provider)
  providerRef.current = provider
  const baseModelName = resolveModelTier(provider, settings.providerModels, settings.providerModelsThinking, 'base')
  // Only used by the Auto caption below, to name the real middle tier (routeTier's 'think' bucket —
  // "heavy" but not "hard" prompts) instead of silently collapsing it into the base/deep story.
  const thinkModelName = resolveModelTier(provider, settings.providerModels, settings.providerModelsThinking, 'think')
  // The real ask flow (main/index.ts) always runs the resolved model through applyInteractiveGuardrail
  // before calling the provider — e.g. claude-cli is pinned to Sonnet for every tier. The caption must
  // show that same guarded result, not the raw tier, or it names a model that never actually answers.
  const guardedBaseModelName = applyInteractiveGuardrail(provider, 'base', baseModelName)
  const deepModelName = resolveModelTier(
    provider,
    settings.providerModels,
    settings.providerModelsThinking,
    'deep',
    settings.providerModelsDeep
  )
  const guardedDeepModelName = applyInteractiveGuardrail(provider, 'deep', deepModelName)
  const guardedThinkModelName = applyInteractiveGuardrail(provider, 'think', thinkModelName)
  const keyInputId = useId()
  const modelInputId = useId()
  const locked = settings.managedKeys.includes('provider')
  // M2-0412: the fleet model policy's effective askChat provider/model is computed in main from the
  // verified Operator policy. While present, local provider/model choices are informational only.
  const askChatPolicy = settings.modelPolicyCapabilities.askChat
  const modelPolicyLocked = !!askChatPolicy
  const providerLocked = locked || modelPolicyLocked
  const saveDetectedKey = async (): Promise<void> => {
    const trimmed = detectedKey.trim()
    const id = detectProvider(trimmed)
    if (!id || !AUTO_DETECTED_PROVIDERS.has(id)) {
      setDetectNote(id ? `${PROVIDERS[id].label} has its own setup above.` : unrecognizedKeyNote(trimmed))
      return
    }
    const allowed = settings.allowedProviders
    if (allowed && !allowed.includes(id)) {
      setDetectNote('Your organization does not allow that provider.')
      return
    }
    await saveKey(id, trimmed)
    patch({ provider: id })
    setDetectedKey('')
    setDetectNote(`${PROVIDERS[id].label} is selected.`)
  }

  useEffect(() => {
    if (skipClearRef.current) {
      skipClearRef.current = false
      return
    }
    setKey('')
    setTest({ status: 'idle' })
  }, [provider])

  // Custom/Cloudflare have nothing to configure without a base URL, and that field lives inside the
  // collapsed Advanced section — without this, picking one shows an empty card until a failed Save
  // surfaces the requirement. Auto-open Advanced so the base-URL field is visible the moment it matters.
  useEffect(() => {
    if (requiresUserBaseUrl(provider)) setAdv(true)
  }, [provider])

  // Auto-detect provider from the key as the user pastes/types.
  const onKeyChange = (value: string): void => {
    setKey(value)
    setTest({ status: 'idle' })
    if (providerLocked) return
    const id = detectProvider(value)
    // MQA-095: honour the same org allowlist the tile grid and the Anthropic row enforce below. Without
    // it, pasting a key whose prefix belongs to a blocked vendor silently activates that vendor, and
    // every later ask is rejected from a state no tile in this panel represents.
    const allowed = settings.allowedProviders
    if (id && id !== provider && !CLI_PROVIDERS.has(id) && (!allowed || allowed.includes(id))) {
      skipClearRef.current = true // keep the key we just captured across the provider switch
      patch({ provider: id })
    }
  }

  const onSave = async (): Promise<void> => {
    const trimmed = key.trim()
    // Capture which provider this save/test run is for — the user can switch provider tiles while the
    // awaits below are in flight, and a stale resolve must never paint its result on the new tile.
    const testedProvider = provider
    if (!trimmed) {
      // Empty input must never delete the stored key; removal is the trash-can (onRemove) button only.
      setTest({ status: 'error', message: 'Paste a key above to save it.' })
      return
    }
    try {
      await saveKey(provider, trimmed)
    } catch (e) {
      // e.g. OS encryption unavailable — store.setApiKey throws; don't fail silently.
      const message = e instanceof Error ? e.message : 'Could not save the key.'
      if (providerRef.current === testedProvider) {
        setTest({ status: 'error', message })
        setRecoveryAvailable(isProfileUnlockError(message))
      }
      return
    }
    if (providerRef.current !== testedProvider) return // switched away mid-save; key still saved, just no stale UI update
    setRecoveryAvailable(false)
    setRecoveryMessage(null)
    setSaved(true)
    setTimeout(() => setSaved(false), 1600)
    // Auto-verify the key right after saving so the user immediately sees whether it actually works —
    // no separate "Test" click. The ✓/✗ status renders below.
    setTest({ status: 'loading' })
    try {
      const res = await testKey(provider, trimmed)
      if (providerRef.current !== testedProvider) return
      if (res.ok) setTest({ status: 'ok', message: 'Key is valid and working.' })
      else setTest({ status: 'error', message: res.error || 'Saved, but the key did not work. Check it and re-save.' })
    } catch (e) {
      if (providerRef.current === testedProvider) {
        setTest({ status: 'error', message: e instanceof Error ? e.message : 'Saved, but could not verify the key.' })
      }
      return
    }
    setKey('')
  }

  const recoverProfileAndRetry = async (): Promise<void> => {
    setRecoveryBusy(true)
    setRecoveryMessage(null)
    try {
      const result = await recoverEncryptedProfile()
      if (!result.ok) {
        setRecoveryMessage(
          result.canceled
            ? 'Recovery canceled. Your encrypted profile was not changed.'
            : result.error || 'Could not create a new local profile.'
        )
        return
      }
      setRecoveryAvailable(false)
      setTest({ status: 'idle' })
      await onSave()
    } catch (e) {
      setRecoveryMessage(e instanceof Error ? e.message : 'Could not create a new local profile.')
    } finally {
      setRecoveryBusy(false)
    }
  }

  const onTest = async (): Promise<void> => {
    const trimmed = key.trim()
    const testedProvider = provider // see onSave — guards against a stale resolve after a provider switch
    // MQA-060: an empty box means "test the key I already saved" (main falls back to the stored key). Only
    // block when there is neither a pasted key NOR a saved one — otherwise the Test button was a dead end
    // for the exact case it exists for: checking whether the key already in use still works.
    if (!trimmed && !settings.hasKeys[provider]) {
      setTest({ status: 'error', message: 'Paste a key above, or save one first, to test it.' })
      return
    }
    setTest({ status: 'loading' })
    const res = await testKey(provider, trimmed)
    if (providerRef.current !== testedProvider) return
    if (res.ok) setTest({ status: 'ok', message: 'Key is valid.' })
    else setTest({ status: 'error', message: res.error || 'Key test failed.' })
  }

  const onRemove = async (): Promise<void> => {
    await clearKey(provider)
    setKey('')
    setTest({ status: 'idle' })
    // Removed the active provider's key — fall back to one that can still answer.
    await patch({
      provider: pickReadyProvider(
        provider,
        settings.hasKeys,
        settings.cliConnected ?? {},
        settings.dustWorkspaceId,
        settings.providerModels,
        settings.allowedProviders
      )
    })
  }

  // MQA-261: the key this build shipped with, put back. Offered only when the bundle exists AND no key
  // is stored — restoring over a key the user chose would be the overwrite the seed marker exists to stop.
  const canRestoreEmbedded =
    provider === 'cloudflare' && settings.embeddedCloudflareKeyAvailable && !settings.hasKeys.cloudflare
  const onRestoreEmbedded = async (): Promise<void> => {
    setRestoreMsg(null)
    const res = await window.toto.restoreEmbeddedCloudflareKey()
    if (!res.ok) {
      setRestoreMsg(res.error || 'Could not restore the key that shipped with this build.')
      return
    }
    setRestoreMsg('Restored. Cloudflare is ready again.')
    setTest({ status: 'idle' })
    await patch({ provider: 'cloudflare' })
  }

  const hint = detectHint(key, provider, settings.allowedProviders)
  // Dust and the installed CLIs have their own cards. Anthropic has its own card. The nine pasted-key
  // providers stay off this grid and are selected by the API key field. Gemini stays visible with the
  // other named providers. The retired on-device provider is never offered.
  const orgAllowed = settings.allowedProviders
  const selectable = PROVIDER_IDS.filter(
    (id) =>
      !CLI_PROVIDERS.has(id) &&
      id !== 'anthropic' &&
      PROVIDERS[id].kind !== 'local' &&
      (!orgAllowed || orgAllowed.includes(id))
  )
  const tileProviders = selectable.filter((id) => !AUTO_DETECTED_PROVIDERS.has(id))
  const anthropicAllowed = !orgAllowed || orgAllowed.includes('anthropic')
  const recommended = recommendedProvider(settings)

  // The "{provider} key" card — shown for whichever raw provider is currently active. Rendered at the
  // top level when that's Anthropic or a featured provider (the primary flows), or inside "Experience:
  // more models" otherwise. null for CLI providers (Dust/Claude Code/Codex have their own dedicated
  // cards, no generic key box) and for the retired on-device provider (keyless, never offered).
  // An env-var key always wins over an in-app one (getApiKey() resolves the env value first) — a pasted
  // key here would silently never be used until the env var is removed. Lock the field instead of letting
  // Save claim it's "valid and working" for a key that will never actually be read.
  const envKeyActive = settings.envKeys.includes(provider)
  const [connectCloudflare, cloudflareError] = useCloudflareConnect(patch)

  const keyEntrySection =
    !CLI_PROVIDERS.has(provider) && provider !== 'cloudflare' && PROVIDERS[provider].kind !== 'local' ? (
      <Section
        title={`${def.label} key`}
        desc={
          envKeyActive || settings.hasKeys[provider]
            ? 'Stored encrypted on this device. Sent only to the provider.'
            : 'Nothing is saved yet. A saved key stays encrypted on this device and is sent only to the provider.'
        }
        notice="privacy"
        icon={Lock}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label htmlFor={keyInputId} className="sr-only">
            {def.label} API key
          </label>
          <input
            id={keyInputId}
            type="password"
            value={key}
            disabled={envKeyActive}
            onChange={(e) => onKeyChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && test.status !== 'loading' && onSave()}
            placeholder={
              envKeyActive
                ? 'Set via environment variable, takes precedence over any in-app key'
                : settings.hasKeys[provider]
                  ? '•••••• saved (paste to replace)'
                  : `Paste your ${def.label} key`
            }
            className={'min-w-0 flex-1 ' + ctl + (envKeyActive ? ' opacity-60' : '')}
          />
          <button
            type="button"
            onClick={onSave}
            disabled={test.status === 'loading' || envKeyActive}
            className="no-drag cl-focus flex items-center gap-1 rounded-[10px] bg-[var(--cl-primary)] px-4 py-2.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {saved ? <Check size={14} /> : null}
            {saved ? 'Saved' : 'Save'}
          </button>
          {/* MQA-060: Test can only ever check the key in the box above — the stored secret is never sent
            back to the renderer, so with an empty box this button could only produce "Paste a key above
            to test it.". Disable it there and say why in the tooltip, instead of offering a "verify my
            key" affordance in the one state where it is guaranteed to fail. */}
          <button
            type="button"
            onClick={onTest}
            disabled={test.status === 'loading' || envKeyActive || !key.trim()}
            title={
              !key.trim() && !envKeyActive
                ? settings.hasKeys[provider]
                  ? 'The saved key is never shown here, so it can’t be re-tested. Paste a key to test it.'
                  : 'Paste a key above to test it.'
                : undefined
            }
            className="no-drag cl-focus flex items-center gap-1 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2.5 text-[13px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50"
          >
            {test.status === 'loading' ? <InlineOrb kind="connecting" /> : null}
            Test
          </button>
          {envKeyActive ? (
            <span
              title="This key is set via an environment variable on this machine. Remove it where it was defined; the in-app Remove can't clear it."
              className="flex items-center rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2.5 text-[12px] text-[color:var(--cl-muted-foreground)]"
            >
              Set via environment variable
            </span>
          ) : settings.hasKeys[provider] ? (
            confirmRemove ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmRemove(false)
                    void onRemove()
                  }}
                  className="no-drag cl-focus flex items-center rounded-[10px] border border-[var(--cl-destructive)]/40 bg-[var(--cl-destructive)]/20 px-3 py-2.5 text-[12px] font-medium text-[color:var(--cl-destructive)] hover:bg-[var(--cl-destructive)]/30"
                >
                  Remove key
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRemove(false)}
                  className="no-drag cl-focus flex items-center rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2.5 text-[12px] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.08]"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmRemove(true)}
                title="Remove saved key"
                aria-label="Remove saved key"
                className="no-drag cl-focus flex items-center justify-center rounded-[10px] border border-[var(--cl-destructive)]/30 bg-[var(--cl-destructive)]/10 px-3 py-2.5 text-[color:var(--cl-destructive)] hover:bg-[var(--cl-destructive)]/20"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )
          ) : null}
        </div>
        {restoreMsg && <div className="mt-2 text-[12px] text-[color:var(--cl-foreground)]">{restoreMsg}</div>}

        {hint && (
          <div
            className={[
              'mt-2 flex items-start gap-1.5 text-[12px]',
              hint.kind === 'ok' ? 'text-[color:var(--cl-primary)]' : 'text-[color:var(--cl-muted-foreground)]'
            ].join(' ')}
          >
            <Sparkles size={13} /> {hint.text}
          </div>
        )}

        {test.status !== 'idle' && test.status !== 'loading' && (
          <div
            className={[
              'mt-2 flex items-start gap-1.5 text-[12px]',
              test.status === 'ok' ? 'text-[color:var(--cl-success)]' : 'text-[color:var(--cl-destructive)]'
            ].join(' ')}
          >
            {test.status === 'ok' ? <Check size={13} /> : <AlertCircle size={13} />}
            {test.message}
          </div>
        )}

        {recoveryAvailable && (
          <div className="mt-2 flex flex-col gap-2 rounded-[10px] border border-[var(--cl-primary)]/35 bg-[var(--cl-primary-soft)]/40 p-3 text-[12px]">
            <div className="flex items-start gap-1.5 text-[color:var(--cl-foreground)]">
              <ShieldCheck size={13} className="mt-0.5 shrink-0 text-[color:var(--cl-primary)]" />
              <span>
                This install cannot unlock the existing encrypted profile. You can restore {PROFILE_CREDENTIAL_STORE}{' '}
                access and try again, or create a fresh local profile while Métis preserves the old encrypted data.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void recoverProfileAndRetry()}
              disabled={recoveryBusy}
              className="no-drag cl-focus inline-flex w-fit items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {recoveryBusy ? <InlineOrb kind="loading" /> : <RotateCcw size={13} />}
              {recoveryBusy ? 'Creating new profile…' : 'Create new local profile & retry'}
            </button>
            {recoveryMessage && (
              <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">{recoveryMessage}</div>
            )}
          </div>
        )}

        <div className="mt-2 flex items-center justify-between text-[12px]">
          <span className="text-[color:var(--cl-muted-foreground)]">
            {envKeyActive || settings.hasKeys[provider]
              ? apiKeyStorageNote(settings.hasEncryption, settings.masterKeyInKeychain)
              : ''}
          </span>
          {def.keyUrl && (
            <a
              href={def.keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="no-drag inline-flex items-center gap-0.5 text-[color:var(--cl-primary)]"
            >
              Get a key <ExternalLink size={11} />
            </a>
          )}
        </div>

        <button
          type="button"
          onClick={() => setAdv((a) => !a)}
          className="no-drag mt-2 flex items-center gap-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
        >
          <ChevronDown size={12} className={adv ? 'rotate-180 transition-transform' : 'transition-transform'} />
          Change the model
        </button>
        {adv && (
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={modelInputId} className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                Base model · fast, cheap
              </label>
              <div className="flex items-center gap-2">
                {/* MQA-069: debounced like customBaseUrl below. A plain controlled input here commits
                  through the settings IPC round-trip on every keystroke, and the re-render then resets
                  the DOM to the value of an already-resolved earlier patch — fast typing drops
                  characters and persists a garbled model id that every later request 400s on. */}
                <LazyInput
                  id={modelInputId}
                  list={`m-${provider}`}
                  // Bind to the RAW stored value (not baseModelName, which resolves through the provider's
                  // fallback default) — same pattern as the Thinking model field below. baseModelName's
                  // fallback is right for DISPLAY text elsewhere on this page, but here it would make the
                  // field re-populate with the default the instant it's cleared, so backspacing to empty
                  // (→ "use default") was never actually possible.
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
              {/* MQA-069: debounced for the same reason as the Base model field above. */}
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
            {provider === 'anthropic' && (
              <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                Claude uses Haiku for everyday answers and Sonnet for harder ones. These stay fixed.
              </p>
            )}
            <datalist id={`m-${provider}`}>
              {def.models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {provider === 'custom' && (
              <div className="flex items-start gap-2">
                <CustomEndpointField
                  value={settings.customBaseUrl}
                  required={settings.provider === 'custom'}
                  disabled={settings.managedKeys.includes('customBaseUrl')}
                  patch={patch}
                />
                <ManagedChip keys={settings.managedKeys} k="customBaseUrl" />
              </div>
            )}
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
        )}
      </Section>
    ) : null

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-5">
      {Object.keys(settings.modelPolicyCapabilities).length === 0 && (
        <div className="flex items-center gap-2 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3 text-[12px] text-[color:var(--cl-muted-foreground)]">
          <ShieldCheck size={14} className="shrink-0" />
          <span>
            {unmanagedModelsNote(aiIsConnected(settings))}
          </span>
        </div>
      )}
      {askChatPolicy && (
        <div className="flex items-center gap-2 rounded-[10px] border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] p-3 text-[12px] text-[color:var(--cl-foreground)]">
          <ShieldCheck size={14} className="shrink-0 text-[color:var(--cl-primary)]" />
          <span>
            Managed by your organization: Ask/chat uses{' '}
            <strong>{PROVIDERS[askChatPolicy.provider as ProviderId]?.label ?? askChatPolicy.provider}</strong> (
            {askChatPolicy.model}
            ), set on the Operator portal. The policy picks the model; quick asks stay on the fast model.
          </span>
        </div>
      )}

      {/* AI from your CLI — Claude Code CLI and Codex CLI, first so auto-setup is the first thing offered */}
      <CliIntegration settings={settings} patch={patch} />

      {/* Dust — Métis's primary brain (your Second Brain agents). Always here, not a tile. This is the
          single, dedicated Dust section — CliIntegration above no longer duplicates it. */}
      <DustSetup
        settings={settings}
        patch={patch}
        saveKey={saveKey}
        recoverEncryptedProfile={recoverEncryptedProfile}
        clearKey={clearKey}
        active={provider === 'dust'}
      />

      {/* Anthropic — the primary, recommended provider. Always visible: a compact summary row here,
          plus its full key card below whenever it's the one currently answering questions. */}
      <div
        className={[
          'flex min-w-0 items-center justify-between gap-2 rounded-[10px] border p-3',
          provider === 'anthropic'
            ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/40'
            : anthropicAllowed
              ? 'border-[var(--cl-border)] bg-white/[0.02]'
              : 'border-[var(--cl-border)] bg-white/[0.02] opacity-60'
        ].join(' ')}
      >
        <div className="min-w-0 flex flex-col gap-0.5">
          <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{PROVIDERS.anthropic.label}</span>
          <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {anthropicConnectionNote(provider === 'anthropic' && !!settings.hasKeys.anthropic, anthropicAllowed)}
          </span>
        </div>
        {provider === 'anthropic' && anthropicAllowed && settings.hasKeys.anthropic ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-primary)]">
            <CircleCheck size={12} /> Ready
          </span>
        ) : provider === 'anthropic' && anthropicAllowed ? null : providerLocked ? (
          <span className={managedChipCls}>Managed by your organization</span>
        ) : !anthropicAllowed ? (
          // Also fires when provider === 'anthropic': an allowlist without it must not still read "Ready".
          <span className={managedChipCls}>Restricted by your organization</span>
        ) : (
          <button
            type="button"
            onClick={focusApiKey}
            disabled={providerLocked}
            className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08]"
          >
            Add a key
          </button>
        )}
      </div>

      {provider === 'anthropic' && keyEntrySection}

      {aiIsConnected(settings) ? <CodingLevelSetting settings={settings} patch={patch} /> : null}
      <SpeakerIdSection settings={settings} patch={patch} />

      {/* Backups & limits — what happens when a provider runs out of tokens/credit (the resilience layer). */}
      <ResilienceSection settings={settings} patch={patch} />

      <Section title="API key" icon={Key}>
        <p className="m-0 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Paste a key. Métis detects the provider. You do not pick from a list.
        </p>
        <div className="mt-2 flex gap-2">
          <input
            type="password"
            value={detectedKey}
            onChange={(e) => {
              setDetectedKey(e.target.value)
              setDetectNote(null)
            }}
            spellCheck={false}
            autoComplete="off"
            placeholder="Paste an API key"
            id="settings-api-key"
            aria-label="API key"
            className={`${ctl} w-full`}
          />
          <button
            type="button"
            disabled={!detectedKey.trim() || providerLocked}
            onClick={() => void saveDetectedKey()}
            className="no-drag cl-focus shrink-0 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            Save
          </button>
        </div>
        {detectNote ? (
          <p role="status" className="mt-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
            {detectNote}
          </p>
        ) : null}
      </Section>

      {/* A pasted key already selects the detected providers. These four stay available, closed until opened. */}
      <ExpandableSection title="Other providers" defaultOpen={tileProviders.includes(provider)}>
        <div className="grid min-w-0 grid-cols-2 gap-2">
          {tileProviders.map((id) => (
            <ProviderTile
              key={id}
              id={id}
              active={id === provider}
              recommended={id === recommended}
              hasKey={!!settings.hasKeys[id]}
              locked={providerLocked}
              cloudflareConnected={
                id === 'cloudflare' && (!!settings.hasKeys.cloudflare || !!settings.embeddedCloudflareKeyAvailable)
              }
              onSelect={() => (id === 'cloudflare' ? connectCloudflare() : patch({ provider: id }))}
            />
          ))}
        </div>
        {providerLocked && (
          <div className="mt-2">
            <span className={managedChipCls}>Managed by your organization</span>
          </div>
        )}
      </ExpandableSection>

      {provider === 'cloudflare' && (
        <Section title="Cloudflare · AI Gateway" icon={ExternalLink}>
          <button
            type="button"
            data-cf-aig-connect
            disabled={providerLocked}
            onClick={() => connectCloudflare()}
            className="no-drag cl-focus flex items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <ExternalLink size={13} />
            Log in to Cloudflare
          </button>
          <p className="mt-2 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Finish in your default browser. Métis then uses your organization&apos;s keys. Nothing to paste.
          </p>
          <CloudflareConnectError message={cloudflareError} />
          {/* MQA-261 lives on this card now. The generic key box is `provider !== 'cloudflare'`, so a
              `provider === 'cloudflare'` compare there is TS2367 (no overlap) and the restore never
              rendered. Provenance + restore stay here, where Cloudflare is the active provider. */}
          {canRestoreEmbedded ? (
            <>
              <button
                type="button"
                onClick={() => void onRestoreEmbedded()}
                title="Put back the Cloudflare key that shipped with Metis"
                className="no-drag cl-focus mt-2 flex items-center rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08]"
              >
                Restore shipped key
              </button>
              <div className="mt-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
                Metis shipped with a Cloudflare key. Restore it to keep Cloudflare answering, or add another
                provider&apos;s API key below.
              </div>
            </>
          ) : settings.embeddedCloudflareKeyAvailable ? (
            <div className="mt-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
              This key came with Metis rather than from you, so you have no copy of it. You can put it back from this
              card afterwards.
            </div>
          ) : null}
          {restoreMsg && <div className="mt-2 text-[12px] text-[color:var(--cl-foreground)]">{restoreMsg}</div>}
          <div className="mt-3 flex flex-col gap-2 border-t border-[var(--cl-input)] pt-3">
            <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Live speech needs a Cloudflare account API token, an account id and an optional AI Gateway id. A blank
              gateway id uses the default.
            </p>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              Cloudflare account id
              <ManagedChip keys={settings.managedKeys} k="cloudflareAccountId" />
              <LazyInput
                value={settings.cloudflareAccountId ?? ''}
                disabled={settings.managedKeys.includes('cloudflareAccountId')}
                onCommit={(v) => patch({ cloudflareAccountId: v.trim() })}
                placeholder="32 hex characters"
                aria-label="Cloudflare account id"
                className={[
                  'w-full',
                  ctl,
                  settings.managedKeys.includes('cloudflareAccountId') ? 'opacity-60' : ''
                ].join(' ')}
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              CF AI Gateway id
              <ManagedChip keys={settings.managedKeys} k="cfAiGatewayId" />
              <LazyInput
                value={settings.cfAiGatewayId ?? ''}
                disabled={settings.managedKeys.includes('cfAiGatewayId')}
                onCommit={(v) => patch({ cfAiGatewayId: v.trim() })}
                placeholder="default"
                aria-label="CF AI Gateway id"
                className={['w-full', ctl, settings.managedKeys.includes('cfAiGatewayId') ? 'opacity-60' : ''].join(
                  ' '
                )}
              />
            </label>
            <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Account-scoped base URL (.../accounts/&lt;id&gt;/ai/v1) also works; when the Worker proxy URL has no
              account path, set the account id here.
            </p>
          </div>
        </Section>
      )}

      {tileProviders.includes(provider) && keyEntrySection}

      {AUTO_DETECTED_PROVIDERS.has(provider) && (
        <ExpandableSection title="This key">{keyEntrySection}</ExpandableSection>
      )}

      {/* Thinking mode — applies to whatever's active (raw model tiers, or your two Dust agents) */}
      <Section title="Thinking mode" icon={Lightbulb}>
        {aiIsConnected(settings) ? (
        <>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {(
            [
              ['auto', 'Auto'],
              ['always', 'Always think'],
              ['never', 'Fast only']
            ] as const
          ).map(([m, label]) => {
            const on = settings.thinkingMode === m
            return (
              <button
                key={m}
                type="button"
                onClick={() => patch({ thinkingMode: m })}
                aria-pressed={on}
                className={[
                  'no-drag cl-focus min-w-0 flex-1 rounded-[8px] border px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                  on
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                    : 'border-[var(--cl-border)] bg-white/[0.02] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.05]'
                ].join(' ')}
              >
                {label}
              </button>
            )
          })}
        </div>
        <span className="mt-1.5 block text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {settings.thinkingMode === 'auto'
            ? // routeTier (shared/routing.ts) escalates in 2 steps in Auto: base, then think for a genuinely hard
              // ask. Deep is only for Deep thinking (the 'always' mode below). Auto never reaches the deep tier.
              // Short requests such as a two-line email or a small function stay on the fast model.
              provider === 'dust'
              ? `Auto: quick questions use ${prettyModel(guardedBaseModelName, provider, 'base')}; hard ones use ${prettyModel(guardedThinkModelName, provider, 'think')}.`
              : `Auto: quick questions use ${prettyModel(guardedBaseModelName, provider, 'base')}; hard ones (analysis, long input, debugging) use ${prettyModel(guardedThinkModelName, provider, 'think')}.`
            : settings.thinkingMode === 'always'
              ? `Every answer uses ${prettyModel(guardedDeepModelName, provider, 'deep')} (deep mode).`
              : `Every answer uses ${prettyModel(guardedBaseModelName, provider, 'base')} (fastest & cheapest).`}
        </span>
        </>
        ) : (
          <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-foreground)]">
            {thinkingModeHeldNote()}
          </p>
        )}
      </Section>
    </div>
  )
}

/** Claude's featured row. The catalog blurb stays for a connected key. Otherwise it must not sound in use. */
export function anthropicConnectionNote(connected: boolean, allowed = true): string {
  if (!allowed || connected) return PROVIDERS.anthropic.blurb
  return 'Claude is not connected. Paste a key to use it.'
}

/** Operator has not set a model policy. With no AI connected, the line must not say a model is in use. */
export function unmanagedModelsNote(connected: boolean): string {
  if (!connected) {
    return 'Models: not managed. No AI is connected, so no model is in use. An owner can still set a policy on the Operator portal.'
  }
  return 'Models: not managed. This device uses its own model settings until the owner sets a policy on the Operator portal.'
}

/** An AI can take a coding-level instruction or a backup only once one is connected. */
export function aiIsConnected(settings: {
  providerReady?: boolean
  localFallbackReady?: boolean
  cliConnected?: Record<string, boolean | undefined> | null
  hasKeys?: Record<string, boolean | undefined> | null
}): boolean {
  return !!(
    settings.providerReady ||
    settings.localFallbackReady ||
    Object.values(settings.cliConnected ?? {}).some(Boolean) ||
    Object.values(settings.hasKeys ?? {}).some(Boolean)
  )
}

/** Thinking mode only changes an answer after an AI is connected. The saved choice is kept. */
export function thinkingModeHeldNote(): string {
  return 'No AI is connected, so thinking mode is not used yet.'
}

/** Answer and summary languages are saved either way. They are used only once an AI is connected. */
export function answerLanguageNote(connected: boolean): string | null {
  if (connected) return null
  return 'No AI is connected, so these languages are not used in an answer yet.'
}

/** Custom instructions are saved either way. They are added to an answer only once an AI is connected. */
export function customInstructionsNote(connected: boolean): string {
  if (!connected) return 'No AI is connected, so this is not added to an answer yet.'
  return 'Added in front of every answer. Clear the box to add nothing extra.'
}

/**
 * Backups & limits: the resilience layer (main/llm/exhaustion.ts + provider-health.ts). Shows any provider
 * currently demoted because it ran out (rate limit / credit / usage-cap) with its reset, and exposes the
 * backup order and the resilience toggles.
 */
function ResilienceSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const limited = settings.unhealthyProviders ?? []
  const anyConnected = aiIsConnected(settings)
  return (
    <Section
      title="Backups & limits"
      icon={ShieldCheck}
    >
      <div className="flex flex-col gap-3">
        <div className="rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
          {limited.length === 0 ? (
            <div className="flex items-center gap-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
              {anyConnected ? (
                <CircleCheck size={13} className="shrink-0 text-[color:var(--cl-primary)]" />
              ) : null}
              {anyConnected
                ? 'No provider limits hit right now.'
                : 'No AI is connected, so there is no limit to show.'}
            </div>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {limited.map((u) => (
                <li key={u.provider} className="flex items-baseline justify-between gap-3 text-[12px]">
                  <span className="text-[color:var(--cl-foreground)]">
                    {PROVIDERS[u.provider as ProviderId]?.label ?? u.provider}
                  </span>
                  <span className="text-[color:var(--cl-muted-foreground)]">{providerLimitLabel(u)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {anyConnected ? (
          <>
            <FallbackOrderEditor settings={settings} patch={patch} />
            <ToggleRow
              disabled={settings.managedKeys.includes('resilience')}
              managedChip={settings.managedKeys.includes('resilience')}
              label="Prefer a free backup when a paid provider runs out"
              on={settings.resilience.preferFreeOnExhaustion}
              onChange={(v) => patch({ resilience: { ...settings.resilience, preferFreeOnExhaustion: v } })}
            />
            <ToggleRow
              disabled={settings.managedKeys.includes('resilience')}
              managedChip={settings.managedKeys.includes('resilience')}
              label="Switch before hitting a limit"
              on={settings.resilience.budgetPreempt}
              onChange={(v) => patch({ resilience: { ...settings.resilience, budgetPreempt: v } })}
            />
          </>
        ) : null}

      </div>
    </Section>
  )
}

/**
 * MQA-269 — the failover order, authored by the user instead of guessed for them.
 *
 * Failover itself has always been automatic and silent on the wire; what did not exist was any way to
 * say WHICH provider gets tried next. providerPriority is a two-value cli/api preference, not an order.
 * This editor writes settings.providerFallbackOrder — and sets the active provider to the chain's head
 * in the same patch, so "first in my chain" and "the provider that answers me" can never disagree.
 *
 * Deliberately up/down buttons, not drag: drag targets in a 44px-row overlay are an accessibility debt
 * for zero gain at a list this size. Only CONFIGURED providers are offered (a chain naming a keyless
 * provider is a chain of dead hops), filtered by the org allowlist for the same reason the tile grid is.
 */
function FallbackOrderEditor({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element | null {
  const allowed = settings.allowedProviders
  const configured = (Object.keys(PROVIDERS) as ProviderId[]).filter((p) => {
    if (allowed && !allowed.includes(p)) return false
    if (PROVIDERS[p].kind === 'cli') return !!settings.cliConnected?.[p]
    if (PROVIDERS[p].kind === 'local') return false
    return !!settings.hasKeys?.[p]
  })
  // A stale chain entry (key since removed, org policy tightened) is display-filtered the same way the
  // router filters it — the stored value is corrected on the next edit rather than silently rewritten.
  const chain = settings.providerFallbackOrder.filter((p) => configured.includes(p))
  const rest = configured.filter((p) => !chain.includes(p))

  if (configured.length < 2) return null // one provider has no order to author

  const commit = (next: ProviderId[]): void => {
    // The chain's head IS the primary — written together so they cannot drift apart. An empty chain
    // returns to automatic ordering and leaves the active provider as the user last set it.
    if (next.length) patch({ providerFallbackOrder: next, provider: next[0] })
    else patch({ providerFallbackOrder: [] })
  }
  const move = (i: number, delta: number): void => {
    const next = [...chain]
    const j = i + delta
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    commit(next)
  }

  return (
    <div className="rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
      <div className="mb-1 text-[13px] font-medium text-[color:var(--cl-foreground)]">Failover order</div>
      <div className="mb-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
        {chain.length
          ? 'Providers are tried top to bottom when one fails. Anything not listed stays available after the chain.'
          : 'Automatic. Métis picks the next provider itself. Set an order to decide it yourself.'}
      </div>
      {chain.length > 0 && (
        <ul className="mb-2 flex flex-col gap-1">
          {chain.map((p, i) => (
            <li
              key={p}
              className="flex items-center gap-2 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.02] px-2.5 py-1.5"
            >
              <span className="w-4 text-[11px] tabular-nums text-[color:var(--cl-muted-foreground)]">{i + 1}</span>
              <span className="flex-1 text-[12px] text-[color:var(--cl-foreground)]">{PROVIDERS[p].label}</span>
              <button
                type="button"
                aria-label={`Move ${PROVIDERS[p].label} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
                className="no-drag cl-focus grid h-6 w-6 place-items-center rounded-[6px] border border-[var(--cl-border)] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] disabled:opacity-30"
              >
                <ChevronUp size={12} />
              </button>
              <button
                type="button"
                aria-label={`Move ${PROVIDERS[p].label} down`}
                disabled={i === chain.length - 1}
                onClick={() => move(i, 1)}
                className="no-drag cl-focus grid h-6 w-6 place-items-center rounded-[6px] border border-[var(--cl-border)] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] disabled:opacity-30"
              >
                <ChevronDown size={12} />
              </button>
              <button
                type="button"
                aria-label={`Remove ${PROVIDERS[p].label} from the order`}
                onClick={() => commit(chain.filter((x) => x !== p))}
                className="no-drag cl-focus grid h-6 w-6 place-items-center rounded-[6px] border border-[var(--cl-border)] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06]"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {rest.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => commit([...chain, p])}
              className="no-drag cl-focus rounded-[8px] border border-[var(--cl-border)] px-2.5 py-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:border-[var(--cl-primary)] hover:text-[color:var(--cl-foreground)]"
            >
              + {PROVIDERS[p].label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export { AsrModelRow, WhisperQualityRow, asrImportModelDescription } from './WhisperQualityRow'

/** One reason. A missing microphone does not also talk about voice data. */
export function speakerIdDesc(noMic: boolean | null): string {
  if (noMic == null) return 'Checking whether a microphone is connected.'
  if (noMic) return 'No microphone was found, so speakers cannot be labeled.'
  return "Label who's speaking in meetings using on-device voice recognition. Voice data never leaves this device."
}

/** Speaker identification. Its toggles lived inside the removed Local AI card; the feature is separate. */
function SpeakerIdSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const audioDevices = useAudioDeviceCounts()
  const noMic = audioDevices == null ? null : audioDevices.input === 0
  return (
    <Section title="Speaker identification" icon={Cpu}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <ToggleRow
            disabled={settings.managedKeys.includes('speakerId') || noMic !== false}
            managedChip={settings.managedKeys.includes('speakerId')}
            label="Speaker identification (beta)"
            on={noMic === false && settings.speakerId.enabled}
            onChange={(v) => {
              if (noMic !== false) return
              patch({ speakerId: { ...settings.speakerId, enabled: v } })
            }}
          >
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {speakerIdDesc(noMic)}
            </p>
          </ToggleRow>
          {settings.speakerId.enabled && noMic === false && (
            <>
              <ToggleRow
                disabled={settings.managedKeys.includes('speakerId')}
                label="Save voiceprints"
                on={settings.speakerId.saveVoiceprints}
                onChange={(v) => patch({ speakerId: { ...settings.speakerId, saveVoiceprints: v } })}
              />
              <p className="m-0 px-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                A meeting shows You or Them, or a known name. It does not label anyone Speaker 1. Other people's voices are not kept. This keeps your own voice on this device to ignore echo. Voiceprints saved by earlier versions are kept and still used.
              </p>
            </>
          )}
        </div>
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// AI from your CLI
// ---------------------------------------------------------------------------

function CliIntegration({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const provider = settings.provider
  const cliConnected = settings.cliConnected ?? {}

  // MQA-062: opening the tab re-checks the real CLI session (main: zero-token status probe, throttled) and connects a
  // CLI that signed in since the last start; the returned snapshot reaches this panel before the next poll.
  const sessionCheckedRef = useRef(false)
  useEffect(() => {
    if (sessionCheckedRef.current) return
    sessionCheckedRef.current = true
    void window.toto.cliVerifySessions()
  }, [])

  // One-time notice: show when cliNoticeAck is false and any CLI was just connected
  const [noticeDismissed, setNoticeDismissed] = useState(false)
  const anyCli = CLI_PROVIDER_IDS.some((id) => !!cliConnected[id])
  const showNotice = !settings.cliNoticeAck && !noticeDismissed && anyCli

  const dismissNotice = (): void => {
    setNoticeDismissed(true)
    patch({ cliNoticeAck: true })
  }

  // Disconnect Métis from a CLI provider. Clears the connected flag (the CLI itself is left installed, it is the
  // user's own tool) and, if it was the active provider, switches to a ready one.
  const disconnectCli = (id: CliProviderId): void => {
    const nextConnected = { ...cliConnected, [id]: false }
    const next: Partial<PublicSettings> = { cliConnected: nextConnected }
    if (settings.lastClickedCli === id) {
      next.lastClickedCli = CLI_PROVIDER_IDS.find((other) => other !== id && nextConnected[other]) ?? null
    }
    if (provider === id)
      next.provider = pickReadyProvider(
        id,
        settings.hasKeys,
        nextConnected,
        settings.dustWorkspaceId,
        settings.providerModels,
        settings.allowedProviders
      )
    patch(next)
  }

  return (
    <Section title="AI from your CLI" chip="Local install" icon={Link2}>
      <div className="flex flex-col gap-3">
        <AskSourceNote settings={settings} patch={patch} />
        {/* One-time notice */}
        {showNotice && (
          <div className="flex items-start justify-between gap-2 rounded-[8px] border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)]/50 px-3 py-2.5">
            <span className="text-[11px] leading-snug text-[color:var(--cl-foreground)]">
              This uses your local CLI login. Depending on the tool, answers may use your subscription or API credits.
            </span>
            <button
              type="button"
              onClick={dismissNotice}
              aria-label="Dismiss notice"
              className="no-drag cl-focus shrink-0 rounded text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* The one card: Claude Code, Codex, Gemini (and Cursor agent, Grok, Dust when found) */}
        <AiConnectCard
          settings={settings}
          patch={async (p) => {
            patch(p)
            return settings
          }}
          variant="settings"
          onDisconnect={disconnectCli}
        />

        {/* CLI-vs-API priority — only meaningful once a CLI is connected alongside an API provider. */}
        {anyCli && (
          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
            <div className="flex flex-col gap-0.5 pr-2">
              <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Priority</span>
              <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                {effectiveProviderPriority(settings) === 'cli'
                  ? 'Use a connected CLI first (your subscription), fall back to your API key.'
                  : 'Use your chosen API provider first, fall back to a CLI.'}
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label="Provider priority"
              className="flex shrink-0 items-center rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] p-0.5"
            >
              {(['cli', 'api'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  role="radio"
                  aria-checked={effectiveProviderPriority(settings) === opt}
                  onClick={() => patch({ providerPriority: opt })}
                  className={[
                    'no-drag cl-focus rounded-[6px] px-3 py-1 text-[12px] font-medium transition-colors',
                    effectiveProviderPriority(settings) === opt
                      ? 'bg-[var(--cl-primary)] text-white'
                      : 'text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
                  ].join(' ')}
                >
                  {opt === 'cli' ? 'CLI' : 'API'}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Section>
  )
}
