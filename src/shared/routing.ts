import { assessClaim, assessDifficulty } from './ask-difficulty'
import type { ModelTier } from './providers'

/**
 * Thinking-mode policy (per Tony): quick questions are Haiku-class, hard thinking is Sonnet-class, and nothing a
 * user waits on reaches Opus on its own.
 *  - 'auto'   -> BASE (Haiku, fastest) for everything short and ordinary, including a short email or a small
 *               function; THINK (Sonnet) only on real evidence of difficulty. Auto never picks DEEP.
 *  - 'always' -> "Deep thinking" is on: every answer uses the DEEP tier (the interactive guardrail still holds
 *               CLI and API keys to Sonnet).
 *  - 'never'  -> every answer uses the BASE model (Haiku, fastest and cheapest).
 * Live suggestions ('suggest') always use BASE regardless of mode: they must be real-time.
 */
export type ThinkingMode = 'auto' | 'always' | 'never'

/** Ask modes the router cares about (AskMode: 'answer' is the normal chat turn). */
export type RoutableMode = 'answer' | 'vision' | 'suggest' | 'summary' | 'recap' | string

/** True when the question itself shows it needs one step up. The rules live in ask-difficulty.ts. */
export function isHardQuestion(text: string): boolean {
  return assessDifficulty(text).tier === 'think'
}

/**
 * Pick the model tier for a request given the user's thinking-mode policy.
 * The user-facing prompt for chat/vision modes is in `prompt`.
 *  auto -> base (Haiku) for quick asks, think (Sonnet) only for a genuinely hard one; never deep.
 *  always -> deep (the user turned Deep thinking on). never -> base.
 */
export function routeTier(
  req: { mode: RoutableMode; prompt?: string; routeOn?: string; transcript?: string; kind?: string },
  mode: ThinkingMode
): ModelTier {
  // Live suggestions must be instant — never escalate.
  if (req.mode === 'suggest') return 'base'
  // A fact-check follows the question check on its claim. Never 'deep': users check live, mid-call.
  if (req.kind === 'factcheck') {
    if (mode === 'never') return 'base'
    return mode === 'always' ? 'think' : assessClaim(req.prompt ?? '').tier
  }
  if (mode === 'never') return 'base'
  if (mode === 'always') return 'deep' // explicit deep mode → the strongest model

  // auto:
  if (req.mode === 'recap') return 'think' // the post-meeting document — Sonnet's depth is plenty
  if (req.mode === 'summary') return 'base' // quick recap of a transcript — base is fine
  // chat / vision: quick by default, Sonnet-class only when the ask is genuinely hard.
  const prompt = req.routeOn ?? req.prompt ?? ''
  return isHardQuestion(prompt) ? 'think' : 'base'
}
