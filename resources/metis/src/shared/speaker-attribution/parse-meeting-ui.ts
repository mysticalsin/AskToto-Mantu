import { acceptSpeakerName, cleanSpeakerText } from './names'
import type { MeetingApp, MeetingUiNode, MeetingUiSnapshot, ParsedMeetingUi, SpeakerObservation } from './types'

const CAPTION_REGION = /\b(captions?|subtitles?|live transcript)\b/i
const ROSTER_REGION = /\b(participants?|attendees?|people|in this meeting|in the meeting)\b/i
const SPEAKING = /\b(speaking|active speaker|currently speaking|is talking)\b/i
const CAPTION_LINE = /^([^:]{2,80}):\s+(\S[\s\S]*)$/
const MAX_NODES = 800
const MAX_DEPTH = 12

type Region = 'none' | 'caption' | 'roster'

/** Title identifies the app. It is never a speaker name. */
export function appFromTitle(title: string | undefined, hint?: MeetingApp): MeetingApp {
  const text = title ?? ''
  if (/\bzoom\b/i.test(text)) return 'zoom'
  if (/\bmicrosoft teams\b|\bteams meeting\b/i.test(text)) return 'teams'
  if (/\bgoogle meet\b|\bmeet\s[-–—]/i.test(text) || /meet\.google\.com/i.test(text)) return 'meet'
  if (hint === 'zoom' || hint === 'teams' || hint === 'meet') return hint
  return 'unknown'
}

/**
 * Walk a normalized accessibility snapshot into a roster and name-bearing observations.
 * Malformed nodes are skipped. The walk is capped so a hostile or huge tree cannot run away.
 */
export function parseMeetingUi(snapshot: MeetingUiSnapshot | null | undefined): ParsedMeetingUi {
  const app = appFromTitle(snapshot?.title, snapshot?.appHint)
  if (!snapshot || !Array.isArray(snapshot.nodes)) return { app, roster: [], observations: [] }
  const atMs = Number.isFinite(snapshot.atMs) ? snapshot.atMs : 0
  const rosterTexts: string[] = []
  const captionTexts: string[] = []
  const tiles: string[] = []
  const looseLines: string[] = []
  let seen = 0
  const stack: { node: MeetingUiNode; depth: number; region: Region }[] = []
  for (let i = snapshot.nodes.length - 1; i >= 0; i--) {
    const node = snapshot.nodes[i]
    if (node && typeof node === 'object') stack.push({ node, depth: 0, region: 'none' })
  }
  while (stack.length > 0 && seen < MAX_NODES) {
    const current = stack.pop()
    if (!current) break
    seen += 1
    const region = regionOf(current.node) ?? current.region
    const leaves = stringsOf(current.node)
    if (region === 'roster') rosterTexts.push(...leaves)
    else if (region === 'caption') captionTexts.push(...leaves)
    else looseLines.push(...leaves)
    const speaking = current.node.speaking === true || leaves.some((line) => SPEAKING.test(line))
    if (speaking) {
      const flagged = current.node.speaking === true ? cleanSpeakerText(current.node.name, 80) : ''
      const candidate = speakingName(leaves) ?? (flagged.length >= 2 ? flagged : null) ?? childName(current.node)
      if (candidate) tiles.push(candidate)
    }
    const children = Array.isArray(current.node.children) ? current.node.children : []
    if (current.depth >= MAX_DEPTH) continue
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]
      if (child && typeof child === 'object') stack.push({ node: child, depth: current.depth + 1, region })
    }
  }
  const roster: string[] = []
  for (const text of rosterTexts) {
    const name = acceptSpeakerName(stripSpeaking(text), [])
    if (name && !roster.some((have) => have.toLowerCase() === name.toLowerCase())) roster.push(name)
  }
  const observations: SpeakerObservation[] = []
  for (const name of tiles) {
    const accepted = acceptSpeakerName(name, roster)
    if (accepted) observations.push({ atMs, kind: 'tile', name: accepted })
  }
  observations.push(...pairCaptions(captionTexts, atMs, roster, false))
  observations.push(...pairCaptions(looseLines, atMs, roster, true))
  return { app, roster, observations }
}

function regionOf(node: MeetingUiNode): Region | null {
  const blob = `${node.name ?? ''} ${node.description ?? ''} ${node.role ?? ''}`
  if (CAPTION_REGION.test(blob)) return 'caption'
  if (ROSTER_REGION.test(blob)) return 'roster'
  return null
}

function stringsOf(node: MeetingUiNode): string[] {
  const out: string[] = []
  for (const value of [node.name, node.description, node.value]) {
    const text = cleanSpeakerText(value, 400)
    if (text) out.push(text)
  }
  return out
}

function stripSpeaking(text: string): string {
  return text
    .replace(SPEAKING, ' ')
    .replace(/[,:;|–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function speakingName(lines: readonly string[]): string | null {
  for (const line of lines) {
    if (!SPEAKING.test(line)) continue
    const stripped = stripSpeaking(line)
    if (stripped.length >= 2) return stripped
  }
  return null
}

function childName(node: MeetingUiNode): string | null {
  const children = Array.isArray(node.children) ? node.children : []
  for (const child of children) {
    if (!child || typeof child !== 'object') continue
    const name = cleanSpeakerText(child.name, 80)
    if (name) return name
  }
  return null
}

function pairCaptions(
  texts: readonly string[],
  atMs: number,
  roster: readonly string[],
  loose: boolean
): SpeakerObservation[] {
  const out: SpeakerObservation[] = []
  const used = new Set<number>()
  for (let i = 0; i < texts.length; i++) {
    const match = CAPTION_LINE.exec(texts[i])
    if (!match) continue
    const name = acceptSpeakerName(match[1], roster, loose)
    const words = match[2].replace(/\s+/g, ' ').trim().slice(0, 400)
    if (!name || !words) continue
    out.push({ atMs, kind: 'caption', name, text: words })
    used.add(i)
  }
  // Outside a captions region, only an explicit "Name: words" line counts. Adjacent strings
  // ("prefers reduced motion" next to a note) are not a speaker.
  if (loose) return out
  for (let i = 0; i < texts.length - 1; i++) {
    if (used.has(i) || used.has(i + 1)) continue
    const name = acceptSpeakerName(stripSpeaking(texts[i]), roster, loose)
    const words = texts[i + 1].replace(/\s+/g, ' ').trim().slice(0, 400)
    if (!name || words.length < 8 || SPEAKING.test(texts[i])) continue
    if (CAPTION_LINE.test(texts[i])) continue
    out.push({ atMs, kind: 'caption', name, text: words })
    used.add(i)
    used.add(i + 1)
    i += 1
  }
  return out
}
