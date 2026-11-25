import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import { applyInteractiveGuardrail, PROVIDERS } from '@shared/providers'
import { CLI_PROVIDER_IDS, isCliProviderId } from '@shared/ask-routing'
import { CLI_CONFIGS, cliEnv } from './cli'
import { EXTRA_CLI_CONFIGS } from './cli-extra-adapters'

const SECRET_PROMPT = 'SECRET-TRANSCRIPT-TEXT'

describe('Gemini CLI and Cursor agent adapters', () => {
  it('are registered beside Claude Code and Codex, in the auto-pick order', () => {
    expect([...CLI_PROVIDER_IDS]).toEqual(['claude-cli', 'codex-cli', 'gemini-cli', 'cursor-cli'])
    expect(isCliProviderId('gemini-cli') && isCliProviderId('cursor-cli')).toBe(true)
    expect(CLI_CONFIGS['gemini-cli']).toBe(EXTRA_CLI_CONFIGS['gemini-cli'])
    expect(CLI_CONFIGS['cursor-cli']).toBe(EXTRA_CLI_CONFIGS['cursor-cli'])
    expect(PROVIDERS['gemini-cli'].kind).toBe('cli')
    expect(PROVIDERS['cursor-cli'].tier).toBe('cli')
  })

  it('keep the transcript out of argv (stdin only), pin the model and run in a throwaway cwd', () => {
    for (const id of ['gemini-cli', 'cursor-cli'] as const) {
      const cfg = CLI_CONFIGS[id]!
      const args = cfg.buildArgs({ model: 'some-model' })
      expect(args.join(' ')).not.toContain(SECRET_PROMPT)
      expect(args).toContain('some-model')
      expect(cfg.useTmpCwd).toBe(true)
      // an empty model can never inherit the person's own (possibly premium) default
      expect(cfg.buildArgs({ model: '' })).toContain(PROVIDERS[id].fastModel)
    }
    expect(CLI_CONFIGS['cursor-cli']!.buildArgs({ model: 'm' })).toEqual(expect.arrayContaining(['-p', '--mode', 'ask']))
  })

  it('stream every output line as answer text', () => {
    expect(CLI_CONFIGS['gemini-cli']!.parseLine('Hello')).toBe('Hello\n')
    expect(CLI_CONFIGS['cursor-cli']!.parseLine('World')).toBe('World\n')
  })

  it('status is zero-token: cursor-agent status, and a login-file check for Gemini (no status command)', () => {
    expect(CLI_CONFIGS['cursor-cli']!.statusArgs).toEqual(['status'])
    expect(CLI_CONFIGS['gemini-cli']!.statusArgs).toBeUndefined()
    expect(typeof CLI_CONFIGS['gemini-cli']!.loginPresent).toBe('function')
  })

  it('scrub the env so the person’s own login is used, never a key left in the environment', () => {
    vi.stubEnv('GEMINI_API_KEY', 'k')
    vi.stubEnv('GOOGLE_API_KEY', 'k')
    vi.stubEnv('CURSOR_API_KEY', 'k')
    vi.stubEnv('CURSOR_API_ENDPOINT', 'https://example.invalid')
    const g = cliEnv('gemini-cli')
    expect(g.GEMINI_API_KEY).toBeUndefined()
    expect(g.GOOGLE_API_KEY).toBeUndefined()
    const c = cliEnv('cursor-cli')
    expect(c.CURSOR_API_KEY).toBeUndefined()
    expect(c.CURSOR_API_ENDPOINT).toBeUndefined()
    vi.unstubAllEnvs()
  })
})

describe('model tiers: quick is small and fast, deep is stronger, never the most expensive', () => {
  it('Gemini CLI: flash for quick, pro for think and deep', () => {
    expect(applyInteractiveGuardrail('gemini-cli', 'base', 'anything')).toBe('gemini-2.5-flash')
    expect(applyInteractiveGuardrail('gemini-cli', 'think', 'anything')).toBe('gemini-2.5-pro')
    expect(applyInteractiveGuardrail('gemini-cli', 'deep', 'anything')).toBe('gemini-2.5-pro')
  })
  it('Cursor agent: composer fast for quick, composer for think and deep, whatever the stored model says', () => {
    expect(applyInteractiveGuardrail('cursor-cli', 'base', 'claude-opus-4-8')).toBe('composer-2.5-fast')
    expect(applyInteractiveGuardrail('cursor-cli', 'deep', 'claude-opus-4-8')).toBe('composer-2.5')
  })
})
