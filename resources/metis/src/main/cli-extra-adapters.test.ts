import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import { applyInteractiveGuardrail, PROVIDER_IDS, PROVIDERS } from '@shared/providers'
import { CLI_PROVIDER_IDS, isCliProviderId } from '@shared/ask-routing'
import { AI_CLI_TOOLS } from '@shared/ai-clis'
import { CLI_AUTO_ORDER } from '@shared/cli-autoselect'
import { CLI_CONFIGS, cliEnv } from './cli'
import { EXTRA_CLI_CONFIGS } from './cli-extra-adapters'
import { providerEnvironmentVariable } from './secrets'

const SECRET_PROMPT = 'SECRET-TRANSCRIPT-TEXT'

describe('Gemini CLI adapter', () => {
  it('is registered beside Claude Code and Codex, and only Claude Code and Codex connect at start-up', () => {
    expect([...CLI_PROVIDER_IDS]).toEqual(['claude-cli', 'codex-cli', 'gemini-cli'])
    expect([...CLI_AUTO_ORDER]).toEqual(['claude-cli', 'codex-cli']) // a new vendor connects only on a click
    expect(isCliProviderId('gemini-cli')).toBe(true)
    expect(CLI_CONFIGS['gemini-cli']).toBe(EXTRA_CLI_CONFIGS['gemini-cli'])
    expect(PROVIDERS['gemini-cli'].kind).toBe('cli')
  })

  it('keeps the transcript out of argv (stdin only), pins the model and runs in a throwaway cwd', () => {
    const cfg = CLI_CONFIGS['gemini-cli']!
    const args = cfg.buildArgs({ model: 'some-model' })
    expect(args.join(' ')).not.toContain(SECRET_PROMPT)
    expect(args).toContain('some-model')
    expect(cfg.useTmpCwd).toBe(true)
    expect(cfg.buildArgs({ model: '' })).toContain(PROVIDERS['gemini-cli'].fastModel) // never the person's own default
  })

  it('is read-only and confined: plan mode, an empty temp cwd, and no undocumented extension or MCP flags', () => {
    const cfg = CLI_CONFIGS['gemini-cli']!
    expect(cfg.buildArgs({ model: 'gemini-2.5-flash' })).toEqual([
      '-m',
      'gemini-2.5-flash',
      '--approval-mode',
      'plan',
      '-p',
      'Answer the request given on stdin.'
    ])
    const args = cfg.buildArgs({ model: 'x' }).join(' ')
    expect(args).not.toMatch(/--yolo|-y\b|auto_edit|--extensions|-e |--sandbox/)
    expect(cfg.useTmpCwd).toBe(true) // never the person's project folder
  })

  it('streams each output line as answer text and treats any line as a sign of life', () => {
    expect(CLI_CONFIGS['gemini-cli']!.parseLine('Hello')).toBe('Hello\n')
    expect(CLI_CONFIGS['gemini-cli']!.pingOnText).toBe(true)
  })

  it('status is zero-token: a login-file check, no status command to spawn', () => {
    expect(CLI_CONFIGS['gemini-cli']!.statusArgs).toBeUndefined()
    expect(typeof CLI_CONFIGS['gemini-cli']!.loginPresent).toBe('function')
  })

  it('the env carries no provider credential at all, nor the speech key', () => {
    const keys = [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'METIS_PROXY_KEY',
      'DUST_API_KEY',
      'ASKTOTO_CUSTOM_API_KEY',
      'SONIOX_API_KEY',
      'GOOGLE_API_KEY',
      'GOOGLE_GENAI_USE_VERTEXAI',
      'GOOGLE_GEMINI_BASE_URL'
    ]
    for (const k of keys) vi.stubEnv(k, 'secret')
    const env = cliEnv('gemini-cli')
    for (const k of keys) expect(env[k], k).toBeUndefined()
    for (const id of PROVIDER_IDS) {
      const name = providerEnvironmentVariable(id)
      if (name) expect(env[name], name).toBeUndefined()
    }
    expect(env.PATH).toBe(process.env.PATH) // everything else is untouched
    vi.unstubAllEnvs()
  })
})

describe('Cursor agent is detect-only', () => {
  it('has no Ask adapter, provider id or auto-connect (its one-shot mode cannot take a stdin prompt)', () => {
    const tool = AI_CLI_TOOLS.find((t) => t.key === 'cursor-cli')!
    expect(tool.askProvider).toBeNull()
    expect(tool.statusArgs).toEqual(['status'])
    expect(PROVIDER_IDS as string[]).not.toContain('cursor-cli')
    expect(Object.keys(CLI_CONFIGS)).not.toContain('cursor-cli')
    expect(isCliProviderId('cursor-cli')).toBe(false)
  })
})

describe('model tiers: quick is small and fast, deep is stronger, never the most expensive', () => {
  it('Gemini CLI: flash for quick, pro for think and deep', () => {
    expect(applyInteractiveGuardrail('gemini-cli', 'base', 'anything')).toBe('gemini-2.5-flash')
    expect(applyInteractiveGuardrail('gemini-cli', 'think', 'anything')).toBe('gemini-2.5-pro')
    expect(applyInteractiveGuardrail('gemini-cli', 'deep', 'anything')).toBe('gemini-2.5-pro')
  })
})
