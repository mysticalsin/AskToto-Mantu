import { useCallback, useEffect, useState } from 'react'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  type MeetingDetectionConfig,
  type RecapTemplate,
  type SaveRecapTemplateInput
} from '@shared/meeting-workflows'
import { MeetingsSmartSection } from './MeetingsSmartSection'

export function ConnectedMeetingsSmartSection(): JSX.Element {
  const [config, setConfig] = useState<MeetingDetectionConfig>(DEFAULT_MEETING_DETECTION_CONFIG)
  const [configError, setConfigError] = useState<string | null>(null)
  const [templates, setTemplates] = useState<RecapTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const api = window.toto?.meetingWorkflows
    if (!api || typeof api.getDetectionConfig !== 'function') return
    const [cfg, tpls, chosenId] = await Promise.all([
      api.getDetectionConfig().catch(() => DEFAULT_MEETING_DETECTION_CONFIG),
      typeof api.listRecapTemplates === 'function' ? api.listRecapTemplates().catch(() => []) : Promise.resolve([]),
      typeof api.getDefaultRecapTemplate === 'function'
        ? api.getDefaultRecapTemplate().catch(() => null)
        : Promise.resolve(null)
    ])
    setConfig(cfg)
    setTemplates(tpls)
    setSelectedTemplateId(chosenId)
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
      // A refusal is thrown on, so the section can say that nothing changed.
      onSelectTemplate={async (id) => {
        const raw = await window.toto?.meetingWorkflows?.setDefaultRecapTemplate(id)
        await refresh()
        if (!(raw as { ok?: boolean } | undefined)?.ok) throw new Error('template not chosen')
      }}
      onSaveTemplate={async (input: SaveRecapTemplateInput) => {
        const saved = await window.toto?.meetingWorkflows?.saveRecapTemplate(input)
        if (!saved) throw new Error('template not saved')
        await refresh()
      }}
      onDeleteTemplate={async (id) => {
        const result = await window.toto?.meetingWorkflows?.deleteRecapTemplate(id)
        await refresh()
        if (!result?.ok) throw new Error('template not deleted')
      }}
    />
  )
}
