/**
 * cli-extra-providers.ts: registry entry and model tiers for the Gemini CLI login.
 * Same rules as the other CLI providers: no key, the user's own login, quick = a small fast model and
 * think/deep = the next tier up, never the most expensive one on a path where someone is waiting.
 */
import type { ProviderDef } from './providers'

export const GEMINI_CLI_BASE_MODEL = 'gemini-2.5-flash'
export const GEMINI_CLI_THINK_MODEL = 'gemini-2.5-pro'

const gemini: ProviderDef = {
  id: 'gemini-cli',
  label: 'Gemini · Google CLI',
  blurb: 'Routes through your existing Gemini CLI sign-in, no separate API key.',
  kind: 'cli',
  tier: 'cli',
  baseUrl: '',
  models: [GEMINI_CLI_BASE_MODEL, GEMINI_CLI_THINK_MODEL],
  defaultModel: GEMINI_CLI_BASE_MODEL,
  fastModel: GEMINI_CLI_BASE_MODEL,
  thinkModel: GEMINI_CLI_THINK_MODEL,
  keyHint: '',
  keyPattern: '',
  vision: false,
  keyUrl: ''
}

export const EXTRA_CLI_PROVIDERS = { 'gemini-cli': gemini } as const satisfies Record<string, ProviderDef>
