/**
 * cli-extra-providers.ts: registry entries and model tiers for the Gemini CLI and Cursor agent logins.
 * Same rules as the other CLI providers: no key, the user's own login, quick = a small fast model and
 * think/deep = the next tier up, never the most expensive one on a path where someone is waiting.
 */
import type { ProviderDef } from './providers'

export const GEMINI_CLI_BASE_MODEL = 'gemini-2.5-flash'
export const GEMINI_CLI_THINK_MODEL = 'gemini-2.5-pro'
/** Cursor's own Composer models (listed by `cursor-agent --list-models`), fast for quick and the full one above. */
export const CURSOR_CLI_BASE_MODEL = 'composer-2.5-fast'
export const CURSOR_CLI_THINK_MODEL = 'composer-2.5'

const cli = (id: 'gemini-cli' | 'cursor-cli', label: string, blurb: string, fast: string, think: string): ProviderDef => ({
  id,
  label,
  blurb,
  kind: 'cli',
  tier: 'cli',
  baseUrl: '',
  models: [fast, think],
  defaultModel: fast,
  fastModel: fast,
  thinkModel: think,
  keyHint: '',
  keyPattern: '',
  vision: false,
  keyUrl: ''
})

export const EXTRA_CLI_PROVIDERS = {
  'gemini-cli': cli(
    'gemini-cli',
    'Gemini · Google CLI',
    'Routes through your existing Gemini CLI sign-in, no separate API key.',
    GEMINI_CLI_BASE_MODEL,
    GEMINI_CLI_THINK_MODEL
  ),
  'cursor-cli': cli(
    'cursor-cli',
    'Cursor agent · CLI',
    'Routes through your existing Cursor sign-in, no separate API key.',
    CURSOR_CLI_BASE_MODEL,
    CURSOR_CLI_THINK_MODEL
  )
} as const satisfies Record<string, ProviderDef>
