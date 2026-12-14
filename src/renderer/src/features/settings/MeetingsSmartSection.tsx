import { useState } from 'react'
import { FileText, FolderTree, Plus, Radio, Trash2 } from 'lucide-react'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  type AutoFilingMatchType,
  type AutoFilingRule,
  type MeetingDetectionConfig,
  type RecapTemplate,
  type SaveAutoFilingRuleInput,
  type SaveRecapTemplateInput
} from '@shared/meeting-workflows'
import { Section } from '../../ui/Section'
import { Toggle } from '../../ui/Toggle'

function WorkflowSwitchRow({
  label,
  desc,
  on,
  onChange
}: {
  label: string
  desc?: string
  on: boolean
  onChange: (v: boolean) => void
}): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">{label}</div>
        {desc && <div className="mt-0.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{desc}</div>}
      </div>
      <Toggle on={on} onChange={onChange} label={label} />
    </div>
  )
}

export interface MeetingsSmartSectionProps {
  config?: MeetingDetectionConfig
  configError?: string | null
  templates?: RecapTemplate[]
  selectedTemplateId?: string
  rules?: AutoFilingRule[]
  onUpdateConfig?: (patch: Partial<MeetingDetectionConfig>) => void | Promise<void>
  onSelectTemplate?: (templateId: string) => void
  onSaveTemplate?: (input: SaveRecapTemplateInput) => void | Promise<void>
  onDeleteTemplate?: (id: string) => void | Promise<void>
  onSaveRule?: (input: SaveAutoFilingRuleInput) => void | Promise<void>
  onToggleRule?: (rule: AutoFilingRule, enabled: boolean) => void | Promise<void>
  onDeleteRule?: (id: string) => void | Promise<void>
}

const MATCH_LABELS: Record<AutoFilingMatchType, string> = {
  person: 'Person',
  company: 'Company',
  series: 'Series',
  title: 'Title'
}

const FIELD_CLS =
  'no-drag cl-focus rounded-md border border-[var(--cl-border)] bg-[var(--cl-background)] px-2 py-1 text-[12px] text-[color:var(--cl-foreground)]'

/**
 * Settings -> Meetings smart workflow cards:
 * 1. Auto-Detect Calls & Smart Auto-Stop (consent-first, never records silently)
 * 2. Recap Templates picker and inline custom template creator
 * 3. Smart Auto-Filing rules (Person > Company > Series > Title)
 */
export function MeetingsSmartSection({
  config = DEFAULT_MEETING_DETECTION_CONFIG,
  configError = null,
  templates = [],
  selectedTemplateId = 'topics',
  rules = [],
  onUpdateConfig,
  onSelectTemplate,
  onSaveTemplate,
  onDeleteTemplate,
  onSaveRule,
  onToggleRule,
  onDeleteRule
}: MeetingsSmartSectionProps): JSX.Element {
  const [showTemplateForm, setShowTemplateForm] = useState(false)
  const [tplName, setTplName] = useState('')
  const [tplSections, setTplSections] = useState('')
  const [tplKeywords, setTplKeywords] = useState('')

  const [showRuleForm, setShowRuleForm] = useState(false)
  const [ruleType, setRuleType] = useState<AutoFilingMatchType>('person')
  const [rulePattern, setRulePattern] = useState('')
  const [ruleFolder, setRuleFolder] = useState('')
  const [ruleTags, setRuleTags] = useState('')

  const handleAddTemplate = async (): Promise<void> => {
    const name = tplName.trim()
    const sections = tplSections
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const matchKeywords = tplKeywords
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)
    if (!name || sections.length === 0) return
    await onSaveTemplate?.({ name, description: 'Custom recap template', sections, matchKeywords })
    setTplName('')
    setTplSections('')
    setTplKeywords('')
    setShowTemplateForm(false)
  }

  const handleAddRule = async (): Promise<void> => {
    const pattern = rulePattern.trim()
    const targetFolder = ruleFolder.trim()
    const tags = ruleTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    if (!pattern || !targetFolder) return
    await onSaveRule?.({ matchType: ruleType, pattern, targetFolder, tags, enabled: true })
    setRulePattern('')
    setRuleFolder('')
    setRuleTags('')
    setShowRuleForm(false)
  }

  return (
    <div className="flex flex-col gap-3">
      <Section
        title="Call detection & smart stop"
        desc="Metis only prompts when a call is detected and never starts recording silently."
        notice="consent"
        icon={Radio}
      >
        <div className="flex flex-col gap-1">
          <WorkflowSwitchRow
            label="Auto-detect calls"
            desc="Detect Teams, Zoom, Google Meet, Webex, or Slack Huddles and show a Start Listen prompt."
            on={config.autoDetectCalls}
            onChange={(v) => void onUpdateConfig?.({ autoDetectCalls: v })}
          />
          <WorkflowSwitchRow
            label="Smart auto-stop"
            desc="Stop recording cleanly after a call window closes, audio ends, or silence persists."
            on={config.smartAutoStop}
            onChange={(v) => void onUpdateConfig?.({ smartAutoStop: v })}
          />
          {config.smartAutoStop && (
            <div className="mt-1 grid grid-cols-2 gap-2 rounded-lg bg-white/[0.04] px-3 py-2.5">
              <label className="flex flex-col gap-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
                <span>Silence failsafe (min)</span>
                <select
                  aria-label="Silence failsafe minutes"
                  value={config.silenceStopMinutes}
                  onChange={(e) => void onUpdateConfig?.({ silenceStopMinutes: Number(e.target.value) })}
                  className={FIELD_CLS}
                >
                  {[5, 10, 15, 20, 30].map((min) => (
                    <option key={min} value={min}>
                      {min} min
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
                <span>Rejoin grace (sec)</span>
                <select
                  aria-label="Rejoin grace seconds"
                  value={config.rejoinGraceSeconds}
                  onChange={(e) => void onUpdateConfig?.({ rejoinGraceSeconds: Number(e.target.value) })}
                  className={FIELD_CLS}
                >
                  {[30, 60, 90, 120, 180].map((sec) => (
                    <option key={sec} value={sec}>
                      {sec} sec
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {configError && (
            <p role="alert" className="mt-1 text-[11px] text-[color:var(--color-danger)]">
              {configError}
            </p>
          )}
        </div>
      </Section>

      <Section title="Recap templates" icon={FileText}>
        <div className="flex flex-wrap gap-1.5">
          {templates.map((tpl) => {
            const active = tpl.id === selectedTemplateId
            return (
              <div
                key={tpl.id}
                className={[
                  'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] transition-colors',
                  active
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                    : 'border-[var(--cl-border)] bg-white/[0.04] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
                ].join(' ')}
              >
                <button
                  type="button"
                  onClick={() => onSelectTemplate?.(tpl.id)}
                  className="no-drag cl-focus text-left font-medium"
                >
                  {tpl.name}
                </button>
                {!tpl.builtIn && (
                  <button
                    type="button"
                    aria-label={`Delete template ${tpl.name}`}
                    onClick={() => void onDeleteTemplate?.(tpl.id)}
                    className="no-drag cl-focus rounded p-0.5 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-destructive)]"
                  >
                    <Trash2 size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
          <button
            type="button"
            onClick={() => setShowTemplateForm((open) => !open)}
            className="no-drag cl-focus inline-flex items-center gap-1 rounded-lg border border-dashed border-[var(--cl-border)] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.06]"
          >
            <Plus size={12} aria-hidden="true" /> New template
          </button>
        </div>

        {showTemplateForm && (
          <div className="mt-2.5 flex flex-col gap-2 rounded-lg border border-[var(--cl-border)] bg-white/[0.03] p-3">
            <input
              type="text"
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="Template name (e.g. Architecture Review)"
              aria-label="Template name"
              className={FIELD_CLS}
            />
            <input
              type="text"
              value={tplSections}
              onChange={(e) => setTplSections(e.target.value)}
              placeholder="Sections separated by commas (Context, Decisions, Risks)"
              aria-label="Template sections"
              className={FIELD_CLS}
            />
            <input
              type="text"
              value={tplKeywords}
              onChange={(e) => setTplKeywords(e.target.value)}
              placeholder="Auto-match keywords (optional, e.g. arch, adr)"
              aria-label="Template keywords"
              className={FIELD_CLS}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTemplateForm(false)}
                className="no-drag cl-focus rounded-md bg-white/[0.06] px-2.5 py-1 text-[11px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAddTemplate()}
                className="no-drag cl-focus rounded-md bg-[var(--cl-primary)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--cl-primary-foreground)] hover:opacity-90"
              >
                Save template
              </button>
            </div>
          </div>
        )}
      </Section>

      <Section title="Smart auto-filing" icon={FolderTree}>
        <div className="flex flex-col gap-2">
          {rules.length === 0 ? (
            <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">No rules yet.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {rules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-2.5 py-2 text-[12px]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="rounded bg-[var(--cl-primary-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[color:var(--color-accent-text)]">
                      {MATCH_LABELS[rule.matchType]}
                    </span>
                    <span className="truncate font-medium text-[color:var(--cl-foreground)]">{rule.pattern}</span>
                    <span className="text-[color:var(--cl-muted-foreground)]">-&gt;</span>
                    <span className="truncate text-[color:var(--cl-muted-foreground)]">{rule.targetFolder}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onToggleRule?.(rule, !rule.enabled)}
                      className="no-drag cl-focus rounded bg-white/[0.06] px-2 py-0.5 text-[11px] text-[color:var(--cl-foreground)] hover:bg-white/[0.12]"
                    >
                      {rule.enabled ? 'On' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete rule ${rule.pattern}`}
                      onClick={() => void onDeleteRule?.(rule.id)}
                      className="no-drag cl-focus rounded p-1 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-destructive)]"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => setShowRuleForm((open) => !open)}
              className="no-drag cl-focus inline-flex items-center gap-1 rounded-lg border border-dashed border-[var(--cl-border)] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.06]"
            >
              <Plus size={12} aria-hidden="true" /> {showRuleForm ? 'Cancel' : 'New rule'}
            </button>
          </div>

          {showRuleForm && (
            <div className="mt-1 grid grid-cols-2 gap-1.5 rounded-lg border border-[var(--cl-border)] bg-white/[0.03] p-2.5">
              <select
                aria-label="Rule match type"
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as AutoFilingMatchType)}
                className={FIELD_CLS}
              >
                {(['person', 'company', 'series', 'title'] as const).map((t) => (
                  <option key={t} value={t}>
                    {MATCH_LABELS[t]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={rulePattern}
                onChange={(e) => setRulePattern(e.target.value)}
                placeholder="Match pattern (e.g. acme.com)"
                aria-label="Rule pattern"
                className={FIELD_CLS}
              />
              <input
                type="text"
                value={ruleFolder}
                onChange={(e) => setRuleFolder(e.target.value)}
                placeholder="Target folder (e.g. Clients/Acme)"
                aria-label="Rule target folder"
                className={FIELD_CLS}
              />
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={ruleTags}
                  onChange={(e) => setRuleTags(e.target.value)}
                  placeholder="Tags (comma list)"
                  aria-label="Rule tags"
                  className={`min-w-0 flex-1 ${FIELD_CLS}`}
                />
                <button
                  type="button"
                  onClick={() => void handleAddRule()}
                  className="no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--cl-primary)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--cl-primary-foreground)] hover:opacity-90"
                >
                  <Plus size={11} aria-hidden="true" /> Add
                </button>
              </div>
            </div>
          )}
          {configError && (
            <p role="alert" className="mt-1 text-[11px] text-[color:var(--color-danger)]">
              {configError}
            </p>
          )}
        </div>
      </Section>
    </div>
  )
}
