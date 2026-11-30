import { useEffect, type Dispatch, type SetStateAction } from 'react'
import type { RecapExport } from '@shared/ipc'
import type { NextStepPhase } from '../../lib/review-push-memory'

export function nextStepDescription(
  item: RecapExport['actionItems'][number],
  meeting: { title?: string; date?: string } | null | undefined,
  startedAt?: number
): string {
  const lines = [
    item.text,
    '',
    `From meeting: ${meeting?.title || 'Untitled meeting'} (${meeting?.date || new Date(startedAt ?? Date.now()).toISOString()})`
  ]
  if (item.owner) lines.push(`Owner: ${item.owner}`)
  if (item.dueDateText) lines.push(`Mentioned due: ${item.dueDateText}`)
  return lines.join('\n')
}

export function useNextStepLoader(input: {
  recapText: string
  streaming: boolean
  nextStepsOpen: boolean
  nextStepsLoading: boolean
  nextStepsData: RecapExport['actionItems'] | null
  nextStepsSource: string | null
  ensureClickupDest: () => void
  setNextStepsOpen: Dispatch<SetStateAction<boolean>>
  setNextStepsLoading: Dispatch<SetStateAction<boolean>>
  setNextStepsFetchError: Dispatch<SetStateAction<string | null>>
  setNextStepsData: Dispatch<SetStateAction<RecapExport['actionItems'] | null>>
  setNextStepsSource: Dispatch<SetStateAction<string | null>>
  setItemChecked: Dispatch<SetStateAction<Record<number, boolean>>>
  setItemTitle: Dispatch<SetStateAction<Record<number, string>>>
  setStepStatus: Dispatch<SetStateAction<Record<string, { phase: NextStepPhase; error: string | null }>>>
}): { loadNextSteps: () => Promise<void>; openNextSteps: () => Promise<void> } {
  const loadNextSteps = async (): Promise<void> => {
    input.setNextStepsLoading(true)
    input.setNextStepsFetchError(null)
    try {
      const source = input.recapText
      const parsed = await window.toto.exportRecapJson(source)
      input.setNextStepsData(parsed.actionItems)
      input.setNextStepsSource(source)
      input.setItemChecked(Object.fromEntries(parsed.actionItems.map((_, index) => [index, true])))
      input.setItemTitle(Object.fromEntries(parsed.actionItems.map((item, index) => [index, item.text])))
      input.setStepStatus({})
    } catch (error) {
      input.setNextStepsFetchError(
        error instanceof Error ? error.message : 'Could not read action items from this recap.'
      )
    } finally {
      input.setNextStepsLoading(false)
    }
  }

  const openNextSteps = async (): Promise<void> => {
    input.setNextStepsOpen(true)
    input.ensureClickupDest()
    if (input.nextStepsLoading || (input.nextStepsData && input.nextStepsSource === input.recapText)) return
    await loadNextSteps()
  }

  useEffect(() => {
    if (!input.nextStepsOpen || input.nextStepsLoading || input.streaming) return
    if (input.nextStepsSource !== null && input.nextStepsSource !== input.recapText) void loadNextSteps()
  }, [input.recapText, input.nextStepsOpen, input.nextStepsLoading, input.nextStepsSource, input.streaming])

  return { loadNextSteps, openNextSteps }
}
