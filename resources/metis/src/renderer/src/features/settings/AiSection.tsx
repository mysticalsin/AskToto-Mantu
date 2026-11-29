import { useEffect, useId, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Cpu,
  ExternalLink,
  Link2,
  Lightbulb,
  Network,
  Search,
  ShieldCheck,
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
import { prettyModel, providerLimitLabel } from './ai-section-labels'
import { effectiveProviderPriority, pickReadyProvider } from './provider-readiness'
import { ApiKeyOne } from './ApiKeyOne'
import { AskSourceNote } from './AskSourceNote'

// Providers excluded from generic provider tiles because they have dedicated setup cards.
// The retired on-device provider is also excluded wherever `selectable`/`keyEntrySection` is computed.
const CLI_PROVIDERS = new Set<ProviderId>(['dust', 'claude-cli', 'codex-cli'])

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
  onSelect
}: {
  id: ProviderId
  active: boolean
  recommended: boolean
  hasKey: boolean
  locked: boolean
  onSelect: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={locked}
      onClick={onSelect}
      className={[
        'no-drag cl-focus flex min-w-0 w-full flex-col items-start gap-0.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors',
        active
          ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]'
          : 'border-[var(--cl-border)] bg-white/[0.02] hover:bg-white/[0.05]',
        locked ? 'opacity-60 cursor-not-allowed' : ''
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
      text: 'This key shape is shared by several providers. Pick the right one in "Experience: more models".'
    }
  }
  return null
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
  // Custom/Cloudflare need the Advanced base URL field visible when active.
  const [adv, setAdv] = useState(requiresUserBaseUrl(provider))
  useEffect(() => {
    if (requiresUserBaseUrl(provider)) setAdv(true)
  }, [provider])
  const [filter, setFilter] = useState('')
  // Reset on provider changes so a confirm armed on one tile cannot affect another.
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmId, setConfirmId] = useState<ProviderId | null>(null)
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  useEffect(() => {
    setConfirmRemove(false)
    setRestoreMsg(null)
  }, [provider])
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
  const modelInputId = useId()
  const locked = settings.managedKeys.includes('provider')
  // M2-0412: the fleet model policy's effective askChat provider/model is computed in main from the
  // verified Operator policy. While present, local provider/model choices are informational only.
  const askChatPolicy = settings.modelPolicyCapabilities.askChat
  const modelPolicyLocked = !!askChatPolicy
  const providerLocked = locked || modelPolicyLocked

  // Custom/Cloudflare have nothing to configure without a base URL, and that field lives inside the
  // collapsed Advanced section — without this, picking one shows an empty card until a failed Save
  // surfaces the requirement. Auto-open Advanced so the base-URL field is visible the moment it matters.
  useEffect(() => {
    if (requiresUserBaseUrl(provider)) setAdv(true)
  }, [provider])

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
    await patch({ provider: 'cloudflare' })
  }

  const q = filter.trim().toLowerCase()
  // Dust + CLI providers have dedicated UI sections; Anthropic has its own always-visible card below;
  // The retired on-device provider (kind === 'local') is never offered either —
  // exclude all three from the generic tiles grid. The remainder splits by `tier`: 'featured' (GPT, Grok,
  // Kimi, Gemini) gets its own always-visible grid right under Anthropic's card, matching the CLI
  // cards' prominence; 'more' (Qwen, OpenRouter, Groq, Mistral, Grok, Gemini, Dust, custom) stays tucked
  // in the collapsed "Experience: more models" section. Cloudflare is 'featured'. Happy path is
  // Operator OAuth (tile click → default browser `/cloudflare/connect`), not Worker URL + METIS_PROXY_KEY paste.
  // When the org sets a data-residency allowlist, only approved providers are offered — mirroring what
  // the main process enforces at request time, so the UI can't offer a provider every ask would reject.
  const orgAllowed = settings.allowedProviders
  const selectable = PROVIDER_IDS.filter(
    (id) =>
      !CLI_PROVIDERS.has(id) &&
      id !== 'anthropic' &&
      PROVIDERS[id].kind !== 'local' &&
      (!orgAllowed || orgAllowed.includes(id))
  )
  const featured = selectable.filter((id) => PROVIDERS[id].tier === 'featured')
  const shown = selectable.filter(
    (id) => PROVIDERS[id].tier === 'more' && (!q || PROVIDERS[id].label.toLowerCase().includes(q))
  )
  // The always-visible Anthropic quick-select card below isn't covered by the `shown` filter above (it's
  // excluded from the grid on purpose) — gate it here too so an org allowlist that omits 'anthropic' can't
  // be bypassed via this separate control. Independent from `locked` (managedKeys.includes('provider')).
  const anthropicAllowed = !orgAllowed || orgAllowed.includes('anthropic')
  const recommended = recommendedProvider(settings)
  const isFeatured = featured.includes(provider)

  // Model fields for the active provider. Keys live in the one paste field above. CLI providers and
  // Cloudflare have their own cards, and the retired on-device provider has no model box.
  const [connectCloudflare, cloudflareError] = useCloudflareConnect(patch)

  const keyEntrySection =
    !CLI_PROVIDERS.has(provider) && provider !== 'cloudflare' && PROVIDERS[provider].kind !== 'local' ? (
      <Section title={`${def.label} model`}>
        <button
          type="button"
          onClick={() => setAdv((a) => !a)}
          className="no-drag mt-2 flex items-center gap-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
        >
          <ChevronDown size={12} className={adv ? 'rotate-180 transition-transform' : 'transition-transform'} />
          Advanced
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
                Locked: base always answers as Haiku, thinking as Sonnet, a cost guardrail. Hard questions use Sonnet
                too, never a larger model.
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
            Models: not managed. This device uses its own model settings until the owner sets a policy on the Operator
            portal.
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
      <ApiKeyOne
        settings={settings}
        saveKey={saveKey}
        clearKey={clearKey}
        testKey={testKey}
        patch={patch}
        recoverEncryptedProfile={recoverEncryptedProfile}
        confirmRemove={confirmRemove ? confirmId : null}
        onArmRemove={(id) => {
          setConfirmId(id)
          setConfirmRemove(true)
        }}
        onCancelRemove={() => setConfirmRemove(false)}
      />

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
            {PROVIDERS.anthropic.blurb}
          </span>
        </div>
        {provider === 'anthropic' && anthropicAllowed ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-primary)]">
            <CircleCheck size={12} /> Ready
          </span>
        ) : providerLocked ? (
          <span className={managedChipCls}>Managed by your organization</span>
        ) : !anthropicAllowed ? (
          // Also fires when provider === 'anthropic': an allowlist without it must not still read "Ready".
          <span className={managedChipCls}>Restricted by your organization</span>
        ) : (
          <button
            type="button"
            onClick={() => patch({ provider: 'anthropic' })}
            disabled={providerLocked}
            className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08]"
          >
            Use this
          </button>
        )}
      </div>

      {provider === 'anthropic' && keyEntrySection}

      <CodingLevelSetting settings={settings} patch={patch} />
      <SpeakerIdSection settings={settings} patch={patch} />

      {/* Backups & limits — what happens when a provider runs out of tokens/credit (the resilience layer). */}
      <ResilienceSection settings={settings} patch={patch} />

      {/* Featured API providers — same prominence as the CLI cards above, so picking GPT/Grok/Kimi/
          Gemini doesn't require digging into a collapsed section. */}
      <Section title="Other providers" icon={Network}>
        <div className="grid min-w-0 grid-cols-2 gap-2">
          {featured.map((id) => (
            <ProviderTile
              key={id}
              id={id}
              active={id === provider}
              recommended={id === recommended}
              hasKey={!!settings.hasKeys[id]}
              locked={providerLocked}
              onSelect={() => (id === 'cloudflare' ? connectCloudflare() : patch({ provider: id }))}
            />
          ))}
        </div>
        {providerLocked && (
          <div className="mt-2">
            <span className={managedChipCls}>Managed by your organization</span>
          </div>
        )}
      </Section>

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
                provider&apos;s API key above.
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

      {isFeatured && keyEntrySection}

      <ExpandableSection title="Experience: more models">
        <Section title="Model provider" icon={Cpu}>
          {orgAllowed && (
            <div className="mb-2 flex items-center gap-1.5 rounded-lg bg-[var(--cl-primary-soft)] px-2.5 py-1.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
              <ShieldCheck size={12} className="shrink-0 text-[color:var(--cl-primary)]" />
              Your organization restricts Métis to approved providers.
            </div>
          )}
          {shown.length + featured.length > 8 && (
            <div className="relative mb-2">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[color:var(--cl-muted-foreground)]"
              />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter providers…"
                className={'w-full pl-7 ' + ctl}
              />
            </div>
          )}
          <div className="grid min-w-0 grid-cols-2 gap-2">
            {shown.map((id) => (
              <ProviderTile
                key={id}
                id={id}
                active={id === provider}
                recommended={id === recommended}
                hasKey={!!settings.hasKeys[id]}
                locked={providerLocked}
                onSelect={() =>
                  // Custom's SettingsSchema refine requires customBaseUrl to already be a valid https://
                  // URL whenever provider === 'custom' (shared/ipc.ts); a bare {provider:'custom'} patch
                  // fails that refine on the full-object re-parse and getSettings()'s repair path silently
                  // reverts provider back to the default. The Base URL field is itself only rendered once
                  // provider === 'custom' is already active, so there is no other way to set a valid URL
                  // first — seed a placeholder together with the provider switch so the write survives.
                  patch(
                    id === 'custom' && !/^https:\/\//i.test(settings.customBaseUrl)
                      ? { provider: id, customBaseUrl: 'https://your-endpoint/v1' }
                      : { provider: id }
                  )
                }
              />
            ))}
          </div>
          {providerLocked && (
            <div className="mt-2">
              <span className={managedChipCls}>Managed by your organization</span>
            </div>
          )}
        </Section>

        {provider !== 'anthropic' && !isFeatured && keyEntrySection}
      </ExpandableSection>

      {/* Thinking mode — applies to whatever's active (raw model tiers, or your two Dust agents) */}
      <Section title="Thinking mode" icon={Lightbulb}>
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
      </Section>
    </div>
  )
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
  return (
    <Section
      title="Backups & limits"
      icon={ShieldCheck}
    >
      <div className="flex flex-col gap-3">
        <div className="rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
          {limited.length === 0 ? (
            <div className="flex items-center gap-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
              <CircleCheck size={13} className="shrink-0 text-[color:var(--cl-primary)]" />
              No provider limits hit right now.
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

        <FallbackOrderEditor settings={settings} patch={patch} />

        <ToggleRow
          disabled={settings.managedKeys.includes('resilience')}
          label="Prefer a free backup when a paid provider runs out"
          on={settings.resilience.preferFreeOnExhaustion}
          onChange={(v) => patch({ resilience: { ...settings.resilience, preferFreeOnExhaustion: v } })}
        />

        <ToggleRow
          disabled={settings.managedKeys.includes('resilience')}
          label="Switch before hitting a limit"
          on={settings.resilience.budgetPreempt}
          onChange={(v) => patch({ resilience: { ...settings.resilience, budgetPreempt: v } })}
        />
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

/** Speaker identification. Its toggles lived inside the removed Local AI card; the feature is separate. */
function SpeakerIdSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  return (
    <Section title="Speaker identification" icon={Cpu}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <ToggleRow
            disabled={settings.managedKeys.includes('speakerId')}
            label="Speaker identification (beta)"
            desc="Label who's speaking in meetings using on-device voice recognition. Voice data never leaves this device."
            on={settings.speakerId.enabled}
            onChange={(v) => patch({ speakerId: { ...settings.speakerId, enabled: v } })}
          />
          {settings.speakerId.enabled && (
            <ToggleRow
              disabled={settings.managedKeys.includes('speakerId')}
              label="Save voiceprints"
              desc="Keep voiceprints on this device so Métis can name people in later meetings. Voiceprints saved by earlier versions are kept and still used."
              on={settings.speakerId.saveVoiceprints}
              onChange={(v) => patch({ speakerId: { ...settings.speakerId, saveVoiceprints: v } })}
            />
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
    const next: Partial<PublicSettings> = { cliConnected: { [id]: false } }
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
