import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { BrainIndex, MeetingRef } from '@shared/brain'
import { isSalesReadable } from '@shared/call-type-visibility'
import { readMeetingFields } from '../features/meetings/meeting-document'
import { resolveMeetingsFolder } from '../transcripts'
import { parseRecapMarkdown } from '../transcripts-recap'
import { extractRecapBody } from './deterministic-extraction'
import { askedDays, asksWhatHappened, looksBack, titleInQuestion, type AskedDays } from './asked-meeting'
import { APP_NOTE_FILE, extractionSlug, readSourceText } from './inputs'
import { loadMeetingExtraction } from './store'

/** The most recent meetings of the named people and companies that are read, and what one may add. */
const MAX_NOTE_MEETINGS = 3
const MAX_NOTE_CHARS = 1200
/** How many of the newest meetings are looked at to find those three. */
const MAX_LOOKED_AT = 12

/** A saved line usually brings its own full stop: without this the joined note reads "signed.. Next". */
const bare = (text: string): string => text.replace(/[\s.;]+$/, '')
const sentence = (label: string, rows: readonly string[]): string => {
  const text = `${label}: ${rows.map(bare).join('; ')}`
  return /[!?…]$/.test(text) ? text : `${text}.`
}

/**
 * A meeting title as a cite may hold it. A person types titles freely, and the cite is read back from the text: square
 * brackets would end it, a double quote or a line break would end the line or the fenced block around it.
 */
export function citeTitle(ref: MeetingRef): string {
  const title = (ref.title ?? '').replaceAll('[', '(').replaceAll(']', ')').replaceAll('"', "'")
  return title.replace(/\s+/g, ' ').trim().slice(0, 100).trim() || ref.file
}

/** What a saved meeting's notes hold in their known sections, as sentences; '' when they hold none. */
function noteSentences(text: string, type: string | undefined): string {
  const recap = parseRecapMarkdown(extractRecapBody(text, type))
  const actions = recap.actionItems.map((item) => {
    const who = [item.owner, item.dueDateText && `due ${item.dueDateText}`].filter(Boolean).join(', ')
    return who ? `${bare(item.text)} (${who})` : item.text
  })
  return [
    recap.decisions.length ? sentence('Decisions', recap.decisions) : '',
    actions.length ? sentence('Action items', actions) : '',
    recap.openQuestions.length ? sentence('Open questions', recap.openQuestions) : '',
    recap.overview ? `Overview: ${recap.overview}` : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/** A saved meeting's notes: the sentences of the known sections, and its whole summary as it stands. */
export function savedNotes(text: string): { sentences: string; body: string } {
  const { type } = readMeetingFields(text)
  return { sentences: noteSentences(text, type), body: extractRecapBody(text, type) }
}

/**
 * One cited line per recent meeting with what its saved summary holds: overview, decisions, action items
 * and open questions.
 * Only a file that still has the bytes ingestion saw is read, the same proof its citation carries at send time.
 */
export async function meetingNotesLines(
  s: Settings,
  refs: readonly MeetingRef[],
  receipts: BrainIndex['ingested']
): Promise<string[]> {
  const byFile = new Map(refs.map((ref) => [ref.file, ref]))
  const recent = [...byFile.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_NOTE_MEETINGS)
  const lines = await Promise.all(
    recent.map(async (ref) => {
      const team = ref.file.match(/^team\/([^/]+)\/([^/]+)$/)
      const root = team
        ? (s.teamTranscriptFolders ?? []).find((folder) => basename(folder) === team[1])
        : resolveMeetingsFolder(s)
      if (!root) return ''
      const read = await readSourceText(join(root, team ? team[2]! : ref.file))
      if (read.status !== 'ok' || read.observation.sourceDigest !== receipts[ref.file]?.sourceDigest) return ''
      const fields = readMeetingFields(read.text)
      // A reference built from the ingest log has no title, and its date is only what the file name or disk says.
      const held = ref.title ? ref : { ...ref, title: fields.title ?? '', date: fields.date?.slice(0, 40) || ref.date }
      const said = noteSentences(read.text, fields.type)
      if (!said) return ''
      const title = citeTitle(held)
      const cite = held.date ? `"${title}" (${held.date})` : `"${title}"`
      return `- Notes of ${cite}: ${said.replace(/\s+/g, ' ').slice(0, MAX_NOTE_CHARS)}`
    })
  )
  return lines.filter(Boolean)
}

/** What the person typed into the box. Anything Métis, a button or a microphone wrote is not a typed question. */
export interface AskedWords {
  inputOrigin?: string
  /** During a call the prompt also holds the transcript, and this holds the typed words alone. */
  routeOn?: string
  prompt: string
}

// A call for tenders (appel d'offres) or to action is no meeting.
const MEETING = String.raw`(?:meetings?|calls?(?!\s+(?:for\s+(?:tenders?|proposals?|bids?|papers|applications)|to\s+action))|reunions?|appels?(?!\s+(?:d'offres?|a\s+(?:projets?|candidatures?|l'action)))|rencontres?)`
/** "last, latest, previous or recent meeting or call", yesterday's too, in English or French (accents removed). */
const RECENT_MEETING = [
  // Up to two words between ("last steering committee meeting"), never the ones that start another phrase.
  String.raw`\b(?:last|latest|previous|recent|yesterday's|derniere?s?|precedente?s?|recente?s?)\s+(?:(?!(?:to|the|a|an|of|i|we|you|hire)\b)[\w'-]+\s+){0,2}${MEETING}\b`,
  String.raw`\b${MEETING}\s+(?:from\s+)?last\s+week\b`,
  String.raw`\b${MEETING}\s+(?:de\s+)?la\s+semaine\s+(?:derniere|passee)\b`,
  String.raw`\b${MEETING}\s+(?:precedente?s?|passee?s?|recente?s?|derniere)\b`,
  String.raw`\b(?:yesterday|hier)\b[^.?!]{0,40}\b${MEETING}\b`,
  String.raw`\b${MEETING}\b[^.?!]{0,40}\b(?:yesterday|hier)\b`
].map((source) => new RegExp(source))

/** The typed words, lower case and without accents. */
const folded = (asked: AskedWords): string =>
  (asked.routeOn || asked.prompt).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('’', "'")

const namesLastMeeting = (words: string): boolean => RECENT_MEETING.some((pattern) => pattern.test(words))

export function asksAboutRecentMeeting(asked: AskedWords): boolean {
  return asked.inputOrigin === 'user-typed' && namesLastMeeting(folded(asked))
}

/** "Last week's" or "last Tuesday's" meeting says when it was; it does not ask for the last one. */
const LAST_DAY =
  /\blast\s+(?:week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?:'s)?|\b(?:semaine|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+(?:dernier|derniere|passee?)\b/g

/** The time Métis puts in the name of a meeting it saves. */
const STAMPED = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})-/

/** When a meeting was held: the stamp in its name, else when the file last changed. */
function heldAt(key: string, sourceVersion: string | undefined): string {
  const named = basename(key).match(STAMPED)
  if (named) return `${named[1]}T${named[2]}:${named[3]}:${named[4]}`
  const changed = new Date(Number(sourceVersion?.split(':')[0]))
  return Number.isNaN(changed.getTime()) ? '' : changed.toISOString()
}

/** Stamped meetings first: rewriting an older note without a stamp must not make it the last meeting. */
const rank = (ref: { file: string; date: string }): string => `${Number(STAMPED.test(basename(ref.file)))}${ref.date}`

/** One not read yet, changed since, confidential or an interview is not among them: none may pass for the last one unsaid. */
export const NEWEST_MAY_BE_MISSING =
  'Recent meetings whose notes could be read. The latest meeting may be missing from them: give the date of each one you use.'

/** The question named a meeting: one not read yet or confidential may not pass for one that never was. */
export const ASKED_MAY_BE_MISSING =
  'Meetings asked about by name or date. Some may be missing here: never say that there was no such meeting, and give the date of each one you use.'

export interface MeetingsForQuestion {
  notes: Array<{ ref: MeetingRef; line: string }>
  /** The question named a meeting by its title or its day, so the caveat goes out even without notes. */
  named: boolean
  caveat: string
}

/**
 * The notes a typed question asks for by naming a meeting (title, week, date) or "my last meeting". Judged on the typed
 * words alone, because during a call the lookup text also holds every name said in it.
 */
export async function newestForQuestion(
  s: Settings,
  receipts: BrainIndex['ingested'],
  asked: AskedWords | undefined,
  lookup: {
    names(words: string): boolean
    /** The meeting files of the people, companies and deals the question named. */
    theirs: ReadonlySet<string>
    confidential(): Promise<ReadonlySet<string>>
  }
): Promise<MeetingsForQuestion> {
  const none = { notes: [], named: false, caveat: NEWEST_MAY_BE_MISSING }
  if (asked?.inputOrigin !== 'user-typed') return none
  const words = folded(asked)
  const days = askedDays(words, new Date())
  const recent = asksAboutRecentMeeting(asked)
  if (!days && !recent && !asksWhatHappened(words)) return none
  const namesSomeone = lookup.names(asked.routeOn || asked.prompt)
  // A named person, company or deal picks among its own meetings; a day alone has to say it is about a meeting.
  const byDay =
    Boolean(days) && looksBack(words) && (namesSomeone || new RegExp(String.raw`\b${MEETING}\b`).test(words))
  const only = namesSomeone ? lookup.theirs : null
  const named = await namedMeetings(s, receipts, words, days, byDay, only, lookup)
  // "In our last meeting, what did we plan for Monday?": the day may be the subject, so the last meeting stays first.
  if (namesLastMeeting(words.replace(LAST_DAY, ' ')) && !namesSomeone && !named.titled && named.notes.length) {
    const newest = await newestMeetingNotes(s, receipts, await lookup.confidential())
    const both = [...newest.slice(0, 1), ...named.notes, ...newest.slice(1)]
    const notes = [...new Map(both.map((note) => [note.ref.file, note])).values()].slice(0, MAX_NOTE_MEETINGS)
    return { ...none, notes }
  }
  if (named.notes.length || (named.asked && !recent))
    return { notes: named.notes, named: true, caveat: ASKED_MAY_BE_MISSING }
  if (!recent || namesSomeone) return none
  return { ...none, notes: await newestMeetingNotes(s, receipts, await lookup.confidential()) }
}

/** The meetings "my last meeting" or a named one may be among, newest first. */
function ownMeetings(receipts: BrainIndex['ingested']) {
  return (
    Object.entries(receipts)
      .filter(([, r]) => r.ok && !r.skipped && r.sourceDigest && r.sourceRootId)
      // A team folder holds colleagues' meetings: none of them is ever one of these.
      .filter(([file]) => !file.startsWith('team/') && !APP_NOTE_FILE.test(basename(file)))
      .map(([file, r]) => ({ file, date: heldAt(file, r.sourceVersion), title: '', sourceRootId: r.sourceRootId }))
      .sort((a, b) => rank(b).localeCompare(rank(a)))
  )
}

/** The local day in a meeting's name. A note without that stamp has no known day. */
const stampedDay = (file: string): string => basename(file).match(STAMPED)?.[1] ?? ''

/**
 * Meetings whose title stands in the question, narrowed by its days; with a day and no title, the meetings of those days.
 * `asked` says a meeting was named, whether or not its notes may be sent. A meeting has two names: the one in its file,
 * which History shows (invitation or the person's own), and the one its stored extraction gave it, which answers cite.
 * Both are compared for at most MAX_LOOKED_AT meetings.
 */
async function namedMeetings(
  s: Settings,
  receipts: BrainIndex['ingested'],
  words: string,
  days: AskedDays | null,
  byDay: boolean,
  only: ReadonlySet<string> | null,
  lookup: { confidential(): Promise<ReadonlySet<string>> }
): Promise<{ asked: boolean; titled: boolean; notes: MeetingsForQuestion['notes'] }> {
  const inDays = ownMeetings(receipts).filter((ref) => {
    const day = stampedDay(ref.file)
    return !days || (day >= days.from && day <= days.to)
  })
  const looked = await Promise.all(
    inDays.slice(0, MAX_LOOKED_AT).map(async (ref) => ({
      ref,
      stored: await loadMeetingExtraction(s, extractionSlug(ref.file)),
      title: await fileTitle(s, ref.file)
    }))
  )
  const titled = looked.filter(
    ({ stored, title }) => titleInQuestion(title, words) || (stored && titleInQuestion(stored.title24, words))
  )
  const ofTheDay = only ? looked.filter(({ ref }) => only.has(ref.file)) : looked
  const chosen = titled.length ? titled : byDay ? ofTheDay : []
  const asked = titled.length > 0 || byDay
  const found = { asked, titled: titled.length > 0 }
  if (!chosen.length) return { ...found, notes: [] }
  const confidential = await lookup.confidential()
  const allowed = chosen
    // An interview stays in a context of its own, also when it is named.
    .filter(({ ref, stored }) => !confidential.has(ref.file) && stored && isSalesReadable(stored))
    .slice(0, MAX_NOTE_MEETINGS)
    .map(({ ref }) => ref)
  return { ...found, notes: await notesFor(s, allowed, receipts) }
}

/** The title in an own meeting's file. It only finds the meeting: its notes still need the bytes ingestion saw. */
async function fileTitle(s: Settings, file: string): Promise<string> {
  const read = await readSourceText(join(resolveMeetingsFolder(s), file))
  return read.status === 'ok' ? (readMeetingFields(read.text).title ?? '') : ''
}

/** Each meeting's notes with the reference that proves them at send time. */
async function notesFor(
  s: Settings,
  refs: readonly MeetingRef[],
  receipts: BrainIndex['ingested']
): Promise<MeetingsForQuestion['notes']> {
  const notes = await Promise.all(
    refs.map(async (ref) => ({ ref, line: (await meetingNotesLines(s, [ref], receipts))[0] ?? '' }))
  )
  return notes.filter((note) => note.line)
}

/**
 * True when the memory stored this meeting and a sales or briefing reader may use it. The ingest log does not say what
 * kind of call a stored one was. An interview stays in a context of its own, and so does a meeting the memory has not
 * stored: not read yet, left out by policy, or saved while the memory was paused.
 */
export async function isStoredForSales(s: Settings, file: string): Promise<boolean> {
  const stored = await loadMeetingExtraction(s, extractionSlug(file))
  return stored !== null && isSalesReadable(stored)
}

/**
 * The notes of the newest meetings that are neither confidential nor an interview. Only meetings the ingest log has a
 * receipt for, so nothing is sent that cannot be proved.
 */
async function newestMeetingNotes(
  s: Settings,
  receipts: BrainIndex['ingested'],
  confidential: ReadonlySet<string>
): Promise<MeetingsForQuestion['notes']> {
  const candidates = ownMeetings(receipts)
    .filter((ref) => !confidential.has(ref.file))
    .slice(0, MAX_LOOKED_AT)
  const newest: typeof candidates = []
  for (const ref of candidates) {
    if (await isStoredForSales(s, ref.file)) newest.push(ref)
    if (newest.length === MAX_NOTE_MEETINGS) break
  }
  return notesFor(s, newest, receipts)
}
