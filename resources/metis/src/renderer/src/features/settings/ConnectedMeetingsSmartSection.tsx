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

export function ConnectedMeetingsSmartSection(): JSX.Element {
  const [config, setConfig] = useState<MeetingDetectionConfig>(DEFAULT_MEETING_DETECTION_CONFIG)
  const [templates, setTemplates] = useState<RecapTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState('topics')
  const [rules, setRules] = useState<AutoFilingRule[]>([])

  const refresh = useCallback(async () => {
    const api = window.toto?.meetingWorkflows
    if (!api || typeof api.getDetectionConfig !== 'function') return
    const [cfg, tpls, ruleList] = await Promise.all([
      api.getDetectionConfig().catch(() => DEFAULT_MEETING_DETECTION_CONFIG),
      typeof api.listRecapTemplates === 'function' ? api.listRecapTemplates().catch(() => []) : Promise.resolve([]),
      typeof api.listAutoFilingRules === 'function' ? api.listAutoFilingRules().catch(() => []) : Promise.resolve([])
    ])
    setConfig(cfg)
    setTemplates(tpls)
    setRules(ruleList)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <MeetingsSmartSection
      config={config}
      templates={templates}
      selectedTemplateId={selectedTemplateId}
      rules={rules}
      onUpdateConfig={async (patch) => {
        const next = await window.toto?.meetingWorkflows?.updateDetectionConfig(patch).catch(() => null)
        if (next) setConfig(next)
      }}
      onSelectTemplate={(id) => setSelectedTemplateId(id)}
      onSaveTemplate={async (input: SaveRecapTemplateInput) => {
        await window.toto?.meetingWorkflows?.saveRecapTemplate(input).catch(() => null)
        await refresh()
      }}
      onDeleteTemplate={async (id) => {
        await window.toto?.meetingWorkflows?.deleteRecapTemplate(id).catch(() => null)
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
