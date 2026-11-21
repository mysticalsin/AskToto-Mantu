import { useId } from 'react'
import { MessageSquare } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { PORTAL_CF_DEEPSEEK_FLASH, PORTAL_CF_DEEPSEEK_PRO } from '@shared/ask-routing'
import { interactiveSurfaceModel } from '@shared/interactive-surface-model'
import { isOpusModelId, PROVIDERS, type ProviderId } from '@shared/providers'
import { ctl } from '../../ui/ctl'
import { ManagedChip } from '../../ui/ManagedChip'
import { ToggleRow } from '../../ui/Toggle'
import { registerCoachSettings, type CoachSettingsProps } from '../settings/coach-settings-slot'

function companyModels(
  provider: string,
  saved?: Partial<Record<string, string>> | null,
  think?: Partial<Record<string, string>> | null
): { regular: string; heavier: string } | null {
  const pinned = (saved?.[provider] || '').trim()
  const pinnedThink = (think?.[provider] || '').trim()
  if (provider === 'cloudflare' && !pinned) {
    const heavier = pinnedThink && !isOpusModelId(pinnedThink) ? pinnedThink : PORTAL_CF_DEEPSEEK_PRO
    return { regular: PORTAL_CF_DEEPSEEK_FLASH, heavier }
  }
  const def = PROVIDERS[provider as ProviderId]
  if (!def && !pinned) return null
  const regular = pinned || def?.fastModel || def?.defaultModel || ''
  if (!regular || isOpusModelId(regular)) return null
  const heavierRaw = pinnedThink || def?.thinkModel || regular
  return { regular, heavier: isOpusModelId(heavierRaw) ? regular : heavierRaw }
}

/** The processor a person sees. Never the raw provider id. */
export function processorLabel(id: string): string {
  return PROVIDERS[id as ProviderId]?.label ?? id
}

/** The model the live coach and the top bar share for this seat. */
export function cloudCoachModel(settings: PublicSettings, prompt = ''): string {
  const provider = settings.provider || ''
  const company = provider === 'claude-cli' ? 'cloudflare' : provider
  const models = companyModels(company, settings.providerModels, settings.providerModelsThinking)
  const picked = interactiveSurfaceModel({
    extraHardThinking: settings.extraHardThinking,
    cliConnected: provider !== 'openai' && settings.cliConnected?.['claude-cli'] === true,
    companyProvider: models ? company : null,
    companyModels: models,
    thinkingMode: settings.thinkingMode,
    prompt
  })
  if (!picked.ok) return picked.error
  const label = PROVIDERS[picked.provider as keyof typeof PROVIDERS]?.label ?? picked.provider
  return `${label} · ${picked.model}`
}

export function LiveCoachSettings({ settings, patch }: CoachSettingsProps): JSX.Element {
  const quietTitleId = useId()
  const quietHelpId = useId()
  return (
    <div className="flex flex-col gap-2">
      <ToggleRow
        label="Extra hard thinking"
        desc="Uses a stronger model for the coach and top bar. Slower, deeper answers."
        on={settings.extraHardThinking}
        onChange={(v) => patch({ extraHardThinking: v })}
        disabled={settings.managedKeys.includes('extraHardThinking')}
      />
      <ToggleRow
        label="Auto-answer"
        desc="Draft a reply the moment they ask a question."
        on={settings.autoSuggest}
        onChange={(v) => patch({ autoSuggest: v })}
        disabled={settings.managedKeys.includes('autoSuggest')}
        icon={MessageSquare}
      />
      <label className="flex items-center justify-between gap-3 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
        <span className="flex items-center gap-2">
          Auto-answer cooldown · {settings.suggestEverySec}s
          <ManagedChip keys={settings.managedKeys} k="suggestEverySec" />
        </span>
        <input
          type="range"
          aria-label="Auto-answer cooldown"
          min={5}
          max={120}
          step={5}
          value={settings.suggestEverySec}
          disabled={settings.managedKeys.includes('suggestEverySec')}
          onChange={(e) => patch({ suggestEverySec: Number(e.target.value) })}
          className={[
            'no-drag accent-[var(--cl-primary)]',
            settings.managedKeys.includes('suggestEverySec') ? 'opacity-60' : ''
          ].join(' ')}
        />
      </label>
      <ToggleRow
        label="Instant suggestions"
        desc="Pre-generate what to say next while a meeting is live so it appears instantly."
        on={settings.instantSuggestions}
        onChange={(v) => patch({ instantSuggestions: v })}
        disabled={settings.managedKeys.includes('instantSuggestions')}
      />
      <label className="flex flex-col gap-1 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
        <span className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          <span id={quietTitleId}>Quiet mode</span> <ManagedChip keys={settings.managedKeys} k="quietMode" />
        </span>
        <span id={quietHelpId}>Stay quiet during calls and screen sharing</span>
        <select
          aria-labelledby={quietTitleId}
          aria-describedby={quietHelpId}
          value={settings.quietMode}
          onChange={(e) => patch({ quietMode: e.target.value as PublicSettings['quietMode'] })}
          disabled={settings.managedKeys.includes('quietMode')}
          className={'w-full ' + ctl}
        >
          <option value="off">Off</option>
          <option value="calls-and-screen-sharing">During calls and screen sharing</option>
          <option value="always">Always</option>
        </select>
      </label>
      <p className="m-0 px-1 text-[13px] text-[color:var(--cl-foreground)]">Cloud coach</p>
      <p className="m-0 px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{cloudCoachModel(settings)}</p>
    </div>
  )
}

registerCoachSettings(LiveCoachSettings)
