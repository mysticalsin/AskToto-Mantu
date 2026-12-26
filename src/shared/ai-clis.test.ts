import { describe, expect, it } from 'vitest'
import { CLI_PROVIDER_IDS } from './ask-routing'
import {
  AI_CLI_TOOLS,
  AI_CLIS_IPC,
  aiCliStatusText,
  classifyStatusLogin,
  isUsableAiCli,
  mergeCliConnected,
  mergeCliConnectedWrite,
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
  it('Cursor and Dust show Connected or Not signed in; an unknown sign-in stays unused', () => {
    const sentence = 'Found. Not used for answers yet.'
    for (const key of ['cursor-cli', 'dust-cli'] as const) {
      expect(aiCliStatusText(found(key, { signedIn: true }), false)).toBe('Connected')
      expect(aiCliStatusText(found(key, { signedIn: true }), true)).toBe('Connected')
      expect(aiCliStatusText(found(key, { signedIn: false }), false)).toBe('Not signed in')
      expect(aiCliStatusText(found(key, { signedIn: false }), true)).toBe('Not signed in')
      expect(aiCliStatusText(found(key, { signedIn: null }), false)).toBe(sentence)
      expect(aiCliStatusText(found(key, { signedIn: null }), true)).toBe(sentence)
      expect(aiCliStatusText(found(key, { installed: false, signedIn: true }), false)).toBe('Not installed')
      expect(aiCliStatusText(found(key, { installed: false, signedIn: false }), true)).toBe('Not installed')
    }
    for (const signedIn of [true, false, null] as const) {
      expect(aiCliStatusText(found('grok-cli', { signedIn }), false)).toBe(sentence)
      expect(aiCliStatusText(found('grok-cli', { signedIn }), true)).toBe(sentence)
    }
    expect(aiCliStatusText(found('grok-cli', { installed: false, signedIn: false }), false)).toBe('Not installed')
    expect(aiCliStatusText(found('claude-cli'), false)).toBe('Signed in')
    expect(aiCliStatusText(found('codex-cli'), true)).toBe('Ready')
    expect(aiCliStatusText(found('gemini-cli', { signedIn: false }), false)).toBe('Not signed in')
    expect(aiCliStatusText(found('claude-cli', { signedIn: null }), false)).toBe('Sign-in not confirmed')
    for (const key of ['claude-cli', 'codex-cli', 'gemini-cli'] as const) {
      expect(aiCliStatusText(found(key), false)).not.toBe(sentence)
      expect(aiCliStatusText(found(key), true)).not.toBe(sentence)
    }
  })

  it('says one plain word per state', () => {
    expect(aiCliStatusText(found('claude-cli', { installed: false, signedIn: false }), false)).toBe('Not installed')
    expect(aiCliStatusText(found('claude-cli'), true)).toBe('Ready')
    expect(aiCliStatusText(found('claude-cli'), false)).toBe('Signed in')
    expect(aiCliStatusText(found('claude-cli', { signedIn: false }), false)).toBe('Not signed in')
    expect(aiCliStatusText(found('claude-cli', { signedIn: null }), false)).toBe('Sign-in not confirmed')
    expect(aiCliStatusText(found('dust-cli', { signedIn: null }), false)).toBe('Found. Not used for answers yet.')
  })
})

describe('mergeCliConnected', () => {
  it('changes only the named key and leaves the others as they are now', () => {
    expect(mergeCliConnected({ 'claude-cli': true, 'codex-cli': true }, { 'claude-cli': false })).toEqual({
      'claude-cli': false,
      'codex-cli': true
    })
    const prev = { cliConnected: { 'claude-cli': false, 'codex-cli': true }, provider: 'codex-cli' }
    expect(mergeCliConnectedWrite(prev, { cliConnected: { 'claude-cli': true } })).toEqual({
      cliConnected: { 'claude-cli': true, 'codex-cli': true },
      provider: 'codex-cli'
    })
  })
})

describe('classifyStatusLogin', () => {
  it('reads the one status line: logged in, not logged in, or neither', () => {
    expect(classifyStatusLogin('✓ Logged in as someone', '')).toBe(true)
    expect(classifyStatusLogin('', 'Not logged in')).toBe(false)
    expect(classifyStatusLogin('about this tool', '')).toBeNull()
  })
  it('a signed-in Cursor says Connected and a signed-out Dust says Not signed in', () => {
    expect(aiCliStatusText(found('cursor-cli', { signedIn: true }), false)).toBe('Connected')
    expect(aiCliStatusText(found('dust-cli', { signedIn: false }), false)).toBe('Not signed in')
    expect(aiCliStatusText(found('cursor-cli', { signedIn: null }), false)).toBe(
      'Found. Not used for answers yet.'
    )
  })
})
