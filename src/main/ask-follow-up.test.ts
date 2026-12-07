/**
 * A follow-up reaches the CLI with the turn it refers to. QA round 5: "Make it shorter." answered "I can't see your
 * request" because the first Q/A never rode along. The conversation memory default, the bounded redacted history in
 * applyAskContext and the CLI prompt flattening are the three seams; this test walks all of them.
 */
import { describe, expect, it, vi } from 'vitest'
import { AskStartSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { createAskContextGate, applyAskContext } from './features/session-context/ask-context'

const h = vi.hoisted(() => ({ tryAsk: vi.fn(() => null), runCliStream: vi.fn(() => ({ abort: () => {} })) }))
vi.mock('./cli', () => ({ runCliStream: h.runCliStream }))
vi.mock('./cli-warm-wiring', () => ({ warmCli: { tryAsk: h.tryAsk }, demandWarmCli: () => undefined }))

import { streamCli } from './llm/cli'

const Q1 = 'Show a Python function that reverses a string.'
const A1 = 'def reverse_string(s): return s[::-1]'
const KEY = 'sk-live-AAAAAAAAAAAAAAAAAAAAAAAA'

const secondTurn = (history: Array<{ role: 'user' | 'assistant'; content: string }>, redact = true) => {
  const req = AskStartSchema.parse({ id: 'r2', mode: 'answer', prompt: 'Make it shorter.', history })
  const registry = { acquire: () => null } as never
  expect(applyAskContext(req, { registry, frame: null, redact }, createAskContextGate())).toBeNull()
  return req
}

const promptOf = (req: ReturnType<typeof secondTurn>): string => {
  streamCli({
    providerId: 'claude-cli',
    model: 'haiku',
    system: 'sys',
    req,
    handlers: { onDelta: () => {}, onDone: () => {}, onError: () => {} }
  } as never)
  return (h.runCliStream.mock.calls.at(-1) as unknown as [{ prompt: string }])[0].prompt
}

describe('follow-up turns reach the CLI', () => {
  it('follow-up memory is on by default, so main keeps the history the renderer sends', () => {
    expect(DEFAULT_SETTINGS.askFollowUpMemory).toBe(true)
  })

  it('the second turn prompt contains the first Q and A, then the follow-up, in order', () => {
    const prompt = promptOf(
      secondTurn([
        { role: 'user', content: Q1 },
        { role: 'assistant', content: A1 }
      ])
    )
    const q = prompt.indexOf(`User: ${Q1}`)
    const a = prompt.indexOf(`Assistant: ${A1}`)
    const f = prompt.indexOf('Make it shorter.')
    expect(q).toBeGreaterThanOrEqual(0)
    expect(a).toBeGreaterThan(q)
    expect(f).toBeGreaterThan(a)
  })

  it('prior turns are redacted like the transcript, and bounded newest-first', () => {
    const req = secondTurn([
      { role: 'user', content: `FIRST ${'o'.repeat(5_000)}` },
      { role: 'assistant', content: 'o'.repeat(5_000) },
      { role: 'user', content: 'p'.repeat(5_000) },
      { role: 'assistant', content: 'q'.repeat(5_000) },
      { role: 'user', content: `my key is ${KEY}` },
      { role: 'assistant', content: 'noted' }
    ])
    const prompt = promptOf(req)
    expect(prompt).not.toContain(KEY)
    expect(prompt).toContain('noted')
    expect(prompt).toContain('my key is')
    expect(prompt).not.toContain('FIRST')
    expect(prompt.length).toBeLessThan(8_000)
  })

  it('with redaction off the turns pass through untouched', () => {
    expect(promptOf(secondTurn([{ role: 'user', content: `k ${KEY}` }], false))).toContain(KEY)
  })
})
