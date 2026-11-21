import { isHardQuestion, isHeavyQuestion } from './routing'

/** CLI aliases Tony named. The API catalog ids stay on the Anthropic key path. */
export const CLI_HAIKU = 'claude-haiku-4-5'
export const CLI_SONNET = 'claude-sonnet-4-6'
export const API_HAIKU = 'claude-haiku-4-5-20251001'
export const API_SONNET = 'claude-sonnet-4-6'

export type CliFailure = 'missing' | 'logged-out' | 'exit' | 'timeout' | 'rate-limit'
export type SurfaceTier = 'regular' | 'heavier'
export type SurfacePath = 'cli' | 'anthropic' | 'company'

export interface CompanyModels {
  regular: string
  heavier: string
}

export interface InteractiveRouteInput {
  extraHardThinking?: boolean
  cliConnected?: boolean
  cliFailure?: CliFailure | null
  hasAnthropicKey?: boolean
  companyProvider?: string | null
  companyModels?: CompanyModels | null
  tier?: 'base' | 'think' | 'deep'
  mode?: string
  prompt?: string
}

export type InteractiveRoute =
  | { ok: true; route: SurfacePath; provider: string; model: string; tier: SurfaceTier }
  | { ok: false; error: string }

const NONE: InteractiveRoute = {
  ok: false,
  error: 'No model is available for this. Add a provider in Settings. Nothing was sent.'
}

/** Heavier from the existing signals, plus summary and proposal-style asks. Never a reason to pick Opus. */
export function heavierTask(input: InteractiveRouteInput): boolean {
  if (input.extraHardThinking === true) return true
  if (input.tier === 'think' || input.tier === 'deep') return true
  if (input.mode === 'summary') return true
  const prompt = input.prompt ?? ''
  if (isHardQuestion(prompt) || isHeavyQuestion(prompt)) return true
  return /\b(proposal|bid|rfp)\b/i.test(prompt)
}

/** Classify a CLI failure from a content-free error string. */
export function cliFailureKind(message: string): CliFailure | null {
  const text = message.toLowerCase()
  if (text.includes('timeout') || text.includes('timed out')) return 'timeout'
  if (text.includes('rate limit') || text.includes('rate-limit') || text.includes('usage limit')) return 'rate-limit'
  if (text.includes('not logged') || text.includes('signed out') || text.includes('no longer signed')) return 'logged-out'
  if (text.includes('not found') || text.includes('not installed') || text.includes('enoent')) return 'missing'
  if (text.includes('exit') || text.includes('non-zero')) return 'exit'
  if (/\b429\b/.test(text)) return 'rate-limit'
  if (/\b401\b/.test(text) || /\b500\b/.test(text)) return 'exit'
  return null
}

function family(heavier: boolean, path: SurfacePath): string {
  if (path === 'cli') return heavier ? CLI_SONNET : CLI_HAIKU
  if (path === 'anthropic') return heavier ? API_SONNET : API_HAIKU
  return ''
}

/**
 * One pure decision for the coach and the top bar.
 * CLI when it is up. Then a saved Anthropic key. Then the company provider.
 * Nothing available: an error, and the caller sends nothing.
 */
export function interactiveSurfaceModel(input: InteractiveRouteInput = {}): InteractiveRoute {
  const heavier = heavierTask(input)
  const tier: SurfaceTier = heavier ? 'heavier' : 'regular'
  if (input.cliConnected === true && !input.cliFailure) {
    return { ok: true, route: 'cli', provider: 'claude-cli', model: family(heavier, 'cli'), tier }
  }
  if (input.hasAnthropicKey === true) {
    return { ok: true, route: 'anthropic', provider: 'anthropic', model: family(heavier, 'anthropic'), tier }
  }
  if (input.companyProvider && input.companyModels) {
    return {
      ok: true,
      route: 'company',
      provider: input.companyProvider,
      model: heavier ? input.companyModels.heavier : input.companyModels.regular,
      tier
    }
  }
  return NONE
}
