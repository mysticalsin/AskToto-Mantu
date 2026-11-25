import { needsDeepCodingTier } from './coding-level'
import type { ModelTier } from './providers'

/**
 * Thinking-mode policy (per Tony): quick questions are Haiku-class, hard thinking is Sonnet-class, and nothing a
 * user waits on reaches Opus on its own.
 *  - 'auto'   -> BASE (Haiku, fastest) for everything short and ordinary, including a short email or a small
 *               function; THINK (Sonnet) only for a genuinely hard ask (multi-step reasoning, analysis, long
 *               input, engineering depth). Auto never picks DEEP.
 *  - 'always' -> "Deep thinking" is on: every answer uses the DEEP tier (the interactive guardrail still holds
 *               CLI and API keys to Sonnet).
 *  - 'never'  -> every answer uses the BASE model (Haiku, fastest and cheapest).
 * Live suggestions ('suggest') always use BASE regardless of mode: they must be real-time.
 */
export type ThinkingMode = 'auto' | 'always' | 'never'

/** Ask modes the router cares about (AskMode: 'answer' is the normal chat turn). */
export type RoutableMode = 'answer' | 'vision' | 'suggest' | 'summary' | 'recap' | string

// The renderer's own prompt-builders (withContext/buildWhatNextPrompt/buildExplainPrompt/
// buildSpotlightRefPrompt in shared/quick-actions.ts + App.tsx) all wrap INJECTED grounding material —
// the live meeting transcript or on-screen text, up to ~3000 chars — in a `"""..."""` fence. That
// convention is specific to this app (a bare human question essentially never contains literal `"""`),
// so stripping it before measuring length lets the length heuristic judge the user's own question
// instead of whatever context was bolted on for grounding.
const stripInjectedContext = (t: string): string => t.replace(/"""[\s\S]*?"""/g, ' ').trim()

/** Past this many characters of the user's own words the ask is a long document or a layered brief. */
const LONG_ASK_CHARS = 500

/**
 * Heuristic: does this ask genuinely need Sonnet-class thinking? Deterministic and zero-latency (no extra model
 * call). Short, ordinary requests (a two-line email, a small function, a translation, a definition, a table, a
 * rewrite) are NOT hard: Haiku answers them well and several seconds sooner. Escalate only for:
 *  - a long input or a layered, multi-sentence brief,
 *  - formal math or proof work,
 *  - engineering depth (debugging, architecture, concurrency, performance, schema or migration design),
 *  - analysis (compare, evaluate, assess, critique, trade-offs, root cause) and explicit "think harder" cues.
 */
export function isHardQuestion(text: string): boolean {
  const t = (text || '').trim()
  if (!t) return false
  // Strip injected context ONCE, up front, and judge every check below against the user's own question only
  // (see stripInjectedContext above): an injected transcript or screen block must not raise a trivial question.
  const stripped = stripInjectedContext(t)
  if (stripped.length > LONG_ASK_CHARS) return true
  // Pasted code to work on (a fence plus real content) is a review or debug job, not a one-liner.
  if (/```/.test(stripped) && stripped.length > 200) return true
  // A layered brief: several sentences and not trivially short.
  if ((stripped.match(/[.!?]+(?:\s|$)/g) || []).length >= 3 && stripped.length > 200) return true

  const lower = stripped.toLowerCase()
  const engineeringDepth =
    /\b(debug(?:ging)?|stack ?trace|race condition|deadlock|memory leak|segfault|null pointer|architecture|design pattern|refactor|big-?o|time complexity|concurren\w+|optimi[sz]e|performance|latency|throughput|benchmark|schema design|data model|migrat(?:e|ion)|root cause)\b|\bdesign (?:the |a |an )?(?:[\w-]+ )?(?:system|schema|database|service)\b/
  if (engineeringDepth.test(lower)) return true
  if (/\b(prove|theorem|proof|derivative|integral|calculus|eigen\w*|np-hard|combinatori\w*)\b/.test(lower)) return true
  const analysis =
    /\b(analy[sz]e|analysis|evaluate|assess|critique|trade-?offs?|pros and cons|weigh|strategi[sz]e|forecast|diagnose|compare|comparison)\b/
  if (analysis.test(lower)) return true
  if (
    /\b(think (?:hard|harder|deeply|step)|reason through|in depth|in-depth|thoroughly|rigorous(?:ly)?|detailed (?:plan|analysis|report))\b/.test(
      lower
    )
  ) {
    return true
  }
  return false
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
  // chat / vision: quick by default, Sonnet-class only when the ask is genuinely hard.
  const prompt = req.routeOn ?? req.prompt ?? ''
  // A complex coding ask (design, concurrency, migration) earns think; a plain snippet stays quick.
  return isHardQuestion(prompt) || needsDeepCodingTier(prompt) ? 'think' : 'base'
}
