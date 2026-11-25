/**
 * cli-extra-providers.ts: registry entry and model tiers for the Gemini CLI login.
 * Same rules as the other CLI providers: no key, the user's own login, quick = a small fast model and
 * think/deep = the next tier up, never the most expensive one on a path where someone is waiting.
 */
export const GEMINI_CLI_BASE_MODEL = 'gemini-2.5-flash'
export const GEMINI_CLI_THINK_MODEL = 'gemini-2.5-pro'

// Typed by PROVIDERS (Record<ProviderId, ProviderDef>), not here: importing the type would make a cycle with
// providers.ts.
const gemini = {
  id: 'gemini-cli' as const,
  label: 'Gemini · Google CLI',
  blurb: 'Routes through your existing Gemini CLI sign-in, no separate API key.',
  kind: 'cli' as const,
  tier: 'cli' as const,
  baseUrl: '',
  models: [GEMINI_CLI_BASE_MODEL, GEMINI_CLI_THINK_MODEL] as string[],
  defaultModel: GEMINI_CLI_BASE_MODEL,
  fastModel: GEMINI_CLI_BASE_MODEL,
  thinkModel: GEMINI_CLI_THINK_MODEL,
  keyHint: '',
  keyPattern: '',
  vision: false,
  keyUrl: ''
}

export const EXTRA_CLI_PROVIDERS = { 'gemini-cli': gemini }
