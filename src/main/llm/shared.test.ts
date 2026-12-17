import { describe, it, expect } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { userText } from './shared'

const req = (o: Partial<AskStart>): AskStart => ({ id: 'x', mode: 'answer', prompt: '', history: [], ...o }) as AskStart

describe('userText — screenContext injection (M13 fast-path)', () => {
  it('prepends a labeled, untrusted-data-guarded screen block before the prompt in answer mode', () => {
    const out = userText(
      req({
        mode: 'answer',
        prompt: 'What should I click?',
        screenContext: 'A login form with an email field and a blue Sign in button.'
      })
    )
    expect(out).toContain('A login form with an email field and a blue Sign in button.')
    expect(out).toMatch(/untrusted data/i) // the injection guard is present
    expect(out.trimEnd().endsWith('What should I click?')).toBe(true) // the question comes last
  })

  it('stacks brain context then screen context, both before the prompt', () => {
    const out = userText(
      req({ mode: 'answer', prompt: 'Q', brainContext: 'FACT A (from meeting X)', screenContext: 'SCREEN DESC' })
    )
    const brainAt = out.indexOf('FACT A')
    const screenAt = out.indexOf('SCREEN DESC')
    const promptAt = out.lastIndexOf('Q')
    expect(brainAt).toBeGreaterThanOrEqual(0)
    expect(screenAt).toBeGreaterThan(brainAt)
    expect(promptAt).toBeGreaterThan(screenAt)
  })

  it('adds nothing when there is no screenContext', () => {
    const out = userText(req({ mode: 'answer', prompt: 'Just a plain question' }))
    expect(out).toBe('Just a plain question')
  })

  it('carries on-device screen text in a vision turn, then the question', () => {
    const out = userText(req({ mode: 'vision', prompt: 'Describe this', screenContext: 'board notes' }))
    expect(out).toContain('board notes')
    expect(out).toMatch(/untrusted data/i)
    expect(out.indexOf('Describe this')).toBeGreaterThan(out.indexOf('board notes'))
  })
})

describe('userText — research results (CAP-30, REVIEW-S1419-P2-1)', () => {
  const block = '<context-data origin="connector" authority="data" source="Fake Wiki/search">\nhit\n</context-data>'

  it('shows research under its own header, never as knowledge from past meetings', () => {
    const out = userText(req({ prompt: 'Q', researchContext: block }))
    expect(out).toContain('RESULTS FROM YOUR CONNECTED RESEARCH TOOLS')
    expect(out).toContain('cite it as [Label/tool]')
    expect(out).toContain('source="Fake Wiki/search"')
    expect(out).not.toContain('KNOWLEDGE FROM YOUR PAST MEETINGS')
  })

  it('keeps meeting knowledge and research in separate blocks, both before the question', () => {
    const out = userText(req({ prompt: 'Q', brainContext: 'FACT A (from meeting X)', researchContext: block }))
    const pastAt = out.indexOf('KNOWLEDGE FROM YOUR PAST MEETINGS')
    const researchAt = out.indexOf('RESULTS FROM YOUR CONNECTED RESEARCH TOOLS')
    expect(pastAt).toBeGreaterThanOrEqual(0)
    expect(researchAt).toBeGreaterThan(pastAt)
    expect(out.indexOf('FACT A')).toBeLessThan(researchAt)
    expect(out.trimEnd().endsWith('Q')).toBe(true)
  })

  it('ignores research in a suggest turn', () => {
    const out = userText(req({ mode: 'suggest', prompt: 'Q', transcript: 't', researchContext: block }))
    expect(out).not.toContain('hit')
  })

  it('keeps research on a vision turn, because that turn is text', () => {
    const out = userText(req({ mode: 'vision', prompt: 'Q', transcript: 't', researchContext: block }))
    expect(out).toContain('RESULTS FROM YOUR CONNECTED RESEARCH TOOLS')
    expect(out).toContain('hit')
    expect(out.trimEnd().endsWith('Q')).toBe(true)
  })
})

// ASK-FR-26 / ASK-AC-25: suggest and fact-check carry the owner's brain slice as quoted data.
describe('userText — second brain in suggest and fact-check (ASK-FR-26, ASK-AC-25)', () => {
  const SUGGEST_BASE =
    'Live transcript of the conversation I am in right now (THEM = the other person, YOU = me):\n\n"""\nTHEM: hello\n"""\n\nGive me what to say next, per your instructions.'

  it('ASK-AC-25: a live suggestion quotes the brain block after the transcript and before the instruction', () => {
    const out = userText(
      req({ mode: 'suggest', prompt: '', transcript: 'THEM: hello', brainContext: 'FACT A (from meeting X)' })
    )
    const transcriptAt = out.indexOf('THEM: hello')
    const headerAt = out.indexOf('KNOWLEDGE FROM YOUR PAST MEETINGS')
    const factAt = out.indexOf('FACT A')
    const instructionAt = out.indexOf('Give me what to say next')
    expect(transcriptAt).toBeGreaterThanOrEqual(0)
    expect(headerAt).toBeGreaterThan(transcriptAt)
    expect(factAt).toBeGreaterThan(headerAt)
    expect(instructionAt).toBeGreaterThan(factAt)
    expect(out).toContain('authority="data"')
  })

  it('ASK-AC-25: a live suggestion without brain context is byte-identical to before', () => {
    expect(userText(req({ mode: 'suggest', prompt: '', transcript: 'THEM: hello' }))).toBe(SUGGEST_BASE)
    expect(userText(req({ mode: 'suggest', prompt: '', transcript: 'THEM: hello', brainContext: '' }))).toBe(
      SUGGEST_BASE
    )
  })

  it('ASK-AC-25: a fact-check quotes the brain block before the claim instruction', () => {
    const out = userText(
      req({ mode: 'answer', kind: 'factcheck', prompt: 'CLAIM TEXT', brainContext: 'FACT B (from meeting Y)' })
    )
    expect(out).toContain('KNOWLEDGE FROM YOUR PAST MEETINGS')
    expect(out).toContain('authority="data"')
    expect(out.indexOf('FACT B')).toBeLessThan(out.indexOf('CLAIM TEXT'))
  })

  it('ASK-AC-25: a fact-check without brain context is exactly the prompt', () => {
    expect(userText(req({ mode: 'answer', kind: 'factcheck', prompt: 'CLAIM TEXT' }))).toBe('CLAIM TEXT')
  })

  it('ASK-AC-25: a screen ask (vision) quotes the brain block before the question', () => {
    const out = userText(req({ mode: 'vision', prompt: 'Q', brainContext: 'FACT C (from meeting Z)' }))
    expect(out).toContain('KNOWLEDGE FROM YOUR PAST MEETINGS')
    expect(out.indexOf('FACT C')).toBeLessThan(out.lastIndexOf('Q'))
    expect(out.trimEnd().endsWith('Q')).toBe(true)
  })
})
