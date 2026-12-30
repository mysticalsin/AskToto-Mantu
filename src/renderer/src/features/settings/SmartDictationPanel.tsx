import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import {
  DEFAULT_POLISH_LEVELS,
  DICTATION_POLISH_LEVELS,
  type CustomSpokenRule,
  type DictationPolishLevel,
  type DictationPolishLevels,
  type DictationSettings,
  type SmartLinkRule,
  type VoiceSnippetRule
} from '@shared/dictation-options'
import { safeHref } from '@shared/safe-url'
import { ctl } from '../../ui/ctl'
import { ToggleRow } from '../../ui/Toggle'

const POLISH_LABELS: Record<DictationPolishLevel, string> = {
  verbatim: 'Verbatim',
  clean: 'Clean',
  polished: 'Polished'
}

const SURFACE_FIELDS: ReadonlyArray<{
  readonly key: keyof Pick<DictationPolishLevels, 'chat' | 'email' | 'code'>
  readonly label: string
}> = [
  { key: 'chat', label: 'Chat' },
  { key: 'email', label: 'Email' },
  { key: 'code', label: 'Code' }
]

const SUB_LABEL = 'text-[11px] font-medium text-[color:var(--cl-muted-foreground)]'
const BTN_CLS =
  'no-drag cl-focus inline-flex items-center justify-center gap-1 rounded-md border border-[var(--cl-border)] px-2 py-1 text-[11px] font-medium text-[color:var(--cl-foreground)] disabled:cursor-not-allowed disabled:opacity-50'

export function SmartDictationPanel({
  dictation,
  disabled,
  managed,
  managedKeys: managedKeysProp,
  describedBy,
  onChange
}: {
  dictation: DictationSettings
  disabled: boolean
  managed: boolean
  managedKeys?: readonly string[]
  describedBy?: string
  onChange: (next: Partial<DictationSettings>) => void
}): JSX.Element {
  const managedKeys = managedKeysProp ?? (managed ? ['voiceActions'] : [])
  const patch = (next: { voiceActions: Partial<DictationSettings> }): void => onChange(next.voiceActions)
  const polish: DictationPolishLevels = { ...DEFAULT_POLISH_LEVELS, ...(dictation.polishLevels ?? {}) }
  const smartLinks: readonly SmartLinkRule[] = dictation.smartLinks ?? []
  const voiceSnippets: readonly VoiceSnippetRule[] = dictation.voiceSnippets ?? []
  const customSpokenRules: readonly CustomSpokenRule[] = dictation.customSpokenRules ?? []

  const [addingSpokenRule, setAddingSpokenRule] = useState(false)
  const [addingSmartLink, setAddingSmartLink] = useState(false)
  const [addingVoiceSnippet, setAddingVoiceSnippet] = useState(false)

  const [linkTrigger, setLinkTrigger] = useState('')
  const [linkLabel, setLinkLabel] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkRefused, setLinkRefused] = useState(false)

  const [snippetTrigger, setSnippetTrigger] = useState('')
  const [snippetExpansion, setSnippetExpansion] = useState('')

  const [spokenPhrase, setSpokenPhrase] = useState('')
  const [writtenForm, setWrittenForm] = useState('')

  const addSpokenRule = (): void => {
    const spoken = spokenPhrase.trim()
    const written = writtenForm.trim()
    if (!spoken || !written) return
    const id = `rule-${spoken
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 32)}-${Date.now().toString(36)}`
    const next = [
      ...customSpokenRules.filter((r) => r.spoken.toLowerCase() !== spoken.toLowerCase()),
      { id, spoken, written, enabled: true }
    ].slice(0, 100)
    onChange({ customSpokenRules: next })
    setSpokenPhrase('')
    setWrittenForm('')
    setAddingSpokenRule(false)
  }

  const toggleSpokenRule = (id: string): void => {
    onChange({
      customSpokenRules: customSpokenRules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r))
    })
  }

  const removeSpokenRule = (id: string): void => {
    onChange({ customSpokenRules: customSpokenRules.filter((r) => r.id !== id) })
  }

  const addSmartLink = (): void => {
    const trigger = linkTrigger.trim()
    const label = linkLabel.trim()
    const url = linkUrl.trim()
    if (!trigger || !label || !url) return
    // Dictation skips any other address, so it would never be typed.
    if (!safeHref(url)) {
      setLinkRefused(true)
      return
    }
    const next = [
      ...smartLinks.filter((r) => r.trigger.toLowerCase() !== trigger.toLowerCase()),
      { trigger, label, url }
    ].slice(0, 50)
    onChange({ smartLinks: next })
    setLinkTrigger('')
    setLinkLabel('')
    setLinkUrl('')
    setAddingSmartLink(false)
  }

  const removeSmartLink = (index: number): void => {
    onChange({ smartLinks: smartLinks.filter((_, i) => i !== index) })
  }

  const addVoiceSnippet = (): void => {
    const trigger = snippetTrigger.trim()
    const expansion = snippetExpansion.trim()
    if (!trigger || !expansion) return
    const next = [
      ...voiceSnippets.filter((r) => r.trigger.toLowerCase() !== trigger.toLowerCase()),
      { trigger, expansion }
    ].slice(0, 50)
    onChange({ voiceSnippets: next })
    setSnippetTrigger('')
    setSnippetExpansion('')
    setAddingVoiceSnippet(false)
  }

  const removeVoiceSnippet = (index: number): void => {
    onChange({ voiceSnippets: voiceSnippets.filter((_, i) => i !== index) })
  }

  return (
    <div
      className="mt-1 flex flex-col gap-1.5 border-t border-[var(--cl-border)] px-1 pt-2 pb-1"
      data-smart-dictation-panel
    >
      <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Smart dictation</div>

      <ToggleRow
        label="Pause media while dictating"
        on={dictation.mediaAutoPause === true}
        onChange={(v) => patch({ voiceActions: { mediaAutoPause: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Audio quality alerts"
        on={dictation.audioHealthAlerts !== false}
        onChange={(v) => patch({ voiceActions: { audioHealthAlerts: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Smart spacing and casing"
        on={dictation.smartSpacing !== false}
        onChange={(v) => patch({ voiceActions: { smartSpacing: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Smart auto-lists"
        on={dictation.autoLists !== false}
        onChange={(v) => patch({ voiceActions: { autoLists: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Fast streaming pre-decode"
        on={dictation.fastStreamingPreDecode !== false}
        onChange={(v) => patch({ voiceActions: { fastStreamingPreDecode: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Continuous hands-free (HotMic)"
        on={dictation.continuousHotMic === true}
        onChange={(v) => patch({ voiceActions: { continuousHotMic: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Fact-guarded AI polish"
        on={dictation.factGuardedPolish === true}
        onChange={(v) => patch({ voiceActions: { factGuardedPolish: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />

      <div className="flex flex-col gap-1.5 py-1">
        <span className="text-[12px] text-[color:var(--cl-foreground)]">Formatting style</span>
        <div className="grid grid-cols-3 gap-1.5">
          {SURFACE_FIELDS.map(({ key, label }) => (
            <div key={key} className="flex flex-col gap-1">
              <label htmlFor={`dictation-polish-${key}`} className={SUB_LABEL}>
                {label}
              </label>
              <select
                id={`dictation-polish-${key}`}
                value={polish[key]}
                disabled={disabled}
                aria-describedby={describedBy}
                onChange={(e) =>
                  onChange({
                    polishLevels: {
                      ...polish,
                      [key]: e.target.value as DictationPolishLevel
                    }
                  })
                }
                className={'w-full ' + ctl}
              >
                {DICTATION_POLISH_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {POLISH_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <label htmlFor="dictation-email-signoff" className="text-[12px] text-[color:var(--cl-foreground)]">
            Email sign-off
          </label>
          <input
            id="dictation-email-signoff"
            type="text"
            maxLength={120}
            value={dictation.emailSignOff ?? ''}
            disabled={disabled}
            placeholder="Optional"
            aria-describedby={describedBy}
            onChange={(e) => onChange({ emailSignOff: e.target.value })}
            className={'w-48 ' + ctl}
          />
        </div>
      </div>

      <ToggleRow
        label="Transform highlighted text"
        on={dictation.selectionTransform !== false}
        onChange={(v) => patch({ voiceActions: { selectionTransform: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Recover interrupted clips"
        on={dictation.clipRecovery !== false}
        onChange={(v) => patch({ voiceActions: { clipRecovery: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />
      <ToggleRow
        label="Voice insights"
        on={dictation.voiceInsights !== false}
        onChange={(v) => patch({ voiceActions: { voiceInsights: v } })}
        disabled={managedKeys.includes('voiceActions') || disabled}
        describedBy={describedBy}
        managedChip={managed}
      />

      <div className="flex flex-col gap-1.5 pt-1" data-custom-spoken-rules-editor>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[color:var(--cl-foreground)]">Custom spoken rules</span>
          <button type="button" disabled={disabled} onClick={() => setAddingSpokenRule((v) => !v)} className={BTN_CLS}>
            {addingSpokenRule ? (
              'Cancel'
            ) : (
              <>
                <Plus size={12} aria-hidden />
                Add
              </>
            )}
          </button>
        </div>
        {customSpokenRules.map((rule) => (
          <div
            key={rule.id}
            className="flex items-center justify-between gap-2 rounded-md border border-[var(--cl-border)] px-2 py-1 text-[11px]"
          >
            <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[color:var(--cl-foreground)]">
              <input
                type="checkbox"
                checked={rule.enabled !== false}
                disabled={disabled}
                aria-label={`Toggle spoken rule ${rule.spoken}`}
                onChange={() => toggleSpokenRule(rule.id)}
                className="no-drag accent-[var(--cl-primary)]"
              />
              <span className={rule.enabled === false ? 'truncate opacity-55' : 'truncate'}>
                {rule.spoken} -&gt; {rule.written}
              </span>
            </label>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove spoken rule ${rule.spoken}`}
              onClick={() => removeSpokenRule(rule.id)}
              className="no-drag cl-focus text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)] disabled:opacity-50"
            >
              <Trash2 size={12} aria-hidden />
            </button>
          </div>
        ))}
        {addingSpokenRule && (
          <div className="grid grid-cols-[1fr_1fr_auto] gap-1">
            <input
              type="text"
              value={spokenPhrase}
              disabled={disabled}
              placeholder="Spoken (e.g. q four)"
              aria-label="Custom rule spoken phrase"
              onChange={(e) => setSpokenPhrase(e.target.value)}
              className={ctl}
            />
            <input
              type="text"
              value={writtenForm}
              disabled={disabled}
              placeholder="Written (e.g. Q4)"
              aria-label="Custom rule written form"
              onChange={(e) => setWrittenForm(e.target.value)}
              className={ctl}
            />
            <button
              type="button"
              disabled={disabled || !spokenPhrase.trim() || !writtenForm.trim()}
              onClick={addSpokenRule}
              className={BTN_CLS}
            >
              <Plus size={12} aria-hidden />
              Add
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5 pt-1" data-smart-links-editor>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[color:var(--cl-foreground)]">Smart links</span>
          <button type="button" disabled={disabled} onClick={() => setAddingSmartLink((v) => !v)} className={BTN_CLS}>
            {addingSmartLink ? (
              'Cancel'
            ) : (
              <>
                <Plus size={12} aria-hidden />
                Add
              </>
            )}
          </button>
        </div>
        {smartLinks.map((rule, index) => (
          <div
            key={`${rule.trigger}-${index}`}
            className="flex items-center justify-between gap-2 rounded-md border border-[var(--cl-border)] px-2 py-1 text-[11px]"
          >
            <span className="min-w-0 flex-1 truncate text-[color:var(--cl-foreground)]">
              {rule.trigger} ({rule.label})
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove smart link ${rule.trigger}`}
              onClick={() => removeSmartLink(index)}
              className="no-drag cl-focus text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)] disabled:opacity-50"
            >
              <Trash2 size={12} aria-hidden />
            </button>
          </div>
        ))}
        {addingSmartLink && (
          <div className="grid grid-cols-[1fr_1fr_1.4fr_auto] gap-1">
            <input
              type="text"
              value={linkTrigger}
              disabled={disabled}
              placeholder="Trigger phrase"
              aria-label="Smart link trigger"
              onChange={(e) => setLinkTrigger(e.target.value)}
              className={ctl}
            />
            <input
              type="text"
              value={linkLabel}
              disabled={disabled}
              placeholder="Label"
              aria-label="Smart link label"
              onChange={(e) => setLinkLabel(e.target.value)}
              className={ctl}
            />
            <input
              type="url"
              value={linkUrl}
              disabled={disabled}
              placeholder="https://..."
              aria-label="Smart link URL"
              onChange={(e) => {
                setLinkUrl(e.target.value)
                setLinkRefused(false)
              }}
              className={ctl}
            />
            <button
              type="button"
              disabled={disabled || !linkTrigger.trim() || !linkLabel.trim() || !linkUrl.trim()}
              onClick={addSmartLink}
              className={BTN_CLS}
            >
              <Plus size={12} aria-hidden />
              Add
            </button>
          </div>
        )}
        {addingSmartLink && linkRefused && (
          <p role="alert" className={SUB_LABEL}>
            That is not a web address. Start it with https://, http:// or mailto:.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5 pt-1" data-voice-snippets-editor>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[color:var(--cl-foreground)]">Voice snippets</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setAddingVoiceSnippet((v) => !v)}
            className={BTN_CLS}
          >
            {addingVoiceSnippet ? (
              'Cancel'
            ) : (
              <>
                <Plus size={12} aria-hidden />
                Add
              </>
            )}
          </button>
        </div>
        {voiceSnippets.map((rule, index) => (
          <div
            key={`${rule.trigger}-${index}`}
            className="flex items-center justify-between gap-2 rounded-md border border-[var(--cl-border)] px-2 py-1 text-[11px]"
          >
            <span className="min-w-0 flex-1 truncate text-[color:var(--cl-foreground)]">
              {rule.trigger}: {rule.expansion}
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove voice snippet ${rule.trigger}`}
              onClick={() => removeVoiceSnippet(index)}
              className="no-drag cl-focus text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)] disabled:opacity-50"
            >
              <Trash2 size={12} aria-hidden />
            </button>
          </div>
        ))}
        {addingVoiceSnippet && (
          <div className="grid grid-cols-[1fr_2fr_auto] gap-1">
            <input
              type="text"
              value={snippetTrigger}
              disabled={disabled}
              placeholder="Trigger phrase"
              aria-label="Voice snippet trigger"
              onChange={(e) => setSnippetTrigger(e.target.value)}
              className={ctl}
            />
            <input
              type="text"
              value={snippetExpansion}
              disabled={disabled}
              placeholder="Expanded text"
              aria-label="Voice snippet expansion"
              onChange={(e) => setSnippetExpansion(e.target.value)}
              className={ctl}
            />
            <button
              type="button"
              disabled={disabled || !snippetTrigger.trim() || !snippetExpansion.trim()}
              onClick={addVoiceSnippet}
              className={BTN_CLS}
            >
              <Plus size={12} aria-hidden />
              Add
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
