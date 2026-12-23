import { wantsDepth } from './ask-difficulty'
import type { ModelTier } from './providers'

/**
 * Thinking-mode policy (per Tony): quick questions are Haiku-class, hard thinking is Sonnet-class, and nothing a
 * user waits on reaches Opus on its own.
 *  - 'auto'   -> BASE (Haiku, fastest) for everything short and ordinary, including a short email or a small
 *               function; THINK (Sonnet) only when the person asks for depth. A hard question also starts
 *               on BASE, and that model hands it over (step-up-signal.ts). Auto never picks DEEP.
 *  - 'always' -> "Deep thinking" is on: every answer uses the DEEP tier (the interactive guardrail still holds
 *               CLI and API keys to Sonnet).
 *  - 'never'  -> every answer uses the BASE model (Haiku, fastest and cheapest).
 * Live suggestions ('suggest') always use BASE regardless of mode: they must be real-time.
 */
export type ThinkingMode = 'auto' | 'always' | 'never'

/** Ask modes the router cares about (AskMode: 'answer' is the normal chat turn). */
export type RoutableMode = 'answer' | 'vision' | 'suggest' | 'summary' | 'recap' | string

/** True when the person asked for depth; difficulty is judged by the cheap model, not from the words. */
export function isHardQuestion(text: string): boolean {
  return wantsDepth(text)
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
  // Fact-checks need a STRONG model, not the strongest+slowest: 'deep' meant 10-15s to a verdict on the
  // Dust deep agent (and interactive Opus on Anthropic). Think-tier (Sonnet-class) verdicts are just as
  // reliable for claim-checking and land in a fraction of the time — users fact-check LIVE, mid-call.
  if (req.kind === 'factcheck') return mode === 'never' ? 'base' : 'think'
  if (mode === 'never') return 'base'
  if (mode === 'always') return 'deep' // explicit deep mode → the strongest model

  // auto:
  if (req.mode === 'recap') return 'think' // the post-meeting document — Sonnet's depth is plenty
  if (req.mode === 'summary') return 'base' // quick recap of a transcript — base is fine
  // chat / vision: quick by default, Sonnet-class only when the person asks for depth.
  const prompt = req.routeOn ?? req.prompt ?? ''
  return isHardQuestion(prompt) ? 'think' : 'base'
}
