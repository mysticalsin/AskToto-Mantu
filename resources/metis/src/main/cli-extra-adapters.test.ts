import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const h = vi.hoisted(() => ({
  spawnImpl: vi.fn(),
  execFileImpl: vi.fn(async () => ({ stdout: '/usr/bin/gemini\n', stderr: '' }))
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const execFile = vi.fn() as unknown as typeof actual.execFile
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { ...actual, spawn: h.spawnImpl, execFile }
})

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import {
  GEMINI_CLI_BASE_MODEL,
  GEMINI_CLI_LOCKDOWN_RECORDED,
  geminiCliAskState,
  geminiCliHeld
} from '@shared/cli-extra-providers'
import { applyInteractiveGuardrail, PROVIDER_IDS, PROVIDERS } from '@shared/providers'
import { CLI_PROVIDER_IDS, isCliProviderId } from '@shared/ask-routing'
import { AI_CLI_TOOLS, isUsableAiCli } from '@shared/ai-clis'
import { CLI_AUTO_ORDER, pickAutoCli } from '@shared/cli-autoselect'
import {
  CLI_CONFIGS,
  checkCliSession,
  clearBinCache,
  cliEnv,
  connectCliSession,
  detectCli,
  runCliStream,
  testCli
} from './cli'
import { connectAiClis, detectAiClis } from './ai-cli-detect'
import { EXTRA_CLI_CONFIGS, geminiCliConfig } from './cli-extra-adapters'
import { providerEnvironmentVariable } from './secrets'
import { readModuleSource } from '../test-helpers/module-source'

function fakeChild(): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdin: { write: () => boolean; end: () => void; on: () => void }
    stdout: PassThrough
    stderr: PassThrough
    kill: () => void
  }
  child.stdin = { write: () => true, end() {}, on() {} }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => {}
  setImmediate(() => child.emit('close', 0))
  return child
}

beforeEach(() => {
  clearBinCache()
  h.spawnImpl.mockReset()
  h.execFileImpl.mockClear()
  h.spawnImpl.mockImplementation(() => fakeChild())
})

const SECRET_PROMPT = 'SECRET-TRANSCRIPT-TEXT'
const HELD_ASK_ERROR = `${PROVIDERS['gemini-cli'].label}: unsupported CLI provider 'gemini-cli'.`

describe('Gemini CLI adapter', () => {
  it('stays listed beside Claude Code and Codex, and is not installed for asks until lockdown is recorded', () => {
    expect([...CLI_PROVIDER_IDS]).toEqual(['claude-cli', 'codex-cli', 'gemini-cli'])
    expect([...CLI_AUTO_ORDER]).toEqual(['claude-cli', 'codex-cli']) // a new vendor connects only on a click
    expect(isCliProviderId('gemini-cli')).toBe(true)
    expect(CLI_CONFIGS['gemini-cli']).toBeUndefined()
    expect(EXTRA_CLI_CONFIGS['gemini-cli']).toBeUndefined()
    expect(geminiCliConfig.bin).toBe('gemini')
    expect(PROVIDERS['gemini-cli'].kind).toBe('cli')
  })

  it('keeps the transcript out of argv (stdin only), pins the model and runs in a throwaway cwd', () => {
    const cfg = geminiCliConfig
    const args = cfg.buildArgs({ model: 'some-model' })
    expect(args.join(' ')).not.toContain(SECRET_PROMPT)
    expect(args).toContain('some-model')
    expect(cfg.useTmpCwd).toBe(true)
    expect(cfg.buildArgs({ model: '' })).toContain(PROVIDERS['gemini-cli'].fastModel) // never the person's own default
  })

  it('is read-only and confined: plan mode, an empty temp cwd, and no undocumented extension or MCP flags', () => {
    const cfg = geminiCliConfig
    expect(cfg.buildArgs({ model: GEMINI_CLI_BASE_MODEL })).toEqual([
      '-m',
      GEMINI_CLI_BASE_MODEL,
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
    expect(geminiCliConfig.parseLine('Hello')).toBe('Hello\n')
    expect(geminiCliConfig.pingOnText).toBe(true)
  })

  it('status is zero-token: a login-file check, no status command to spawn', () => {
    expect(geminiCliConfig.statusArgs).toBeUndefined()
    expect(typeof geminiCliConfig.loginPresent).toBe('function')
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
    const home = process.env.HOME ?? ''
    const safeHome = home.startsWith('/') && !/[:\0\r\n]/.test(home)
    if (process.platform === 'win32' || !safeHome) {
      expect(env.PATH).toBe(process.env.PATH)
    } else {
      expect(env.PATH?.split(':')[0]).toBe(`${home}/.local/bin`)
      expect(env.PATH).toContain(process.env.PATH ?? '')
    }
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
    expect(applyInteractiveGuardrail('gemini-cli', 'base', 'anything')).toBe(GEMINI_CLI_BASE_MODEL)
    expect(applyInteractiveGuardrail('gemini-cli', 'think', 'anything')).toBe('gemini-2.5-pro')
    expect(applyInteractiveGuardrail('gemini-cli', 'deep', 'anything')).toBe('gemini-2.5-pro')
  })
})

describe('MF-43 and MF-56', () => {
  it('builds Gemini argv from the shared constant and no second model literal', () => {
    const { text } = readModuleSource(__dirname, './cli-extra-adapters')
    expect(text).toContain('GEMINI_CLI_BASE_MODEL')
    expect(text).not.toContain('gemini-2.5-flash')
    expect(text).toMatch(/GEMINI_CLI_LOCKDOWN_RECORDED\s*\?\s*\{ 'gemini-cli': geminiCliConfig \}/)
  })

  it('records the model check date and source beside the Gemini constants', () => {
    const { text } = readModuleSource(__dirname, '../shared/cli-extra-providers')
    const baseAt = text.indexOf('export const GEMINI_CLI_BASE_MODEL')
    expect(baseAt).toBeGreaterThan(0)
    const around = text.slice(Math.max(0, baseAt - 200), baseAt)
    expect(around).toContain('2026-11-25')
    expect(around).toContain('Gemini CLI docs')
    expect(text).toContain('GEMINI_CLI_LOCKDOWN_RECORDED: boolean = false')
    expect(text).toContain("export const GEMINI_CLI_UNAVAILABLE = 'Not available yet'")
    expect(text).toContain('export function geminiCliAskState')
    expect(GEMINI_CLI_LOCKDOWN_RECORDED).toBe(false)
    expect(geminiCliHeld()).toBe(true)
    expect(geminiCliAskState()).toEqual({ state: 'unavailable', message: 'Not available yet' })
    const flash = text.match(/gemini-2\.5-flash/g) ?? []
    expect(flash).toEqual(['gemini-2.5-flash'])
  })

  it('names Sonnet in the Claude empty-model comment and does not change Claude or Codex args', () => {
    const { text } = readModuleSource(__dirname, './cli')
    expect(text).not.toContain('cheapest current model')
    expect(text).toMatch(/floor to Sonnet/)
    const claude = CLI_CONFIGS['claude-cli']!.buildArgs({ model: '' })
    expect(claude.slice(-2)).toEqual(['--model', 'sonnet'])
    expect(claude).toEqual(expect.arrayContaining(['--allowedTools', '', '--disallowedTools', '*']))
    const codex = CLI_CONFIGS['codex-cli']!.buildArgs({ model: 'gpt-6-luna' })
    expect(codex).toContain('features.shell_tool=false')
    expect(codex).toContain('--ignore-user-config')
    expect(codex).toContain('mcp_servers={}')
  })

  it('does not auto-select Gemini CLI when no lockdown check is recorded', async () => {
    expect(await checkCliSession('gemini-cli')).toBe('unknown')
    expect(h.execFileImpl).not.toHaveBeenCalled()
    expect(h.spawnImpl).not.toHaveBeenCalled()
    const found = await detectAiClis({
      resolveBin: async () => '/usr/bin/gemini',
      probe: async (id) => (id === 'gemini-cli' ? checkCliSession(id) : 'signed-out')
    })
    const gemini = found.find((row) => row.key === 'gemini-cli')
    expect(gemini?.signedIn).toBeNull()
    expect(isUsableAiCli(gemini!)).toBe(false)
    const writes: { provider?: string; lastClickedCli?: string | null }[] = []
    const connected = await connectAiClis({
      detect: async () => found,
      read: () => ({ cliConnected: { 'gemini-cli': true }, lastClickedCli: 'gemini-cli', provider: 'gemini-cli' }),
      write: (patch) => {
        writes.push(patch)
      },
      allowed: () => null
    })
    expect(connected.selected).toBeNull()
    expect(writes.every((patch) => patch.provider !== 'gemini-cli' && patch.lastClickedCli !== 'gemini-cli')).toBe(true)
    const withClaude = found.map((row) =>
      row.key === 'claude-cli' ? { ...row, installed: true, signedIn: true } : row
    )
    const picked = await connectAiClis({
      detect: async () => withClaude,
      read: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'claude-cli' }),
      write: () => {},
      allowed: () => null
    })
    expect(picked.selected).toBe('claude-cli')
    expect(pickAutoCli({ 'gemini-cli': 'live' })).toBeNull()
    expect(geminiCliAskState()).toEqual({ state: 'unavailable', message: 'Not available yet' })
    expect([...CLI_AUTO_ORDER]).not.toContain('gemini-cli')
  })

  it('a direct Gemini ask returns unavailable and does not spawn', async () => {
    const errors: string[] = []
    const done: string[] = []
    const handle = runCliStream({
      providerId: 'gemini-cli',
      model: GEMINI_CLI_BASE_MODEL,
      system: 'system-text',
      prompt: 'hello',
      handlers: {
        onDelta() {},
        onDone() {
          done.push('done')
        },
        onError(message) {
          errors.push(message)
        }
      }
    })
    await vi.waitFor(() => {
      expect(h.spawnImpl.mock.calls.length + errors.length + done.length).toBeGreaterThan(0)
    })
    handle.abort()
    expect(h.spawnImpl).not.toHaveBeenCalled()
    expect(done).toEqual([])
    expect(errors).toEqual([HELD_ASK_ERROR])
    expect(geminiCliAskState()).toEqual({ state: 'unavailable', message: 'Not available yet' })
    expect(errors.join('\n')).not.toContain('hello')
    expect(errors.join('\n')).not.toContain('system-text')
    expect(CLI_CONFIGS['gemini-cli']).toBeUndefined()
    expect(EXTRA_CLI_CONFIGS['gemini-cli']).toBeUndefined()
    const detected = await detectCli('gemini-cli')
    const tested = await testCli('gemini-cli')
    const connected = await connectCliSession('gemini-cli')
    expect(detected.ok).toBe(false)
    expect(tested.ok).toBe(false)
    expect(connected).toMatchObject({ ok: false, session: 'unknown' })
    expect(detected.error).not.toContain('hello')
    expect(tested.error ?? '').not.toContain('hello')
    expect(connected.error ?? '').not.toContain('hello')
    expect(h.spawnImpl).not.toHaveBeenCalled()
    expect(h.execFileImpl).not.toHaveBeenCalled()
    const other: string[] = []
    runCliStream({
      providerId: 'anthropic',
      model: 'claude-haiku-4-5-20251001',
      system: '',
      prompt: 'hello',
      handlers: {
        onDelta() {},
        onDone() {},
        onError(message) {
          other.push(message)
        }
      }
    })
    await vi.waitFor(() => expect(other.length).toBe(1))
    expect(other[0]).toContain("unsupported CLI provider 'anthropic'")
    expect(other[0]).not.toBe('Not available yet')
    expect(h.spawnImpl).not.toHaveBeenCalled()
  })

  it('an empty prompt and a blank model are refused before any spawn', async () => {
    const errors: string[] = []
    runCliStream({
      providerId: 'gemini-cli',
      model: '',
      system: '',
      prompt: '',
      handlers: {
        onDelta() {},
        onDone() {},
        onError(message) {
          errors.push(message)
        }
      }
    })
    await vi.waitFor(() => expect(errors).toEqual([HELD_ASK_ERROR]))
    expect(h.spawnImpl).not.toHaveBeenCalled()
    expect(h.execFileImpl).not.toHaveBeenCalled()
  })

  it('the connect row uses the unavailable state for Gemini CLI', () => {
    const { text } = readModuleSource(__dirname, '../renderer/src/components/AiConnectCard')
    expect(text).toContain('GEMINI_CLI_UNAVAILABLE')
    expect(text).toContain('geminiCliHeld')
  })
})
