import type { ChecklistItem, CueLine, CueType, ScoreDimension, ScoreLevel } from './types'

/** Single source of every Live coach string. The same table is in DESIGN.md. */
export const LIVE_COACH_COPY = {
  cue: {
    paceMonologue: 'You have talked for {n} min. Ask a question and listen.',
    paceShare: 'You are doing most of the talking. Hand over with a question.',
    clarityLong: 'That question was long. Ask it again in one short sentence.',
    clarityCheck: 'Not sure it landed? Ask one short question instead.',
    commitmentYou: 'Captured your commitment: {text}',
    commitmentThem: 'Captured their commitment: {text}',
    discovery: {
      context: 'You have not asked about their context yet.',
      pain: 'No pain point yet. Ask what is hardest today.',
      impact: 'No number yet. Ask how much time or money this costs.',
      tools: 'Ask which tools they use today.',
      stakeholders: 'Ask who else is involved in the decision.',
      timeline: 'Ask when they need this by.',
      nextStep: 'No next step yet. Agree who does what, and by when.'
    } satisfies Record<ChecklistItem, string>,
    closeTimed: 'Five minutes left. Agree the next step: who and when.',
    closeUntimed: 'The call is wrapping up. Agree the next step: who and when.'
  },
  buttons: { done: 'Done', notUseful: 'Not useful' },
  idle: 'Listening. I will speak up only when it helps.',
  paused: {
    transcript: 'Coach paused: transcript unavailable. Cues come back when the transcript does.',
    quiet: 'Cues are held while Quiet mode is on.',
    user: 'Cues paused.',
    resume: 'Resume'
  },
  pauseControl: 'Pause cues',
  modelOff: 'AI checks are off right now. Pace and clarity cues still work.',
  lock: 'Only you can see this.',
  unprotected: { text: 'Others can see this if you share your screen.', button: 'Hide it' },
  orgOff: 'Your organisation has turned coaching off.',
  headings: {
    talkTime: 'Talk time',
    checklist: 'Checklist',
    captured: 'Captured',
    pains: 'Pains',
    tools: 'Tools',
    people: 'People',
    commitments: 'Commitments'
  },
  talkTarget: 'Aim for 35 to 50%',
  checklistLabels: {
    context: 'Context',
    pain: 'Pain',
    impact: 'Impact',
    tools: 'Current tools',
    stakeholders: 'Stakeholders',
    timeline: 'Timeline',
    nextStep: 'Next step'
  } satisfies Record<ChecklistItem, string>,
  capturedEmpty: 'Nothing captured yet.',
  strip: {
    you: '{p}% you',
    progress: '{done} of 7',
    commitments: '{n} commitments',
    open: 'Open coach',
    close: 'Close coach'
  },
  settings: {
    title: 'Live coach',
    description:
      'Short private cues while you record a call, one at a time. Short parts of the transcript go to your company AI to check things off. Nothing is shown to other people on the call.',
    toggle: 'Live coach',
    intensityLabel: 'How often',
    calm: 'Gentle: a tip about every minute',
    standard: 'Standard: a tip about every 30 seconds',
    hard: 'Strict: a tip about every 10 seconds'
  },
  scorecard: {
    title: 'Call scorecard',
    dimensions: {
      framing: 'Framing',
      discovery: 'Discovery depth',
      impact: 'Impact quantified',
      listening: 'Listening',
      stakeholders: 'Stakeholder map',
      nextSteps: 'Next steps'
    },
    levels: { strong: 'Strong', ok: 'OK', work: 'Work on this', none: 'Not enough evidence' },
    tipHeading: 'One thing to try next time',
    jump: 'Jump to {time} in the transcript',
    tips: {
      nextSteps: 'Before you hang up, agree who does what and by when.',
      listening: 'Ask one question, then wait for the full answer before you speak.',
      impact: 'Ask for one number: hours, money or people affected.',
      discovery: 'Ask two more open questions before you propose anything.',
      framing: 'Open with the purpose, the agenda and how much time you have.',
      stakeholders: 'Ask who else needs to agree, and what each of them cares about.'
    } satisfies Record<ScoreDimension, string>,
    notes: {
      framing: {
        strong: 'You set the purpose and the plan early.',
        ok: 'You gave part of the frame early.',
        work: 'The call started without a clear frame.',
        none: 'No framing found in the first two minutes.'
      },
      discovery: {
        strong: 'Most of the discovery topics came up.',
        ok: 'Some of the discovery topics came up.',
        work: 'Few discovery topics came up.',
        none: 'No discovery topics found.'
      },
      impact: {
        strong: 'Numbers came up more than once.',
        ok: 'A number came up once.',
        work: 'No number came up.',
        none: 'No number came up.'
      },
      listening: {
        strong: 'Your talk time and turns were balanced.',
        ok: 'You spoke a little more than ideal.',
        work: 'You did most of the talking or spoke for long stretches.',
        none: 'Not enough speech to measure listening.'
      },
      stakeholders: {
        strong: 'Several people involved were named.',
        ok: 'One person involved was named.',
        work: 'Nobody involved was named.',
        none: 'No people involved were named.'
      },
      nextSteps: {
        strong: 'A next step was agreed with a date.',
        ok: 'A next step was agreed, without a date.',
        work: 'No next step was agreed.',
        none: 'No next step found.'
      }
    } satisfies Record<ScoreDimension, Record<ScoreLevel, string>>
  },
  actions: {
    heading: 'Commitments',
    draftEmail: 'Draft email',
    copyEmail: 'Copy email',
    byYou: 'You',
    byThem: 'Them',
    copyTeams: 'Copy Teams message',
    saveAction: 'Save as action',
    copyAgenda: 'Copy for agenda',
    note: 'Nothing is sent until you click.',
    draftDone: 'Draft created in Outlook.',
    copied: 'Copied.',
    saved: 'Saved to actions.',
    failed: 'That did not work. Try again.',
    noOutlook: 'Connect Outlook in Settings to make a draft. Nothing is sent.',
    busy: 'Still working on it.'
  }
} as const

export interface CueDetail {
  item?: ChecklistItem
  minutes?: number
  by?: 'you' | 'them'
  text?: string
  timed?: boolean
  /** Which clarity cue; absent means the clarity check. */
  clarity?: 'long-question' | 'clarity-check'
}

const MAX_CUE_CHARS = 90

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Fixed one-sentence wording for a cue. Never model-written. Always one line and at most 90 characters. */
export function cueText(type: CueType, detail: CueDetail = {}): string {
  const c = LIVE_COACH_COPY.cue
  switch (type) {
    case 'pace':
      return detail.minutes === undefined ? c.paceShare : c.paceMonologue.replace('{n}', String(detail.minutes))
    case 'clarity':
      return detail.clarity === 'long-question' ? c.clarityLong : c.clarityCheck
    case 'commitment': {
      const template = detail.by === 'them' ? c.commitmentThem : c.commitmentYou
      const room = MAX_CUE_CHARS - template.replace('{text}', '').length
      const text = oneLine(detail.text ?? '')
      const shown = text.length > room ? `${text.slice(0, room - 3).trimEnd()}...` : text
      return template.replace('{text}', () => shown)
    }
    case 'discovery':
      return c.discovery[detail.item ?? 'context']
    case 'close':
      return detail.timed ? c.closeTimed : c.closeUntimed
  }
}

/** The three parts of a cue card: a chip, the line to say and a short why. Fixed templates, never model-written. */
export function cueLine(_type: CueType, _detail: CueDetail = {}): CueLine {
  return { chip: '', say: '', why: '' }
}
