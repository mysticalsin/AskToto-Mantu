import { describe, expect, it } from 'vitest'
import { CLI_PROVIDER_IDS } from './ask-routing'
import {
  AI_CLI_TOOLS,
  AI_CLIS_IPC,
  aiCliStatusText,
  classifyStatusLogin,
  isUsableAiCli,
  pickBestAiCli,
  type AiCliFound
} from './ai-clis'

const found = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => {
  const tool = AI_CLI_TOOLS.find((t) => t.key === key)!
  return {
    key,
    label: tool.label,
    installed: true,
    signedIn: true,
    askProvider: tool.askProvider,
    installHow: tool.installHow,
    ...over
  }
}

describe('AI CLI order and adapters', () => {
  it('prefers Claude Code, Codex, Gemini, Cursor agent, Grok, Dust in that order', () => {
    expect(AI_CLI_TOOLS.map((t) => t.key)).toEqual([
      'claude-cli',
      'codex-cli',
      'gemini-cli',
      'cursor-cli',
      'grok-cli',
      'dust-cli'
    ])
    expect(AI_CLI_TOOLS.map((t) => t.bin)).toEqual(['claude', 'codex', 'gemini', 'cursor-agent', 'grok', 'dust'])
  })
  it('only the tools Ask can run have an adapter (Cursor agent is detect-only), in the CLI provider id order', () => {
    const ask = AI_CLI_TOOLS.filter((t) => t.askProvider).map((t) => t.askProvider)
    expect(ask).toEqual([...CLI_PROVIDER_IDS])
  })
  it('the channel names are literals the preload mirrors', () => {
    expect(AI_CLIS_IPC).toEqual({ detect: 'aiClis:detect', connect: 'aiClis:connect' })
  })
})

describe('pickBestAiCli', () => {
  it('takes the first installed, signed-in tool in order', () => {
    const all = [
      found('claude-cli', { signedIn: false }),
      found('codex-cli', { installed: false, signedIn: false }),
      found('gemini-cli'),
      found('cursor-cli')
    ]
    expect(pickBestAiCli(all)?.key).toBe('gemini-cli')
    expect(pickBestAiCli([found('cursor-cli')])).toBeNull() // signed in, but nothing can ask it
  })
  it('never picks a tool Ask cannot run, one that is signed out, or an unconfirmed sign-in', () => {
    expect(pickBestAiCli([found('grok-cli'), found('dust-cli'), found('claude-cli', { signedIn: null })])).toBeNull()
  })
  it('the organisation allowlist can exclude a tool', () => {
    const all = [found('claude-cli'), found('codex-cli')]
    expect(pickBestAiCli(all, ['codex-cli'])?.key).toBe('codex-cli')
    expect(pickBestAiCli(all, ['gemini-cli'])).toBeNull()
    expect(isUsableAiCli(found('claude-cli'), ['claude-cli'])).toBe(true)
  })
})

describe('aiCliStatusText', () => {
  it('says one plain word per state', () => {
    expect(aiCliStatusText(found('claude-cli', { installed: false, signedIn: false }), false)).toBe('Not installed')
    expect(aiCliStatusText(found('claude-cli'), true)).toBe('Ready')
    expect(aiCliStatusText(found('claude-cli'), false)).toBe('Signed in')
    expect(aiCliStatusText(found('claude-cli', { signedIn: false }), false)).toBe('Not signed in')
    expect(aiCliStatusText(found('claude-cli', { signedIn: null }), false)).toBe('Sign-in not confirmed')
    expect(aiCliStatusText(found('dust-cli', { signedIn: null }), false)).toBe('Found')
  })
})

describe('classifyStatusLogin', () => {
  it('reads the one status line: logged in, not logged in, or neither', () => {
    expect(classifyStatusLogin('✓ Logged in as someone', '')).toBe(true)
    expect(classifyStatusLogin('', 'Not logged in')).toBe(false)
    expect(classifyStatusLogin('about this tool', '')).toBeNull()
  })
  it('a signed-in detect-only tool says so without offering to use it', () => {
    expect(aiCliStatusText(found('cursor-cli', { signedIn: true }), false)).toBe('Signed in, not used for answers')
  })
})
