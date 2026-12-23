import { describe, expect, it } from 'vitest'
import { nextAskRoute } from './ask-routing'
import { failoverLine, limitReason } from './failover-line'
import { answerSourceCli, answerSourceSentence, connectedClis, pickAutoCli } from './cli-autoselect'
import { CODEX_BASE_MODEL, CODEX_THINK_MODEL, PROVIDERS, applyInteractiveGuardrail } from './providers'

describe('answer source (Settings > AI and onboarding)', () => {
  it('names the connected login Ask uses first', () => {
    expect(answerSourceSentence({ cliConnected: { 'claude-cli': true }, lastClickedCli: 'claude-cli' })).toBe(
      'Answers come from your Claude Code login'
    )
    expect(answerSourceSentence({ cliConnected: { 'codex-cli': true }, lastClickedCli: null })).toBe(
      'Answers come from your Codex login'
    )
  })

  it('follows the switch, and says nothing when no CLI is connected', () => {
    const both = { 'claude-cli': true, 'codex-cli': true }
    expect(answerSourceCli({ cliConnected: both, lastClickedCli: 'codex-cli' })).toBe('codex-cli')
    expect(connectedClis({ cliConnected: both })).toEqual(['claude-cli', 'codex-cli'])
    expect(answerSourceSentence({ cliConnected: {}, lastClickedCli: null })).toBeNull()
  })

  it('picks Claude Code first, a live login over a capped one, and nothing when signed out', () => {
    expect(pickAutoCli({ 'claude-cli': 'live', 'codex-cli': 'live' })).toBe('claude-cli')
    expect(pickAutoCli({ 'claude-cli': 'weekly-limit', 'codex-cli': 'live' })).toBe('codex-cli')
    expect(pickAutoCli({ 'claude-cli': 'signed-out', 'codex-cli': 'missing' })).toBeNull()
  })
})

describe('the usage-limit chain: own CLI, then the other CLI, then company AI, never a personal key', () => {
  const both = { 'claude-cli': true, 'codex-cli': true }
  it('walks Claude Code, Codex, then the company broker', () => {
    const funded = ['cloudflare']
    expect(nextAskRoute({ cliConnected: both, lastClickedCli: 'claude-cli', fundedProviders: funded })).toEqual({
      provider: 'claude-cli',
      tier: 'cli'
    })
    expect(
      nextAskRoute({
        cliConnected: both,
        lastClickedCli: 'claude-cli',
        exhausted: ['claude-cli'],
        fundedProviders: funded
      })
    ).toEqual({ provider: 'codex-cli', tier: 'cli' })
    expect(
      nextAskRoute({
        cliConnected: both,
        lastClickedCli: 'claude-cli',
        exhausted: ['claude-cli', 'codex-cli'],
        fundedProviders: funded
      })
    ).toEqual({ provider: 'cloudflare', tier: 'operator' })
  })

  it('says it in one plain sentence', () => {
    const until = new Date(2026, 10, 25, 17, 33).getTime()
    const line = failoverLine('Claude Code', 'Codex', limitReason(until), new Date(2026, 10, 25, 9, 0).getTime())
    expect(line).toBe('Claude Code usage limit reached; using Codex until 5:33 PM.')
    expect(line).not.toMatch(/[\u2013\u2014]/)
  })
})

describe('model classes on a user-waiting path', () => {
  it('quick questions use the small model, hard thinking the mid model, and a picked model stands', () => {
    expect(applyInteractiveGuardrail('claude-cli', 'base', '')).toBe(PROVIDERS['claude-cli'].fastModel)
    expect(applyInteractiveGuardrail('claude-cli', 'base', '')).toMatch(/haiku/i)
    for (const tier of ['think', 'deep'] as const) {
      expect(applyInteractiveGuardrail('claude-cli', tier, '')).toMatch(/sonnet/i)
      expect(applyInteractiveGuardrail('codex-cli', tier, '')).toBe(CODEX_THINK_MODEL)
    }
    expect(applyInteractiveGuardrail('codex-cli', 'base', '')).toBe(CODEX_BASE_MODEL)
    expect(applyInteractiveGuardrail('claude-cli', 'base', 'opus')).toBe('opus')
  })
})
