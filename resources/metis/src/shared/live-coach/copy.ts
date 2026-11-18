import type { ChecklistItem, CueType } from './types'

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
    description: 'Short private cues while you record a call. One at a time. Nothing is sent to anyone.',
    toggle: 'Live coach',
    intensityLabel: 'How often',
    calm: 'Calm: only the essentials, at most one cue every 3 minutes.',
    standard: 'Standard: at most one cue every 90 seconds.',
    hard: 'Coach me hard: stricter targets, still at most one cue every 90 seconds.'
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
    tipHeading: 'One thing to try next time'
  },
  actions: {
    heading: 'Commitments',
    draftEmail: 'Draft email',
    copyTeams: 'Copy Teams message',
    saveAction: 'Save as action',
    copyAgenda: 'Copy for agenda',
    note: 'Nothing is sent until you click.',
    draftDone: 'Draft created in Outlook.',
    copied: 'Copied.',
    saved: 'Saved to actions.'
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
