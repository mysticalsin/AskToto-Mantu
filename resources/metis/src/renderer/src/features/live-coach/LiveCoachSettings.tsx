import { useId } from 'react'
import { MessageSquare } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { PROVIDERS, applyInteractiveGuardrail, resolveModelTier } from '@shared/providers'
import { routeTier } from '@shared/routing'
import { ctl } from '../../ui/ctl'
import { ManagedChip } from '../../ui/ManagedChip'
import { ToggleRow } from '../../ui/Toggle'
import { registerCoachSettings, type CoachSettingsProps } from '../settings/coach-settings-slot'

/** The model the live coach actually calls. Suggest stays on the fast tier, never Opus. */
export function cloudCoachModel(settings: PublicSettings): string {
  const tier = routeTier({ mode: 'suggest' }, settings.thinkingMode)
  const guarded = applyInteractiveGuardrail(
    settings.provider,
    tier,
    resolveModelTier(
      settings.provider,
      settings.providerModels,
      settings.providerModelsThinking,
      tier,
      settings.providerModelsDeep
    )
  )
  if (/opus/i.test(guarded)) return PROVIDERS[settings.provider].fastModel ?? ''
  return guarded
}

export function LiveCoachSettings({ settings, patch }: CoachSettingsProps): JSX.Element {
  const quietTitleId = useId()
  const quietHelpId = useId()
  return (
    <div className="flex flex-col gap-2">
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
      <p className="m-0 px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">
        {PROVIDERS[settings.provider].label} · {cloudCoachModel(settings)}
      </p>
    </div>
  )
}

registerCoachSettings(LiveCoachSettings)
