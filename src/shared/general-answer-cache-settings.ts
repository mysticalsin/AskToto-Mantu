import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * General question answer cache setting.
 * When enabled (default), repeated standalone general-knowledge questions can be answered
 * locally at 0 LLM tokens without sending a network request. Private, meeting, screen,
 * attachment, follow-up, and time-sensitive questions are always excluded.
 */
export const GeneralAnswerCacheSettingsShape = {
  generalAnswerCache: z.boolean().default(true)
}

export const GENERAL_ANSWER_CACHE_SETTINGS_DEFAULTS = {
  generalAnswerCache: true
}

export const GENERAL_ANSWER_CACHE_FEATURE = defineSettingsFeature({
  id: 'general-answer-cache',
  shape: GeneralAnswerCacheSettingsShape
})

export interface GeneralAnswerCacheStats {
  entries: number
  hits: number
  estimatedTokensSaved: number
}
