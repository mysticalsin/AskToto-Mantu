/**
 * operator-paid-models.ts: the model ids an Operator-paid ask sends. The Operator's Worker is not in this
 * repository, so which ids it accepts is unknown: these asks keep the ids the app sent before the ladder, unless
 * the Operator's own policy names a model (the caller then skips this).
 */
import { MODEL_LADDER, type Effort } from './model-ladder'

interface PaidIds {
  base: string
  think: string
  deep: string
  /** Deep work no one waits on (it sends no effort), where that differs from an interactive deep ask. */
  background?: string
}

const same = (id: string): PaidIds => ({ base: id, think: id, deep: id })

const PAID: Readonly<Record<string, PaidIds | undefined>> = {
  anthropic: {
    base: 'claude-haiku-4-5-20251001',
    think: 'claude-sonnet-4-6',
    deep: 'claude-sonnet-4-6',
    background: 'claude-opus-4-8'
  },
  openai: { base: 'gpt-4o-mini', think: 'gpt-4o', deep: 'gpt-4o' },
  nvidia: { base: 'meta/llama-3.1-8b-instruct', think: 'deepseek-ai/deepseek-r1', deep: 'deepseek-ai/deepseek-r1' },
  deepseek: { base: 'deepseek-v4-flash', think: 'deepseek-v4-pro', deep: 'deepseek-v4-pro' },
  minimax: { base: 'abab6.5s-chat', think: 'MiniMax-Text-01', deep: 'MiniMax-Text-01' },
  kimi: same('kimi-for-coding'),
  openrouter: same('openai/gpt-4o-mini'),
  groq: { base: 'llama-3.1-8b-instant', think: 'llama-3.3-70b-versatile', deep: 'llama-3.3-70b-versatile' },
  mistral: { base: 'mistral-small-latest', think: 'mistral-large-latest', deep: 'mistral-large-latest' },
  grok: { base: 'grok-3-mini', think: 'grok-4', deep: 'grok-4' },
  gemini: { base: 'gemini-2.5-flash', think: 'gemini-2.5-pro', deep: 'gemini-2.5-pro' }
}

/** Saved ids the app used to rewrite before sending. */
const REWRITTEN: Readonly<Record<string, string>> = {
  'deepseek-chat': 'deepseek-v4-flash',
  'deepseek-reasoner': 'deepseek-v4-flash',
  'deepseek/deepseek-chat': 'deepseek/deepseek-v4-flash',
  'deepseek/deepseek-reasoner': 'deepseek/deepseek-v4-flash'
}

const STEPS = ['base', 'think', 'deep'] as const

export function operatorPaidModel(provider: string, model: string, effort?: Effort): string {
  const ladder = MODEL_LADDER[provider]
  const paid = PAID[provider]
  const steps = ladder ? STEPS.filter((s) => ladder[s].ids[0] === model) : []
  if (!ladder || !paid || !steps.length) return REWRITTEN[model] ?? model
  if (effort === undefined) {
    const step = steps[steps.length - 1]!
    return step === 'deep' ? (paid.background ?? paid.deep) : paid[step]
  }
  return paid[steps.find((s) => ladder[s].effort === effort) ?? steps[0]!]
}
