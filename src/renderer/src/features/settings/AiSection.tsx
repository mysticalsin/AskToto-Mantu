import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, CircleCheck, Cpu, ExternalLink, Lightbulb, Link2, ShieldCheck, X } from 'lucide-react'
import type { ProfileRecoveryResult, PublicSettings, TestKeyResponse } from '@shared/ipc'
import {
  PROVIDERS,
  applyInteractiveGuardrail,
  detectProvider,
  resolveModelTier,
  type ProviderId
} from '@shared/providers'
import { ctl } from '../../ui/ctl'
import { LazyInput } from '../../ui/LazyText'
import { ManagedChip } from '../../ui/ManagedChip'
import { ProviderLogoOrb } from '../../ui/ProviderLogo'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { CLI_PROVIDER_IDS, type CliProviderId } from '@shared/ask-routing'
import { AiConnectCard } from '../../components/AiConnectCard'
import { CloudflareConnectError, useCloudflareConnect } from './CloudflareConnect'
import { CodingLevelSetting } from './CodingLevelSetting'
import { DustSetup } from './DustSetup'
import { prettyModel, providerLimitLabel } from './ai-section-labels'
import { effectiveProviderPriority, pickReadyProvider } from './provider-readiness'
import { ApiKeyOne } from './ApiKeyOne'
import { AccountSection } from './AccountSection'
import { DustSignInCard } from '../dust-signin/DustSignInCard'

const CLI_PROVIDERS = new Set<ProviderId>(['dust', 'claude-cli', 'codex-cli'])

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
      text: 'This key shape is shared by several providers. Paste it in API keys to detect automatically.'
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
  testKey,
  refresh,
  onSignOut
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  saveKey: (provider: ProviderId, k: string) => Promise<void>
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  clearKey: (provider: ProviderId) => Promise<void>
  testKey: (provider: ProviderId, k: string) => Promise<TestKeyResponse>
  refresh?: () => Promise<unknown>
  onSignOut?: () => void | Promise<void>
}): JSX.Element {
  const provider = settings.provider
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmId, setConfirmId] = useState<ProviderId | null>(null)
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  useEffect(() => {
    setConfirmRemove(false)
    setRestoreMsg(null)
  }, [provider])
  const baseModelName = resolveModelTier(provider, settings.providerModels, settings.providerModelsThinking, 'base')
  // Only used by the Auto caption below, to name the real middle tier (routeTier's 'think' bucket)
  // instead of silently collapsing it into the base/deep story.
  const thinkModelName = resolveModelTier(provider, settings.providerModels, settings.providerModelsThinking, 'think')
  // The real ask flow (main/index.ts) always runs the resolved model through applyInteractiveGuardrail
  // before calling the provider. The caption must show that same guarded result.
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
  const locked = settings.managedKeys.includes('provider')
  // M2-0412: the fleet model policy's effective askChat provider/model is computed in main from the
  // verified Operator policy. While present, local provider/model choices are informational only.
  const askChatPolicy = settings.modelPolicyCapabilities.askChat
  const modelPolicyLocked = !!askChatPolicy
  const providerLocked = locked || modelPolicyLocked

  // MQA-261: the key this build shipped with, put back. Offered only when the bundle exists AND no key
  // is stored, so restoring never overwrites a key the user chose.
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

  const [connectCloudflare, cloudflareError] = useCloudflareConnect(patch)

  const activateSaved = (id: ProviderId): void => {
    if (id === 'custom' && !/^https:\/\//i.test(settings.customBaseUrl)) {
      void patch({ provider: id, customBaseUrl: 'https://your-endpoint/v1' })
      return
    }
    void patch({ provider: id })
  }

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-5">
      {Object.keys(settings.modelPolicyCapabilities).length === 0 && (
        <div
          className={[
            'flex items-center gap-2 rounded-[10px] border border-[var(--cl-border)]',
            'bg-white/[0.02] px-4 py-3 text-[12px] text-[color:var(--cl-muted-foreground)]'
          ].join(' ')}
        >
          <ShieldCheck size={14} className="shrink-0" />
          <span>
            Models: not managed. This device uses its own model settings until the owner sets a policy on the Operator
            portal.
          </span>
        </div>
      )}
      {askChatPolicy && (
        <div
          className={[
            'flex items-center gap-2 rounded-[10px] border border-[var(--cl-primary)]/30',
            'bg-[var(--cl-primary-soft)] px-4 py-3 text-[12px] text-[color:var(--cl-foreground)]'
          ].join(' ')}
        >
          <ShieldCheck size={14} className="shrink-0 text-[color:var(--cl-primary)]" />
          <span>
            Managed by your organization: Ask/chat uses{' '}
            <strong>{PROVIDERS[askChatPolicy.provider as ProviderId]?.label ?? askChatPolicy.provider}</strong> (
            {askChatPolicy.model}
            ), set on the Operator portal. The policy picks the model; quick asks stay on the fast model.
          </span>
        </div>
      )}

      {/* AI from your CLI: Claude Code CLI and Codex CLI, first so auto-setup is the first thing offered */}
      <AccountSection onSignOut={onSignOut} />

      {/* API keys detect the provider automatically. Saved cards enable a provider, pick its model, and recheck the key. */}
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
        onActivate={(id) => (id === 'cloudflare' ? connectCloudflare() : activateSaved(id))}
      />

      <DustSignInCard settings={settings} patch={patch} clearKey={clearKey} refresh={refresh} />

      <CliIntegration settings={settings} patch={patch} />

      {/* Dust: Métis's primary brain (your Second Brain agents). Single dedicated Dust section. */}
      <DustSetup
        settings={settings}
        patch={patch}
        saveKey={saveKey}
        recoverEncryptedProfile={recoverEncryptedProfile}
        clearKey={clearKey}
        active={provider === 'dust'}
      />

      <CodingLevelSetting settings={settings} patch={patch} />
      <SpeakerIdSection settings={settings} patch={patch} />

      {/* Backups & limits: the resilience layer when a provider runs out of tokens or credit. */}
      <ResilienceSection settings={settings} patch={patch} />

      {/* Cloudflare login stays on its own section, reachable without a provider tile. */}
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
            This key came with Metis rather than from you, so you have no copy of it. You can put it back from this card
            afterwards.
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
              className={['w-full', ctl, settings.managedKeys.includes('cloudflareAccountId') ? 'opacity-60' : ''].join(
                ' '
              )}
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
              className={['w-full', ctl, settings.managedKeys.includes('cfAiGatewayId') ? 'opacity-60' : ''].join(' ')}
            />
          </label>
          <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Account-scoped base URL (.../accounts/&lt;id&gt;/ai/v1) also works; when the Worker proxy URL has no account
            path, set the account id here.
          </p>
        </div>
      </Section>

      {/* Thinking mode: applies to whatever is active (raw model tiers, or your two Dust agents) */}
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
            ? provider === 'dust'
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
    <Section title="Backups & limits" icon={ShieldCheck}>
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
              <ProviderLogoOrb id={p} size={18} />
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
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
}): JSX.Element {
  const provider = settings.provider
  const cliConnected = settings.cliConnected ?? {}
  const [cliBusy, setCliBusy] = useState(false)
  const [cliError, setCliError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // MQA-062: opening the tab re-checks the real CLI session (main: zero-token status probe, throttled) and connects a
  // CLI that signed in since the last start; the returned snapshot reaches this panel before the next poll.
  const sessionCheckedRef = useRef(false)
  useEffect(() => {
    if (sessionCheckedRef.current) return
    sessionCheckedRef.current = true
    void Promise.resolve(window.toto.cliVerifySessions?.()).catch(() => undefined)
  }, [])

  const applyCliPatch = async (p: Partial<PublicSettings>): Promise<PublicSettings> => {
    if (mountedRef.current) {
      setCliBusy(true)
      setCliError(null)
    }
    try {
      const updated = await patch(p)
      return updated ?? settings
    } catch (err) {
      if (mountedRef.current) {
        setCliError(err instanceof Error && err.message ? err.message : 'Could not update CLI settings. Try again.')
      }
      return settings
    } finally {
      if (mountedRef.current) setCliBusy(false)
    }
  }

  const anyCli = CLI_PROVIDER_IDS.some((id) => !!cliConnected[id])
  const priorityLocked = settings.managedKeys.includes('providerPriority')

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
    void applyCliPatch(next)
  }

  return (
    <Section title="AI from your CLI" chip="Local install" icon={Link2}>
      <div className="flex flex-col gap-3">
        <AiConnectCard settings={settings} patch={applyCliPatch} variant="settings" onDisconnect={disconnectCli} />
        {cliError && (
          <p role="alert" className="m-0 text-[11px] text-[color:var(--cl-destructive)]">
            {cliError}
          </p>
        )}
        {/* CLI-vs-API priority — only meaningful once a CLI is connected alongside an API provider. */}
        {anyCli && (
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
              <span className="font-medium text-[color:var(--cl-foreground)]">Priority</span>
              {' · '}
              {effectiveProviderPriority(settings) === 'cli'
                ? 'Connected CLI first, then your API key.'
                : 'API key first, then a CLI.'}
            </span>
            <div
              role="radiogroup"
              aria-label="Provider priority"
              className="flex shrink-0 items-center rounded-[8px] border border-[var(--cl-border)] p-0.5"
            >
              {(['cli', 'api'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  role="radio"
                  disabled={cliBusy || priorityLocked}
                  aria-checked={effectiveProviderPriority(settings) === opt}
                  onClick={() => void applyCliPatch({ providerPriority: opt })}
                  className={[
                    'no-drag cl-focus rounded-[6px] px-3 py-1 text-[12px] font-medium disabled:opacity-50',
                    'transition-colors motion-reduce:transition-none',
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
