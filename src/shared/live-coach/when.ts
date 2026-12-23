import { findDatePhrase } from './checklist'
import { duePhrase } from './grounded'

/** The words that say when, as spoken ("by Friday", "tomorrow"), or null. */
export const whenPhrase = (text: string): string | null => findDatePhrase(text) ?? duePhrase(text)
