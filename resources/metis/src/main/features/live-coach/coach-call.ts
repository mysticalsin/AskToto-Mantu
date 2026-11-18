/**
 * coach-call.ts: the one routed model call behind the live coach checklist.
 *
 * Modelled on the translation call: the capability router decides, the shared provider loop runs it, every failure is a
 * typed result and meeting text is never logged.
 */
import type { CoachAnalyzeRequest, CoachAnalyzeResult, CoachModelOutput } from '@shared/live-coach/analysis'
import type { ChecklistItem } from '@shared/live-coach/types'
import type { ModelPolicyDocument } from '@shared/model-policy'
import type { RunImportedRecapDeps } from '../../import-recap'

export interface CoachCallDeps extends RunImportedRecapDeps {
  /** The verified fleet policy, or null when the organisation has none. */
  getPolicy(): ModelPolicyDocument | null
}

export function coachSystemPrompt(_open: readonly ChecklistItem[]): string {
  return ''
}

export function parseCoachReply(_reply: string): CoachModelOutput | null {
  return null
}

export function createCoachAnalyzeFn(
  _deps: CoachCallDeps
): (request: CoachAnalyzeRequest, signal: AbortSignal) => Promise<CoachAnalyzeResult> {
  return async () => ({ kind: 'failed' })
}
