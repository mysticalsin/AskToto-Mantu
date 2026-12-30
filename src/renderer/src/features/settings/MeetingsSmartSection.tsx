import { useRef, useState } from 'react'
import { FileText, Plus, Radio, Trash2 } from 'lucide-react'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  SaveRecapTemplateInputSchema,
  type MeetingDetectionConfig,
  type RecapTemplate,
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
  /** Null: each recap follows its meeting mode. */
  selectedTemplateId?: string | null
  onUpdateConfig?: (patch: Partial<MeetingDetectionConfig>) => void | Promise<void>
  onSelectTemplate?: (templateId: string | null) => void | Promise<void>
  onSaveTemplate?: (input: SaveRecapTemplateInput) => void | Promise<void>
  onDeleteTemplate?: (id: string) => void | Promise<void>
}

/** Why a new template cannot be stored, in words, or null. The limits are the ones main enforces. */
function templateRefusal(input: SaveRecapTemplateInput, templates: RecapTemplate[]): string | null {
  const name = input.name.toLowerCase()
  if (!name || input.sections.length === 0) return 'Give the template a name and at least one section.'
  const parsed = SaveRecapTemplateInputSchema.safeParse(input)
  if (!parsed.success) {
    const [key, index] = parsed.error.issues[0].path
    if (key === 'name') return 'Use a name of up to 80 characters.'
    return index === undefined ? 'Use up to 16 sections.' : 'Keep each section to 100 characters or fewer.'
  }
  if (templates.some((t) => t.name.toLowerCase() === name)) return 'A template with this name already exists.'
  return null
}

const FIELD_CLS =
  'no-drag cl-focus rounded-md border border-[var(--cl-border)] bg-[var(--cl-background)] px-2 py-1 text-[12px] text-[color:var(--cl-foreground)]'

/**
 * Settings -> Meetings smart workflow cards:
 * 1. Auto-Detect Calls & Smart Auto-Stop (consent-first, never records silently)
 * 2. Recap Templates picker and inline custom template creator
 */
export function MeetingsSmartSection({
  config = DEFAULT_MEETING_DETECTION_CONFIG,
  configError = null,
  templates = [],
  selectedTemplateId = null,
  onUpdateConfig,
  onSelectTemplate,
  onSaveTemplate,
  onDeleteTemplate
}: MeetingsSmartSectionProps): JSX.Element {
  const [showTemplateForm, setShowTemplateForm] = useState(false)
  const [tplName, setTplName] = useState('')
  const [tplSections, setTplSections] = useState('')

  const [templateError, setTemplateError] = useState<string | null>(null)
  const saving = useRef(false)

  const attempt = async (work: () => void | Promise<void>, failed: string): Promise<boolean> => {
    setTemplateError(null)
    try {
      await work()
      return true
    } catch {
      setTemplateError(failed)
      return false
    }
  }

  const handleAddTemplate = async (): Promise<void> => {
    if (saving.current) return
    const input: SaveRecapTemplateInput = {
      name: tplName.trim(),
      description: 'Custom recap template',
      sections: tplSections
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      matchKeywords: []
    }
    const refusal = templateRefusal(input, templates)
    if (refusal) {
      setTemplateError(refusal)
      return
    }
    saving.current = true
    const saved = await attempt(() => onSaveTemplate?.(input), 'Could not save the template. Try again.')
    saving.current = false
    if (!saved) return
    setTplName('')
    setTplSections('')
    setShowTemplateForm(false)
  }

  const choose = (id: string | null): void =>
    void attempt(() => onSelectTemplate?.(id), 'Could not choose that template. Try again.')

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
            desc="Notifies you when a Teams, Zoom, Google Meet, Webex or Slack huddle call window opens. Nothing records until you press Listen. A Mac needs Screen Recording permission for this."
            on={config.autoDetectCalls}
            onChange={(v) => void onUpdateConfig?.({ autoDetectCalls: v })}
          />
          <WorkflowSwitchRow
            label="Smart auto-stop"
            desc="Stop recording cleanly after a call window closes or silence persists."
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

      <Section
        title="Recap templates"
        desc="New recaps use the template you pick. Otherwise each recap follows its meeting mode."
        icon={FileText}
      >
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={selectedTemplateId === null}
            onClick={() => choose(null)}
            className={`no-drag cl-focus rounded-lg border px-2.5 py-1.5 text-[12px] font-medium ${
              selectedTemplateId === null
                ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                : 'border-[var(--cl-border)] bg-white/[0.04] text-[color:var(--cl-muted-foreground)]'
            }`}
          >
            Match the meeting mode
          </button>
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
                  aria-pressed={active}
                  onClick={() => choose(tpl.id)}
                  className="no-drag cl-focus text-left font-medium"
                >
                  {tpl.name}
                </button>
                {!tpl.builtIn && (
                  <button
                    type="button"
                    aria-label={`Delete template ${tpl.name}`}
                    onClick={() =>
                      void attempt(() => onDeleteTemplate?.(tpl.id), 'Could not delete that template. Try again.')
                    }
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
            onClick={() => {
              setTemplateError(null)
              setShowTemplateForm((open) => !open)
            }}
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
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setTemplateError(null)
                  setShowTemplateForm(false)
                }}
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
        {templateError && (
          <p role="alert" className="mt-1.5 text-[11px] text-[color:var(--color-danger)]">
            {templateError}
          </p>
        )}
      </Section>
    </div>
  )
}
