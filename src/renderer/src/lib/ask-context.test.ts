import { describe, expect, it } from 'vitest'
import { buildWhatNextPrompt } from '@shared/quick-actions'
import { routeTier } from '@shared/routing'
import { mayAskForStepUp } from '@shared/step-up-signal'
import { AskContextRequestSchema } from '@shared/session-context-request'
import { buildAskStart } from './ask-start'
import {
  GUARD_LINE,
  LAST_THEM_SLOT,
  TRANSCRIPT_SLOT,
  assistAsk,
  assistPrompt,
  bookMeetingsAsk,
  coldCallCoachingAsk,
  emailRecapAsk,
  explainAsk,
  fieldContext,
  fixedAction,
  noDecisionAsk,
  promptContext,
  screenRunContext,
  typedCallAsk,
  withContext
} from './ask-context'

// Redaction and the tail bound of a transcript-bearing prompt are main's job now (the renderer holds no text to
// redact in a prompt); their tests live with applyAskContext in main/features/session-context/ask-context.test.ts.

describe('withContext', () => {
  it('keeps the typed question verbatim and puts a slot, not transcript text, where the transcript goes', () => {
    const out = withContext('is sk-live-AAAAAAAAAAAAAAAAAAAAAAAA valid?')
    expect(out.startsWith('is sk-live-AAAAAAAAAAAAAAAAAAAAAAAA valid?')).toBe(true)
    expect(out).toContain(`"""\n${TRANSCRIPT_SLOT}\n"""`)
    expect(out.endsWith(GUARD_LINE)).toBe(true)
  })
})

describe('context declarations', () => {
  it('promptContext asks for a bounded tail and, by default, refuses an ask with no transcript', () => {
    expect(promptContext('manual', 3000)).toEqual({ kind: 'manual', tailChars: 3000, requireTranscript: true })
    expect(promptContext('manual', 4000, false)).toEqual({ kind: 'manual', tailChars: 4000, requireTranscript: false })
  })

  it('fieldContext asks main to fill the request transcript field', () => {
    expect(fieldContext('conversation')).toEqual({ kind: 'conversation', field: true, tailChars: 6000 })
  })

  it('every declaration the renderer builds is accepted by the schema main parses with', () => {
    for (const declared of [
      promptContext('manual', 3000),
      promptContext('screen', 4000, false),
      fieldContext('conversation'),
      noDecisionAsk().context,
      explainAsk('', true).context,
      screenRunContext(withContext('q'), 'screen', true)
    ]) {
      expect(AskContextRequestSchema.safeParse(declared).success).toBe(true)
    }
  })
})

describe('screenRunContext', () => {
  it('declares nothing for a prompt with no slot, so a typed screen ask is never given transcript context', () => {
    expect(screenRunContext('Help me with what is on my screen.', 'screen')).toBeUndefined()
  })

  it('declares the slot context at the run kind when the prompt carries a slot', () => {
    expect(screenRunContext(withContext('Explain my screen.'), 'screen')).toEqual({
      kind: 'screen',
      tailChars: 3000,
      requireTranscript: false
    })
    expect(screenRunContext(withContext('Explain my screen.'), 'manual')?.kind).toBe('manual')
  })

  it('fuses recent speech on the fast path whether or not the prompt has a slot', () => {
    expect(screenRunContext('plain', 'screen', true)).toEqual({ kind: 'screen', field: true, tailChars: 6000 })
    expect(screenRunContext(withContext('q'), 'screen', true)).toMatchObject({
      kind: 'screen',
      field: true,
      tailChars: 3000
    })
  })
})

describe('transcript-bearing asks carry slots and declarations, never transcript text', () => {
  it('assist and the no-decision nudge', () => {
    expect(assistPrompt()).toContain(TRANSCRIPT_SLOT)
    expect(assistPrompt().endsWith(GUARD_LINE)).toBe(true)
    const nudge = noDecisionAsk()
    expect(nudge.prompt).toContain(TRANSCRIPT_SLOT)
    expect(nudge).toMatchObject({
      mode: 'answer',
      redactPrompt: true,
      context: { kind: 'conversation', tailChars: 4000 }
    })
    expect(nudge.transcript).toBeUndefined()
  })

  it('explain: typed text stands alone, a transcript explain uses the slot and is redacted by main', () => {
    const typed = explainAsk('what is a SAFE note?', true)
    expect(typed.prompt).toContain('what is a SAFE note?')
    expect(typed.prompt).not.toContain(TRANSCRIPT_SLOT)
    expect(typed.redactPrompt).toBe(false)
    expect(typed.context).toBeUndefined()
    const fromTranscript = explainAsk('', true)
    expect(fromTranscript.prompt).toContain(TRANSCRIPT_SLOT)
    expect(fromTranscript.redactPrompt).toBe(true)
    expect(fromTranscript.context).toEqual({ kind: 'manual', tailChars: 3000, requireTranscript: true })
    const generic = explainAsk('', false)
    expect(generic.prompt).not.toContain(TRANSCRIPT_SLOT)
    expect(generic.context).toBeUndefined()
  })

  it('fixed coach actions carry an empty routeOn, so the scaffold text never raises their tier', () => {
    expect(noDecisionAsk().routeOn).toBe('')
    expect(explainAsk('x', false).routeOn).toBe('')
    expect(explainAsk('', true).routeOn).toBe('')
    expect(assistAsk().routeOn).toBe('')
    expect(assistAsk()).toMatchObject({ prompt: assistPrompt(), redactPrompt: true })
  })

  it('a typed copilot question routes on its own words and keeps the transcript context', () => {
    const ask = typedCallAsk('why?')
    expect(ask.routeOn).toBe('why?')
    expect(ask.prompt).toBe(withContext('why?'))
    expect(ask.context).toEqual({ kind: 'manual', tailChars: 3000, requireTranscript: false })
  })

  it('the last-THEM slot is a distinct token', () => {
    expect(LAST_THEM_SLOT).not.toBe(TRANSCRIPT_SLOT)
  })
})

describe('fixed screen actions stay on the base tier (what the ask:start payload carries to routeTier)', () => {
  const prompts = {
    assist: assistPrompt(),
    whatNext: buildWhatNextPrompt('', 'screen'),
    explain: withContext('Explain what is on my screen in simple terms.'),
    explainBare: 'Explain what is on my screen in simple terms.',
    summarize: withContext('Summarize what is on my screen.')
  }
  const tierOf = (prompt: string, fixed: boolean): string => {
    const opts = fixed ? fixedAction({ label: 'Viewed screen' }) : { label: 'Viewed screen' }
    return routeTier(buildAskStart('a', { mode: 'vision', prompt, ...opts }), 'auto')
  }

  it.each(Object.entries(prompts))('%s: the fixed action routes base', (_name, prompt) => {
    expect(tierOf(prompt, true)).toBe('base')
  })

  it('the instruction scaffold alone does not raise the tier either: routing judges the question, not the boilerplate', () => {
    expect(tierOf(prompts.explain, false)).toBe('base')
    expect(tierOf(prompts.summarize, false)).toBe('base')
  })

  it('keeps every other option of the action untouched', () => {
    expect(fixedAction({ label: 'x', redactPrompt: true })).toEqual({ label: 'x', redactPrompt: true, routeOn: '' })
  })
})

describe('post-call coaching asks stay on the base tier with the real prompt builders', () => {
  const asks = {
    coldCallCoaching: coldCallCoachingAsk('THEM: not now.\nYOU: understood, thank you.'),
    emailRecap: emailRecapAsk('Kickoff', 'We agreed on a pilot in March.', '\n\nRelevant proven wins: one'),
    emailRecapNoTitle: emailRecapAsk(undefined, 'We agreed on a pilot in March.', ''),
    bookMeetings: bookMeetingsAsk('People to invite or send to: Maria Silva')
  }

  it.each(Object.entries(asks))('%s: routes base in auto mode', (_name, ask) => {
    expect(ask.routeOn).toBe('')
    expect(routeTier(buildAskStart('a', ask), 'auto')).toBe('base')
  })

  it('the empty routeOn also keeps a fixed action from handing over to the step-up model', () => {
    const rule = { mode: 'answer', tier: 'base', thinkingMode: 'auto', stepUpReady: true } as const
    const may = (routeOn?: string): boolean => mayAskForStepUp({ ...rule, routeOn, localOnly: false, isStepUp: false })
    for (const ask of Object.values(asks)) expect(may(ask.routeOn)).toBe(false)
    expect(may(undefined)).toBe(true)
  })

  it('keeps the prompt content and the transcript redaction flag', () => {
    expect(asks.coldCallCoaching.redactPrompt).toBe(true)
    expect(asks.coldCallCoaching.prompt).toContain('THEM: not now.')
    expect(asks.emailRecap.prompt).toContain('Meeting title: Kickoff')
    expect(asks.emailRecap.prompt).toContain('Relevant proven wins: one')
    expect(asks.emailRecapNoTitle.prompt).not.toContain('Meeting title')
    for (const ask of [asks.emailRecap, asks.bookMeetings]) expect(ask).not.toHaveProperty('agentOverride')
    expect(asks.bookMeetings.prompt).toContain('Coaching notes:\nPeople to invite or send to: Maria Silva')
  })
})
