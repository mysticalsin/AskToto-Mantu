/**
 * Per-mode recap section layouts. Single source for recapPromptFor (prompts.ts) and the
 * summary UI (Review + Act 2 demo). Each kept mode has its own section list.
 * A retired id uses the layout of the mode it folded into.
 */
import { BUILTIN_MODE_LABELS, CONVERSATION_MODES, type BuiltinMode } from './ipc'
import { foldedModeId } from './meeting-mode'

export interface RecapSectionDef {
  /** Stable id (lowercase heading). */
  id: string
  heading: string
  /** Instruction the model sees after "## Heading:". No em-dashes. */
  instruction: string
}

export const MODE_RECAP_LAYOUTS: Record<BuiltinMode, readonly RecapSectionDef[]> = {
  general: [
    {
      id: 'title',
      heading: 'Title',
      instruction: '2 to 4 words naming what was actually discussed, no generic words like "meeting" or "call".'
    },
    { id: 'tags', heading: 'Tags', instruction: '3 to 5 short topic tags (1-2 words each) as a comma-separated line.' },
    { id: 'overview', heading: 'Overview', instruction: '2 to 3 sentences on what the meeting was and the outcome.' },
    { id: 'topics', heading: 'Topics', instruction: 'the discussion in order, as a tight bulleted timeline.' },
    {
      id: 'key-qa',
      heading: 'Key Q&A',
      instruction:
        'each substantive question asked and the concrete answer given, formatted as "- Q: [sharp question] | A: [direct answer with exact figures, dates, or status; if unresolved write Unanswered, waiting on ...]". Skip small talk.'
    },
    { id: 'decisions', heading: 'Decisions', instruction: 'what was decided.' },
    {
      id: 'action-items',
      heading: 'Action items',
      instruction:
        'concrete follow-ups starting with an action verb and specific deliverable, formatted as "- [Deliverable] | Owner: [Name] | Due: [Date]" (omit Owner or Due whenever not stated; never invent an owner or date).'
    },
    { id: 'open-questions', heading: 'Open questions', instruction: 'what was left unresolved.' }
  ],
  meeting: [
    { id: 'outcome', heading: 'Outcome', instruction: '2 to 3 sentences on where the meeting landed.' },
    {
      id: 'decisions',
      heading: 'Decisions',
      instruction: 'each decision, who owns the follow-through, and the deadline when the transcript states one.'
    },
    {
      id: 'action-items',
      heading: 'Action items',
      instruction:
        'concrete follow-ups starting with an action verb and specific deliverable, formatted as "- [Deliverable] | Owner: [Name] | Due: [Date]" (omit Owner or Due whenever not stated; never invent an owner or date).'
    },
    {
      id: 'open-questions',
      heading: 'Open questions',
      instruction: 'what was left unresolved, and what it is waiting on if stated.'
    },
    { id: 'key-numbers', heading: 'Key numbers', instruction: 'every number, date, and commitment exactly as said.' }
  ],
  sales: [
    {
      id: 'deal-snapshot',
      heading: 'Deal snapshot',
      instruction: 'account, stage, and where the deal stands after this call, from the transcript only.'
    },
    {
      id: 'buying-signals',
      heading: 'Buying signals',
      instruction: 'interest, urgency, budget, or authority that was actually voiced.'
    },
    { id: 'objections', heading: 'Objections', instruction: 'each objection and how it was answered.' },
    {
      id: 'seller-must-know',
      heading: 'What the seller must know',
      instruction: 'the facts a seller has to walk away holding: pricing, timeline, competitors, blockers.'
    },
    {
      id: 'next-steps',
      heading: 'Next steps',
      instruction:
        'the concrete moves that advance the deal, starting with an action verb, formatted as "- [Move] | Owner: [Name] | Due: [Date]" (omit Owner or Due when not stated).'
    },
    { id: 'stakeholders', heading: 'Stakeholders', instruction: 'named people and their roles when given.' }
  ],
  interview: [
    { id: 'role', heading: 'Role', instruction: 'the role being discussed, in their words.' },
    {
      id: 'qa',
      heading: 'Questions and answers',
      instruction:
        'each substantive question and the concrete substance of the answer (including examples or metrics), formatted as "- Q: [question] | A: [direct answer]".'
    },
    { id: 'examples', heading: 'Examples given', instruction: 'concrete stories or metrics the candidate used.' },
    {
      id: 'next-rounds',
      heading: 'Next rounds',
      instruction: 'commitments about next steps, timelines, or follow-ups, only if said.'
    }
  ],
  'cold-call': [
    {
      id: 'how-it-went',
      heading: 'How the call went',
      instruction: 'whether it reached the target, how the opener landed, interest versus polite brush-off.'
    },
    { id: 'objections', heading: 'Objections', instruction: 'every objection and how it was met.' },
    { id: 'qualifying', heading: 'Qualifying facts', instruction: 'facts learned about the prospect.' },
    { id: 'commitment', heading: 'Commitment', instruction: 'any commitment made, with a date when one was given.' }
  ]
}

export function recapLayoutFor(mode: string): readonly RecapSectionDef[] {
  const id = foldedModeId(typeof mode === 'string' ? mode.trim() : '')
  if (Object.prototype.hasOwnProperty.call(MODE_RECAP_LAYOUTS, id)) return MODE_RECAP_LAYOUTS[id as BuiltinMode]
  return MODE_RECAP_LAYOUTS.general
}

export function recapLayoutHeadings(mode: string): string[] {
  return recapLayoutFor(mode).map((s) => `## ${s.heading}:`)
}

/** Every built-in mode is listed, in BUILTIN_MODE_LABELS order. */
export function allBuiltinRecapModes(): BuiltinMode[] {
  return CONVERSATION_MODES.slice()
}

export function builtinModeLabel(mode: BuiltinMode): string {
  return BUILTIN_MODE_LABELS[mode]
}

export interface SplitRecapSection {
  heading: string
  body: string
}

/** Split a recap markdown doc on `## ` headings (same shape parseRecapMarkdown uses). */
export function splitRecapSections(markdown: string): SplitRecapSection[] {
  const md = typeof markdown === 'string' ? markdown : ''
  const out: SplitRecapSection[] = []
  for (const part of md.split(/^##\s+/m)) {
    const nl = part.indexOf('\n')
    const headRaw = (nl === -1 ? part : part.slice(0, nl)).trim()
    const body = nl === -1 ? '' : part.slice(nl + 1).trim()
    const heading = headRaw.replace(/:\s*$/, '').trim()
    if (heading) out.push({ heading, body })
  }
  return out
}

/** A summary's title line without the quotes, emphasis and end punctuation models copy from the prompt. */
export function cleanRecapTitle(line: string): string {
  return line
    .trim()
    .replace(/^["'“”*_\s]+|["'“”*_\s]+$/g, '')
    .replace(/[.!?,;:]+$/, '')
    .trim()
    .slice(0, 60)
}

/** The title a summary gives itself under "## Title"; '' when it gives none worth showing. */
export function recapOwnTitle(markdown: string): string {
  const section = splitRecapSections(markdown).find((s) => /^title\b/i.test(s.heading))
  if (!section) return ''
  const title = cleanRecapTitle(section.heading.replace(/^title\s*:?/i, '').trim() || section.body.split('\n')[0])
  return (title.match(/\p{L}/gu)?.length ?? 0) >= 3 ? title : ''
}
