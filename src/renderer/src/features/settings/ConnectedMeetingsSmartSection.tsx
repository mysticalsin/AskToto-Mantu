import { useCallback, useEffect, useState } from 'react'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  type AutoFilingRule,
  type MeetingDetectionConfig,
  type RecapTemplate,
  type SaveAutoFilingRuleInput,
  type SaveRecapTemplateInput
} from '@shared/meeting-workflows'
import { MeetingsSmartSection } from './MeetingsSmartSection'

export const DEFAULT_RECAP_TEMPLATE_STORAGE_KEY = 'metis.meetings.defaultRecapTemplate'
const DEFAULT_RECAP_TEMPLATE_ID = 'topics'

type OptionalTemplatePreferenceApi = {
  getDefaultRecapTemplate?: () => Promise<string | null | undefined>
  setDefaultRecapTemplate?: (templateId: string) => Promise<unknown>
}

function readSavedRecapTemplateId(): string {
  try {
    const saved = globalThis.localStorage?.getItem(DEFAULT_RECAP_TEMPLATE_STORAGE_KEY)?.trim()
    return saved || DEFAULT_RECAP_TEMPLATE_ID
  } catch {
    return DEFAULT_RECAP_TEMPLATE_ID
  }
}

function writeSavedRecapTemplateId(templateId: string): void {
  try {
    globalThis.localStorage?.setItem(DEFAULT_RECAP_TEMPLATE_STORAGE_KEY, templateId)
  } catch {
    /* storage unavailable */
  }
}

export function ConnectedMeetingsSmartSection(): JSX.Element {
  const [config, setConfig] = useState<MeetingDetectionConfig>(DEFAULT_MEETING_DETECTION_CONFIG)
  const [configError, setConfigError] = useState<string | null>(null)
  const [templates, setTemplates] = useState<RecapTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => readSavedRecapTemplateId())
  const [rules, setRules] = useState<AutoFilingRule[]>([])

  const persistTemplateId = useCallback((id: string) => {
    setSelectedTemplateId(id)
    writeSavedRecapTemplateId(id)
    const wfApi = window.toto?.meetingWorkflows as OptionalTemplatePreferenceApi | undefined
    if (typeof wfApi?.setDefaultRecapTemplate === 'function') {
      void wfApi.setDefaultRecapTemplate(id).catch(() => undefined)
    }
  }, [])

  const refresh = useCallback(async () => {
    const api = window.toto?.meetingWorkflows
    if (!api || typeof api.getDetectionConfig !== 'function') return
    const prefApi = api as OptionalTemplatePreferenceApi
    const [cfg, tpls, ruleList, remoteTemplateId] = await Promise.all([
      api.getDetectionConfig().catch(() => DEFAULT_MEETING_DETECTION_CONFIG),
      typeof api.listRecapTemplates === 'function' ? api.listRecapTemplates().catch(() => []) : Promise.resolve([]),
      typeof api.listAutoFilingRules === 'function' ? api.listAutoFilingRules().catch(() => []) : Promise.resolve([]),
      typeof prefApi.getDefaultRecapTemplate === 'function'
        ? prefApi.getDefaultRecapTemplate().catch(() => null)
        : Promise.resolve(null)
    ])
    setConfig(cfg)
    setTemplates(tpls)
    setRules(ruleList)
    const preferred =
      typeof remoteTemplateId === 'string' && remoteTemplateId.trim()
        ? remoteTemplateId.trim()
        : readSavedRecapTemplateId()
    if (tpls.length > 0) {
      const exists = tpls.some((t) => t.id === preferred)
      const resolved = exists ? preferred : (tpls.find((t) => t.id === DEFAULT_RECAP_TEMPLATE_ID)?.id ?? tpls[0].id)
      setSelectedTemplateId(resolved)
      writeSavedRecapTemplateId(resolved)
    } else if (preferred) {
      setSelectedTemplateId(preferred)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <MeetingsSmartSection
      config={config}
      configError={configError}
      templates={templates}
      selectedTemplateId={selectedTemplateId}
      rules={rules}
      onUpdateConfig={async (patch) => {
        setConfigError(null)
        let previous: MeetingDetectionConfig | null = null
        setConfig((prev) => {
          previous = prev
          return { ...prev, ...patch }
        })
        try {
          const raw = await window.toto?.meetingWorkflows?.updateDetectionConfig(patch)
          const next =
            raw && typeof raw === 'object' && 'config' in raw
              ? (raw as unknown as { ok?: boolean; config: MeetingDetectionConfig })
              : null
          if (next && next.ok === false) {
            throw new Error('Could not save call detection setting.')
          }
          const resolved = next ? next.config : raw
          if (
            resolved &&
            typeof resolved.autoDetectCalls === 'boolean' &&
            typeof resolved.smartAutoStop === 'boolean'
          ) {
            setConfig(resolved)
          }
        } catch {
          if (previous) setConfig(previous)
          setConfigError('Could not save that change. Try again.')
        }
      }}
      onSelectTemplate={persistTemplateId}
      onSaveTemplate={async (input: SaveRecapTemplateInput) => {
        await window.toto?.meetingWorkflows?.saveRecapTemplate(input).catch(() => null)
        await refresh()
      }}
      onDeleteTemplate={async (id) => {
        await window.toto?.meetingWorkflows?.deleteRecapTemplate(id).catch(() => null)
        if (id === selectedTemplateId) {
          persistTemplateId(DEFAULT_RECAP_TEMPLATE_ID)
        }
        await refresh()
      }}
      onSaveRule={async (input: SaveAutoFilingRuleInput) => {
        await window.toto?.meetingWorkflows?.saveAutoFilingRule(input).catch(() => null)
        await refresh()
      }}
      onToggleRule={async (rule, enabled) => {
        await window.toto?.meetingWorkflows
          ?.saveAutoFilingRule({
            id: rule.id,
            matchType: rule.matchType,
            pattern: rule.pattern,
            targetFolder: rule.targetFolder,
            tags: rule.tags,
            enabled
          })
          .catch(() => null)
        await refresh()
      }}
      onDeleteRule={async (id) => {
        await window.toto?.meetingWorkflows?.deleteAutoFilingRule(id).catch(() => null)
        await refresh()
      }}
    />
  )
}
