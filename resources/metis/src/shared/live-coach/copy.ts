import type { ChecklistItem, CueLine, CueType, ScoreDimension, ScoreLevel } from './types'

/**
 * Single source of every Live coach string: the cue card (chip, line to say, why), the next question and the panel.
 * The same tables are in DESIGN.md.
 */
export const LIVE_COACH_COPY = {
  chips: {
    pace: 'Hand over',
    clarity: 'Keep it short',
    commitment: 'Pin a date',
    discovery: 'Go deeper',
    next: 'Next line',
    close: 'Wrap up',
    reference: 'Reference',
    context: 'From your sources',
    action: 'Suggested action',
    objection: 'Handle objection',
    answer: 'From memory',
    risk: 'Spot risk',
    'next-move': 'Next move',
    recap: 'Wrap up'
  } satisfies Record<CueType, string>,
  /**
   * The three words on a cue the engine already produced. Each kind maps to one word.
   * Nothing here asks a model.
   */
  priorityLabel: {
    objection: 'ACT NOW',
    risk: 'ACT NOW',
    pace: 'ACT NOW',
    close: 'ACT NOW',
    commitment: 'ACT NOW',
    action: 'ACT NOW',
    discovery: 'CONSIDER',
    clarity: 'CONSIDER',
    next: 'CONSIDER',
    'next-move': 'CONSIDER',
    reference: 'CONSIDER',
    context: 'CONSIDER',
    answer: 'REMEMBER',
    recap: 'REMEMBER'
  } satisfies Record<CueType, 'ACT NOW' | 'CONSIDER' | 'REMEMBER'>,
  /** The question for each checklist item: the say line of a discovery cue and the standing "Then ask" line. */
  ask: {
    context: 'Tell me about your team and what you do day to day.',
    pain: 'What is the hardest part of this today?',
    impact: 'How many hours a week does this take?',
    tools: 'Which tools do you use for this today?',
    stakeholders: 'Who else is involved in this decision?',
    timeline: 'When do you need this in place?',
    nextStep: 'What should we each do next, and by when?'
  } satisfies Record<ChecklistItem, string>,
  discoveryWhy: {
    context: 'Their context has not come up yet.',
    pain: 'No pain point yet.',
    impact: 'No number yet.',
    tools: 'Their current tools have not come up yet.',
    stakeholders: 'Nobody else has been named yet.',
    timeline: 'No date yet.',
    nextStep: 'No next step yet.'
  } satisfies Record<ChecklistItem, string>,
  cue: {
    paceMonologue: { say: 'What does that look like on your side?', why: 'You have talked for {n} min.' },
    paceShare: { say: 'What is your take on this?', why: 'You are doing most of the talking.' },
    clarityLong: { say: 'Let me put that more simply.', why: 'That question ran long.' },
    clarityCheck: {
      say: 'What is your first reaction?',
      why: 'A short question lands better than asking if it was clear.'
    },
    commitmentYou: { say: 'When do you need that from me?', why: 'You promised: {text}' },
    commitmentThem: { say: 'When could you get that to me?', why: 'They promised: {text}' },
    closeTimed: { say: 'Before we wrap up, who does what, and by when?', why: 'Five minutes left, no next step yet.' },
    closeUntimed: {
      say: 'Before we wrap up, who does what, and by when?',
      why: 'The call is wrapping up, no next step yet.'
    },
    objection: { say: 'What would need to be true for this to work?', why: 'They raised a concern worth answering.' },
    answer: { say: 'Here is what we already have on that.', why: 'It is in your notes from an earlier meeting.' },
    risk: { say: 'Let us name the risk before we move on.', why: 'Something just said can change the deal.' },
    nextMove: { say: 'The next useful step is a dated owner.', why: 'The call needs one concrete move.' },
    recap: { say: 'Let me recap the open promises and owners.', why: 'A short recap keeps the close honest.' }
  },
  /** The one line the pre-call brief may add during a call, from your own notes. Fixed wording, never model-written. */
  context: {
    chip: 'From your notes',
    you: {
      say: 'Before we go on, let me update you on what I promised last time.',
      why: 'Still open from last time: {text}'
    },
    them: { say: 'Last time you took something on. Has it come together yet?', why: 'They promised: {text}' }
  },
  /** Tips from the connections you allowed. Their words are data: shown, never obeyed. */
  sources: {
    referenceSay: 'Relevant reference: {title}',
    referenceWhy: 'Why: {why}',
    referenceWhyNone: 'It matches what they just said.',
    fallbackSay: 'One of your connections has something that may help.',
    contextWhy: 'From {label}: {why}',
    contextWhyNone: 'From {label}.',
    actionSay: 'Add this to {label}?',
    actionWhy: 'You promised it on this call. Nothing is added until you confirm.',
    actionButton: 'Add to {label}',
    actionAsked: 'Waiting for you to confirm.',
    actionFailed: 'That did not go through. Nothing was added.',
    settingsTitle: 'Connections',
    settingsHelp:
      'Each connection stays off until you switch it on. The coach can read it and suggest a next step. A search sends the company name and up to three short topics, never the transcript. Nothing is written until you confirm.',
    coachOff: 'The coach is off. A connection you switch on here is not read until the coach is on.',
    coachOffNoAudio:
      'The coach is off. No microphone or speaker was found, so it cannot be turned on, and these connections are not read.',
    switchLabel: 'Let the coach use this',
    notConnected: 'Not connected yet',
    noReadTool: 'Connected, but it has no read-only search the coach can use',
    actionOnly: 'The coach may suggest adding a task here. You confirm each one.',
    none: 'No other connections yet. Connect one in Settings → Brain, under Connections, then switch it on here.',
    loading: 'Loading connections.'
  },
  intel: {
    title: 'Company intel',
    help: 'The coach can use these sources before a call with an outside company, and during it. Every source stays off until you switch it on. Only the company name leaves this device, never your meeting, your attendees or what is said.',
    coachOff: 'The coach is off. Switch it on above, then choose sources.',
    coachOffNoAudio:
      'The coach is off. No microphone or speaker was found, so it cannot be turned on, and these sources are not read.',
    switchLabel: 'Let the coach use this source',
    slot: 'Set up by your company. Not available yet.',
    loading: 'Loading sources.',
    testTitle: 'Test with a company',
    testPlaceholder: 'A company name, for example Microsoft',
    testButton: 'Show the brief',
    testing: 'Looking it up.',
    testTimeout: 'Took too long. Try again.',
    testOff: 'Switch on at least one source above, and the coach, first.',
    testUnclear: 'That does not look like a company name.',
    testEmpty: 'Nothing from your sources in the last 90 days.',
    testFailed: 'Could not reach: {sources}.',
    testNeedsContact: 'SEC filings need a contact address from your company. Ask your IT admin to set it.',
    tiers: { A: 'Official', B: 'Reputable news', C: 'Reference' }
  },
  buttons: { done: 'Used it', notUseful: 'Skip' },
  thenAsk: 'Then ask',
  nextLabel: 'Next question',
  followUps: '{n} follow-ups saved for after the call',
  followUpsOne: '1 follow-up saved for after the call',
  idle: 'Listening. I will speak up only when it helps.',
  waiting: 'Nothing to add right now. I am here if you need me.',
  paused: {
    transcript: 'Coach paused: transcript unavailable. Cues come back when the transcript does.',
    quiet: 'Cues are held while Quiet mode is on.',
    user: 'Cues paused.',
    resume: 'Resume'
  },
  /** Placeholder wording until the owner approves the legal text. */
  consent: {
    text: 'Use the live coach for this meeting?',
    settingsText:
      'Turn on the live coach? You get a short private tip during a call, only for you, never shown to the other people. Short parts of the transcript go to your company AI to check things off.',
    accept: 'Accept',
    refuse: 'Refuse'
  },
  /** The right-edge card while no recommendation is live. Never an empty panel, never a made-up tip. */
  edgeWaiting: 'The coach is quiet until a call gives it something worth saying.',
  /** Beside one real tip: who the card is for. */
  forYou: 'This is only for the person using Métis, never shown to the other people on the call.',
  /** The short name of each state's icon, for people who cannot see it. The words beside the icon say the rest. */
  statusIcon: {
    on: 'Listening',
    'paused-transcript': 'Transcript unavailable',
    'paused-quiet': 'Quiet mode',
    'paused-user': 'Paused'
  },
  pauseControl: 'Pause cues',
  modelOff: 'AI checks are off right now. Pace and clarity cues still work.',
  noAi: 'No AI connected yet. Pace tips only.',
  micOnly: 'Only your microphone is heard.',
  lock: 'Only you can see this.',
  unprotected: { text: 'Others can see this if you share your screen.', button: 'Hide it' },
  orgOff: 'Your organisation has turned coaching off.',
  settings: {
    title: 'Live coach',
    description:
      'During a call you get a short private tip, only for you, never shown to the other people, and only after you allow it. ' +
      'Every call still asks first. Short parts of the transcript go to your company AI to check things off.',
    descriptionOn:
      'During a call you get a short private tip, only for you, never shown to the other people. ' +
      'Every call still asks first. Short parts of the transcript go to your company AI to check things off.',
    /** Shown only once the device list is known and this computer has no input and no output. */
    noAudio: 'No microphone or speaker was found, so no transcript is sent to your company AI.',
    toggle: 'Live coach',
    intensityLabel: 'How often',
    calm: 'Gentle: a tip every 15 to 60 seconds.',
    standard: 'Standard: a tip every 10 to 30 seconds.',
    hard: 'Strict: a tip every 5 to 10 seconds.'
  },
  /** The pre-call brief: what was said and promised last time, from your own meeting notes. */
  brief: {
    title: 'Before the call',
    open: 'Pre-call brief',
    close: 'Close brief',
    refresh: 'Refresh',
    loading: 'Reading your notes.',
    loadingSlow: 'Still reading your notes. After 10 seconds this shows what was saved.',
    refreshed: 'Last refreshed {time}',
    lastMeeting: 'Last meeting',
    youOwe: 'You promised',
    theyOwe: 'They promised',
    othersOwe: 'Also promised',
    people: 'People',
    objections: 'Concerns they raised',
    news: 'Recent news',
    questions: 'Questions to ask',
    undated: 'undated',
    companyIntel: 'Company intel',
    empty: 'Nothing on file for this meeting yet.',
    emptyRest: 'Nothing else is on file.',
    unavailable: 'The brief is not available right now.'
  },
  /** Settings → Coach. External is on by default. Internal is off until the person turns it on. */
  recapSettings: {
    title: 'Before a meeting',
    external: 'External meetings',
    externalHint:
      'On by default. Shows five minutes before a meeting with someone outside your company. Outside means an attendee domain is not the allowed email domain in Settings → Meetings. If that domain is empty, a meeting is treated as external until you save a domain there.',
    internal: 'Internal meetings',
    internalHint: 'Off until you turn it on. A meeting is internal when every attendee domain is that same domain.'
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
  /** The ready words of a source cue (reference, context, action). */
  say?: string
  why?: string
}

/**
 * The Settings → Coach disclosure. Unknown devices, or any listed input or output, keep the call disclosure.
 * Zero inputs and zero outputs cannot produce a live listen, and an imported meeting does not feed this check,
 * so the line must not promise that a transcript is sent.
 */
export function coachSettingsDescription(
  on: boolean,
  devices: { input: number; output: number } | null | undefined
): string {
  if (devices != null && devices.input === 0 && devices.output === 0) return LIVE_COACH_COPY.settings.noAudio
  return on ? LIVE_COACH_COPY.settings.descriptionOn : LIVE_COACH_COPY.settings.description
}

export type CoachPriorityLabel = (typeof LIVE_COACH_COPY.priorityLabel)[CueType]

/** The priority word for a cue kind the engine already stored. */
export function coachCueLabel(type: CueType): CoachPriorityLabel {
  return LIVE_COACH_COPY.priorityLabel[type]
}

const MAX_CUE_CHARS = 90

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * The three parts of a cue card: a chip, the line to say and a short why. Fixed templates, never model-written.
 * Each part is one line of at most 90 characters.
 */
export function cueLine(type: CueType, detail: CueDetail = {}): CueLine {
  const c = LIVE_COACH_COPY.cue
  const chip = LIVE_COACH_COPY.chips[type]
  switch (type) {
    case 'pace':
      return detail.minutes === undefined
        ? { chip, ...c.paceShare }
        : { chip, say: c.paceMonologue.say, why: c.paceMonologue.why.replace('{n}', String(detail.minutes)) }
    case 'clarity':
      return { chip, ...(detail.clarity === 'long-question' ? c.clarityLong : c.clarityCheck) }
    case 'commitment': {
      const { say, why } = detail.by === 'them' ? c.commitmentThem : c.commitmentYou
      const room = MAX_CUE_CHARS - why.replace('{text}', '').length
      const text = oneLine(detail.text ?? '')
      const shown = text.length > room ? `${text.slice(0, room - 3).trimEnd()}...` : text
      return { chip, say, why: why.replace('{text}', () => shown) }
    }
    case 'next':
    case 'discovery': {
      const item = detail.item ?? 'context'
      return { chip, say: LIVE_COACH_COPY.ask[item], why: LIVE_COACH_COPY.discoveryWhy[item] }
    }
    case 'close':
      return { chip, ...(detail.timed ? c.closeTimed : c.closeUntimed) }
    case 'objection':
      return { chip, ...c.objection }
    case 'answer':
      return { chip, ...c.answer }
    case 'risk':
      return { chip, ...c.risk }
    case 'next-move':
      return { chip, ...c.nextMove }
    case 'recap':
      return { chip, ...c.recap }
    case 'reference':
    case 'context':
    case 'action':
      return {
        chip,
        say: oneLine(detail.say ?? '').slice(0, MAX_CUE_CHARS) || LIVE_COACH_COPY.sources.fallbackSay,
        why: oneLine(detail.why ?? '').slice(0, MAX_CUE_CHARS) || LIVE_COACH_COPY.sources.referenceWhyNone
      }
  }
}
