/** Everything the score script needs from the app, so a run goes through the shipped request, prompt and checks. */
export { createCoachAnalyzeFn } from '../../src/main/features/live-coach/coach-call'
export { normalizeQuote, verifyAnalysis } from '../../src/shared/live-coach/analysis'
export { applyAnalysis, coachStep, initialCoachState } from '../../src/shared/live-coach/engine'
export { sayWordCount } from '../../src/shared/live-coach/grounded'
export { verifyInsight } from '../../src/shared/live-coach/insight-verify'
export { meetingLang } from '../../src/shared/live-coach/language'
export { BACKSTOP_WORDS, hasUrgentSignal, recentWindow, wordsSince } from '../../src/shared/live-coach/trigger'
export { DEFAULT_SETTINGS } from '../../src/shared/ipc'
