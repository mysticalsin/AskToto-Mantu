import { basename } from 'node:path'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { refuseIfDemoTagged } from '@shared/demo-guard'
import { emailDomain } from '@shared/call-type'
import { parse, readMeetingFields, recapSectionEndIndex } from '../features/meetings/meeting-document'
import { parseRecapMarkdown } from '../transcripts-recap'
import { mainLog } from '../logger'
import { readSourceText, scanMeetingSources } from './inputs'
import { retentionGate } from './retention-stage'
import { indexUnavailable, readIndex, withEntityLock } from './store'
import { retractMeeting } from './retract-meeting'
import { publishIndexes } from './publish'
import { hasUsableProvider, ingestExtraction } from './ingest'

const FREE_MAIL_DOMAINS = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com yahoo.fr icloud.com me.com mac.com proton.me protonmail.com aol.com gmx.com zoho.com example.com example.org local.invalid'.split(
    ' '
  )
)

const GENERIC_SPEAKERS = new Set([
  'you',
  'them',
  'me',
  'self',
  'speaker',
  'unknown',
  'host',
  'guest',
  'narrator',
  'system',
  'team',
  'all',
  'everyone',
  'tbd',
  'n/a',
  'none',
  'metis',
  'métis',
  'copilot',
  'assistant',
  'moderator',
  'interviewer',
  'participant',
  'attendee'
])

const GENERIC_ACCOUNT_STOPWORDS = new Set([
  'sync',
  'meeting',
  'call',
  'weekly',
  'daily',
  'monthly',
  'standup',
  'stand-up',
  'check-in',
  'checkin',
  'review',
  'planning',
  'retro',
  'retrospective',
  'kickoff',
  'kick-off',
  'workshop',
  'update',
  'catchup',
  'catch-up',
  'debrief',
  'internal',
  'team',
  'all-hands',
  '1:1',
  '1-1',
  'one-on-one',
  'untitled',
  'imported',
  'audio',
  'notes',
  'follow-up',
  'followup',
  'q1',
  'q2',
  'q3',
  'q4',
  'h1',
  'h2',
  'fy25',
  'fy26',
  'fy27'
])

type Sector = MeetingExtraction['account'] extends { sector: infer S } | null ? S : never

const SECTOR_KEYWORDS: ReadonlyArray<readonly [Sector, RegExp]> = [
  [
    'banking',
    /\b(bank|banking|credit|treasury|wealth management|asset management|fintech|capital markets|bnp|societe generale|hsbc|barclays|jpmorgan)\b/i
  ],
  ['insurance', /\b(insurance|insurer|underwriting|actuarial|reinsurance|axa|allianz|zurich)\b/i],
  ['pharma', /\b(pharma|pharmaceutical|biotech|clinical trial|fda|ema|sanofi|novartis|roche|pfizer)\b/i],
  ['healthcare', /\b(healthcare|hospital|medical device|clinic|patient care|medtech|healthtech)\b/i],
  ['automotive', /\b(automotive|vehicle|oem|ev battery|mobility|stellantis|renault|volkswagen|bmw|tesla)\b/i],
  ['aerospace-defense', /\b(aerospace|defense|defence|avionics|satellite|airbus|thales|safran|boeing)\b/i],
  ['energy', /\b(energy|oil & gas|renewable|utilities|grid|solar|wind|nuclear|totalenergies|edf|engie|shell)\b/i],
  ['telecom', /\b(telecom|telecommunications|5g|carrier|mobile network|orange|vodafone|sfr|bouygues)\b/i],
  ['retail', /\b(retail|e-commerce|ecommerce|storefront|merchandising|carrefour|lvmh|sephora|walmart)\b/i],
  [
    'manufacturing',
    /\b(manufacturing|factory|industrial|supply chain|semiconductor|materials|owens corning|schneider|siemens)\b/i
  ],
  ['logistics', /\b(logistics|freight|shipping|warehouse|fleet|dhl|maersk|fedex)\b/i],
  ['media', /\b(media|broadcast|publishing|streaming|entertainment|advertising)\b/i],
  ['public-sector', /\b(public sector|government|ministry|municipality|federal|regulatory agency)\b/i],
  ['consumer-goods', /\b(consumer goods|fmcg|cpg|beverage|cosmetics|l'oreal|loreal|danone|unilever|nestle)\b/i],
  ['professional-services', /\b(consulting|advisory|law firm|legal services|audit|accounting|staffing)\b/i],
  ['technology', /\b(saas|cloud|software|platform|cybersecurity|ai platform|devops|data platform|kubernetes)\b/i]
]

const SALES_CUE_RE =
  /\b(rfp|rfi|rfq|renewal|proposal|pricing|contract|pilot|poc|sow|statement of work|quote|budget|deal|opportunity|extension|upsell|expansion|procurement|commercial|bid|tender|pipeline|negotiation|closing|sign-off|signature|qbr|shortlist)\b/i

const STAGE_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['negotiation', /\b(negotiat|redline|contract|sow|msa|procurement|sign-off|signature|closing|final terms)\b/i],
  ['proposal', /\b(proposal|rfp|bid|tender|pricing|quote|commercial offer)\b/i],
  ['pilot', /\b(pilot|poc|proof of concept|trial)\b/i],
  ['renewal', /\b(renewal|extension|upsell|expansion|qbr)\b/i],
  ['discovery', /\b(discovery|qualification|intro|demo|scoping)\b/i]
]

const OBJECTION_CUE_RE =
  /\b(risk|blocker|concern|objection|pushback|delay|delayed|constraint|too expensive|price worry|pricing issue|over budget|security review|legal hold|procurement delay|resource gap|missing sign-off)\b/i

const COMMITMENT_LINE_RE =
  /\b(i will|i'll|we will|we'll|let's|action item|next step|follow up|follow-up|send the|share the|prepare the|schedule the|draft the|confirm the|review the)\b/i

const DUE_HINT_RE =
  /\b(by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|end of (?:day|week|month|quarter)|eod|eow|next week|\d{1,2}\s+[a-z]+|[a-z]+\s+\d{1,2})|before\s+(?:monday|tuesday|wednesday|thursday|friday|next week|\d{1,2}\s+[a-z]+)|on\s+\d{1,2}\s+[a-z]+)\b/i

function cleanScalar(value: string): string {
  return value
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function humanizeFilename(file: string): string {
  const base = basename(file).replace(/\.md$/i, '')
  const withoutStamp = base.replace(/^\d{4}-\d{2}-\d{2}[_-]\d{6}[_-]?/, '')
  const words = (withoutStamp || base).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!words) return 'Meeting'
  return words
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
}

function domainToOrgName(domain: string): string {
  const clean = domain.trim().toLowerCase().replace(/^@/, '')
  const parts = clean.split('.').filter(Boolean)
  if (parts.length < 2) return ''
  const stem =
    parts.length >= 3 && parts[parts.length - 1].length === 2 && parts[parts.length - 2].length <= 3
      ? parts[parts.length - 3]
      : parts[parts.length - 2]
  if (!stem || stem.length < 2) return ''
  return stem
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) =>
      part.length <= 3 && /^[a-z]+$/.test(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)
    )
    .join(' ')
}

function normalizeOwnDomains(ownDomains?: readonly string[]): { domains: Set<string>; stems: Set<string> } {
  const domains = new Set<string>()
  const stems = new Set<string>()
  for (const raw of ownDomains ?? []) {
    const d = raw.trim().replace(/^@/, '').toLowerCase()
    if (!d) continue
    domains.add(d)
    const org = domainToOrgName(d).toLowerCase()
    if (org) stems.add(org)
    const first = d.split('.')[0]
    if (first && first.length >= 3) stems.add(first)
  }
  return { domains, stems }
}

function isOwnOrFreeDomain(domain: string, ownDomains: Set<string>): boolean {
  const d = domain.toLowerCase()
  if (FREE_MAIL_DOMAINS.has(d)) return true
  for (const own of ownDomains) {
    if (d === own || d.endsWith(`.${own}`)) return true
  }
  return false
}

function isUsablePersonName(raw: string): boolean {
  const name = cleanScalar(raw)
  if (!name || name.length < 2 || name.length > 64) return false
  if (isAnonymousSpeakerName(name)) return false
  const lower = name.toLowerCase()
  if (GENERIC_SPEAKERS.has(lower)) return false
  if (/^speaker\s*\d+$/i.test(name) || /^\d+$/.test(name)) return false
  if (/^(https?:\/\/|www\.)/i.test(name)) return false
  if (!/[a-zA-Z\p{L}]/u.test(name)) return false
  const words = name.split(/\s+/)
  if (words.length > 5) return false
  return true
}

function normalizeEmailToName(email: string): string {
  const local = email.split('@')[0] ?? ''
  const parts = local
    .replace(/\+.*$/, '')
    .split(/[._-]+/)
    .filter((p) => p.length >= 2 && !/^\d+$/.test(p))
  if (!parts.length) return ''
  return parts
    .slice(0, 3)
    .map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase())
    .join(' ')
}

function extractFrontmatterList(md: string, keys: readonly string[]): string[] {
  const doc = parse(md)
  if (!doc) return []
  const out: string[] = []
  const lines = doc.lines
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const match = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (!match) continue
    const key = match[1].toLowerCase()
    if (!keys.includes(key)) continue
    const rest = match[2].trim()
    if (rest.startsWith('[') && rest.endsWith(']')) {
      for (const piece of rest.slice(1, -1).split(',')) {
        const cleaned = cleanScalar(piece)
        if (cleaned) out.push(cleaned)
      }
    } else if (rest) {
      for (const piece of rest.split(/[,;]/)) {
        const cleaned = cleanScalar(piece)
        if (cleaned) out.push(cleaned)
      }
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const sub = lines[j].match(/^\s+-\s+(.*)$/)
        if (!sub) break
        const cleaned = cleanScalar(sub[1])
        if (cleaned) out.push(cleaned)
        i = j
      }
    }
  }
  return out
}

function extractSection(body: string, headingRe: RegExp): string {
  const match = headingRe.exec(body)
  if (!match) return ''
  const after = body.slice(match.index + match[0].length)
  const next = after.search(/\r?\n##\s+/)
  return (next === -1 ? after : after.slice(0, next)).trim()
}

function extractRecapBody(md: string, docType?: string): string {
  const doc = parse(md)
  const body = doc ? doc.body : md
  const notesMatch = /^## Notes & follow-ups[\r\n]+/m.exec(body)
  if (notesMatch) {
    const afterStart = body.slice(notesMatch.index + notesMatch[0].length)
    const endIdx = recapSectionEndIndex(afterStart, docType)
    return (endIdx === -1 ? afterStart : afterStart.slice(0, endIdx)).trim()
  }
  const transcriptIdx = body.search(/^## Full transcript\b/m)
  return (transcriptIdx === -1 ? body : body.slice(0, transcriptIdx)).trim()
}

function extractTranscriptLines(md: string): Array<{ speaker: string; text: string }> {
  const lines: Array<{ speaker: string; text: string }> = []
  const body = parse(md)?.body ?? md
  const transcriptMatch = /^## Full transcript[\r\n]+/m.exec(body)
  const block = transcriptMatch ? body.slice(transcriptMatch.index + transcriptMatch[0].length) : body
  for (const raw of block.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    // Format: **[10:00:00] Speaker Name:** text  OR  **Speaker Name:** text
    const bold = trimmed.match(/^\*\*(?:\[[^\]]+\]\s*)?([^:*]+?):\*\*\s*(.+)$/)
    if (bold) {
      lines.push({ speaker: cleanScalar(bold[1]), text: bold[2].trim() })
      continue
    }
    // Plain format: [10:00:00] Speaker Name: text
    const plain = trimmed.match(/^\[[^\]]+\]\s+([A-Z][\w .-]{1,40}):\s+(.+)$/)
    if (plain) {
      lines.push({ speaker: cleanScalar(plain[1]), text: plain[2].trim() })
    }
  }
  return lines
}

function extractBullets(section: string): string[] {
  const out: string[] = []
  for (const raw of section.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/)
    if (m) {
      const cleaned = m[1].trim()
      if (cleaned) out.push(cleaned)
    }
  }
  return out
}

function inferSector(text: string): Sector {
  for (const [sector, re] of SECTOR_KEYWORDS) {
    if (re.test(text)) return sector
  }
  return 'other'
}

function inferAccountFromTitleOrText(
  title: string,
  md: string,
  ownStems: Set<string>
): { name: string; confidence: 'EXTRACTED' | 'INFERRED' } | null {
  const isAcceptable = (candidate: string): boolean => {
    const clean = cleanScalar(candidate)
      .replace(/^(the|a|an)\s+/i, '')
      .trim()
    if (clean.length < 2 || clean.length > 56) return false
    const lower = clean.toLowerCase()
    if (ownStems.has(lower)) return false
    if (GENERIC_ACCOUNT_STOPWORDS.has(lower)) return false
    const tokens = lower.split(/\s+/)
    if (tokens.every((t) => GENERIC_ACCOUNT_STOPWORDS.has(t))) return false
    return true
  }

  // Explicit metadata line in frontmatter or recap (e.g. "Account: Acme" or "Client: BNP Paribas")
  const explicit = md.match(/^(?:account|client|customer|company):\s*([^\r\n]+)$/im)
  if (explicit && isAcceptable(explicit[1])) {
    return { name: cleanScalar(explicit[1]), confidence: 'EXTRACTED' }
  }

  // Title patterns: "Acme - Q3 Renewal", "Sync with Acme Corp", "Acme / Mantu Discovery", "Acme RFP Review"
  const withMatch = title.match(/\b(?:with|for|at|@)\s+([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,2})/)
  if (withMatch && isAcceptable(withMatch[1])) {
    return { name: cleanScalar(withMatch[1]), confidence: 'INFERRED' }
  }

  const sepParts = title
    .split(/(?:\s+[-|:/x×]\s+|\s*[:|/]\s+)/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (sepParts.length >= 2) {
    for (const part of sepParts) {
      if (isAcceptable(part) && /^[A-Z0-9]/.test(part) && part.split(/\s+/).length <= 3) {
        return { name: cleanScalar(part), confidence: 'INFERRED' }
      }
    }
  }

  const cuePrefix = title.match(
    /^([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,2})\s+(?:RFP|RFI|Renewal|Kickoff|Sync|Review|Pilot|POC|Proposal|Onboarding|QBR|Discovery|Demo|Extension|Account|Deal|Contract|Workshop)\b/
  )
  if (cuePrefix && isAcceptable(cuePrefix[1])) {
    return { name: cleanScalar(cuePrefix[1]), confidence: 'INFERRED' }
  }

  return null
}

function dedupeStrings(items: string[], max = 12): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= max) break
  }
  return out
}

export interface DeterministicExtractionOptions {
  ownDomains?: readonly string[]
}

/**
 * Pure, zero-LLM deterministic extractor for a saved Métis meeting markdown document.
 * Produces a schema-valid MeetingExtraction so Mantu Intelligence and the Knowledge Graph
 * populate immediately even when cloud/CLI LLM providers are usage-capped or offline.
 */
export function extractMeetingDeterministically(
  md: string,
  sourceFile: string,
  options: DeterministicExtractionOptions = {}
): MeetingExtraction {
  const fm = readMeetingFields(md)
  const doc = parse(md)
  const body = doc ? doc.body : md
  const recapBody = extractRecapBody(md, fm.type)
  const recap = parseRecapMarkdown(recapBody)
  const transcriptLines = extractTranscriptLines(md)
  const { domains: ownDomains, stems: ownStems } = normalizeOwnDomains(options.ownDomains)

  const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? ''
  const rawTitle = cleanScalar(recap.title24 || fm.title || h1 || humanizeFilename(sourceFile))
  const title24 = rawTitle.slice(0, 80)

  // Collect attendees/emails from frontmatter and body
  const attendeeEntries = extractFrontmatterList(md, ['attendees', 'participants', 'organizer'])
  const externalDomains = new Map<string, number>()
  const peopleMap = new Map<string, { name: string; org: string | null; confidence: 'EXTRACTED' | 'INFERRED' }>()

  const addPerson = (rawName: string, org: string | null, confidence: 'EXTRACTED' | 'INFERRED'): void => {
    if (!isUsablePersonName(rawName)) return
    const name = cleanScalar(rawName)
    const lower = name.toLowerCase()
    // Merge single-word first name into an already-seen full name ("Alice" -> "Alice Martin")
    for (const [k, existing] of peopleMap) {
      if (k === lower) {
        if (!existing.org && org) existing.org = org
        if (confidence === 'EXTRACTED') existing.confidence = 'EXTRACTED'
        return
      }
      const existingFirst = k.split(/\s+/)[0]
      const incomingFirst = lower.split(/\s+/)[0]
      if (k.includes(' ') && !lower.includes(' ') && existingFirst === lower) {
        if (!existing.org && org) existing.org = org
        return
      }
      if (!k.includes(' ') && lower.includes(' ') && incomingFirst === k) {
        peopleMap.delete(k)
        peopleMap.set(lower, { name, org: org ?? existing.org, confidence })
        return
      }
    }
    peopleMap.set(lower, { name, org, confidence })
  }

  for (const entry of attendeeEntries) {
    const angle = entry.match(/^(.+?)\s*<([^>\s]+@[^>\s]+)>$/)
    const emailMatch = angle ? angle[2] : entry.match(/([^\s<>]+@[^\s<>]+)/)?.[1]
    const domain = emailMatch ? emailDomain(emailMatch) : null
    let org: string | null = null
    if (domain && !isOwnOrFreeDomain(domain, ownDomains)) {
      externalDomains.set(domain, (externalDomains.get(domain) ?? 0) + 1)
      org = domainToOrgName(domain) || null
    } else if (domain && ownDomains.has(domain)) {
      org = domainToOrgName(domain) || null
    }
    const candidateName = angle ? angle[1] : emailMatch ? normalizeEmailToName(emailMatch) : entry
    addPerson(candidateName, org, 'EXTRACTED')
  }

  // Scan emails mentioned in header/recap (never invent fake people from random text, just domains)
  for (const m of md.matchAll(/\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g)) {
    const domain = m[1].toLowerCase()
    if (!isOwnOrFreeDomain(domain, ownDomains)) {
      externalDomains.set(domain, (externalDomains.get(domain) ?? 0) + 1)
    }
  }

  // Named speakers from transcript
  for (const line of transcriptLines) {
    addPerson(line.speaker, null, 'EXTRACTED')
  }

  // Action item owners from recap
  for (const item of recap.actionItems) {
    if (item.owner) addPerson(item.owner, null, 'EXTRACTED')
  }

  // Determine external account: external attendee email domain beats title heuristic
  let account: MeetingExtraction['account'] = null
  const topExternalDomain = [...externalDomains.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  const fullContext = [title24, recapBody, transcriptLines.map((l) => l.text).join(' ')].join('\n')
  const sector = inferSector(fullContext)

  if (topExternalDomain) {
    const name = domainToOrgName(topExternalDomain)
    if (name && !ownStems.has(name.toLowerCase())) {
      account = {
        name,
        sector,
        sector_confidence: sector === 'other' ? 'INFERRED' : 'EXTRACTED',
        confidence: 'EXTRACTED'
      }
    }
  }
  if (!account) {
    const fromTitle = inferAccountFromTitleOrText(title24, md, ownStems)
    if (fromTitle) {
      account = {
        name: fromTitle.name,
        sector,
        sector_confidence: 'INFERRED',
        confidence: fromTitle.confidence
      }
    }
  }

  // Attach detected account to external attendees who lacked an org only if no own-domain email applied
  const people = [...peopleMap.values()].map((p) => ({
    name: p.name,
    role: null,
    org: p.org,
    confidence: p.confidence
  }))

  // Topics from recap + tags + summary keywords
  const summarySection = extractSection(recapBody, /^##\s+(?:Summary|Overview|Synth[eè]se)\b[^\r\n]*/im)
  const topics = dedupeStrings([...recap.topics, ...recap.tags], 10)

  // Commitments / Next steps
  const commitments: MeetingExtraction['commitments'] = []
  const seenCommitments = new Set<string>()
  const pushCommitment = (
    text: string,
    by: string,
    dueHint: string,
    quote: string,
    confidence: 'EXTRACTED' | 'INFERRED'
  ) => {
    const clean = text.trim()
    if (!clean || clean.length < 4) return
    const k = clean.toLowerCase()
    if (seenCommitments.has(k)) return
    seenCommitments.add(k)
    commitments.push({
      text: clean.slice(0, 240),
      by: by.trim() || 'you',
      due_hint: dueHint.trim(),
      quote: quote.trim().slice(0, 240),
      confidence
    })
  }

  for (const item of recap.actionItems) {
    pushCommitment(item.text, item.owner || 'you', item.dueDateText || '', item.text, 'EXTRACTED')
  }

  const nextStepsSection = extractSection(recapBody, /^##\s+(?:Next steps|Follow-ups|Action items)\b[^\r\n]*/im)
  for (const bullet of extractBullets(nextStepsSection)) {
    const due = bullet.match(DUE_HINT_RE)?.[0] ?? ''
    pushCommitment(bullet, 'you', due, bullet, 'EXTRACTED')
  }

  if (commitments.length === 0) {
    for (const line of transcriptLines) {
      if (!COMMITMENT_LINE_RE.test(line.text)) continue
      const due = line.text.match(DUE_HINT_RE)?.[0] ?? ''
      const by = isUsablePersonName(line.speaker)
        ? line.speaker
        : line.speaker.toLowerCase() === 'them'
          ? 'them'
          : 'you'
      pushCommitment(line.text, by, due, line.text, 'INFERRED')
      if (commitments.length >= 6) break
    }
  }

  // Signals: decisions, objections/risks, summary highlights, notable quotes
  const signals: MeetingExtraction['signals'] = []
  const seenSignals = new Set<string>()
  const pushSignal = (
    kind: 'positive' | 'objection' | 'neutral',
    statement: string,
    quote: string,
    confidence: 'EXTRACTED' | 'INFERRED'
  ) => {
    const clean = statement.trim()
    if (!clean) return
    const key = clean.toLowerCase()
    if (seenSignals.has(key)) return
    seenSignals.add(key)
    signals.push({ kind, statement: clean.slice(0, 240), quote: quote.trim().slice(0, 240), confidence })
  }

  for (const decision of recap.decisions) {
    pushSignal('positive', `Decision: ${decision}`, decision, 'EXTRACTED')
  }
  const extraDecisions = extractSection(recapBody, /^##\s+(?:Decisions|D[eé]cisions)\b[^\r\n]*/im)
  for (const bullet of extractBullets(extraDecisions)) {
    pushSignal('positive', `Decision: ${bullet}`, bullet, 'EXTRACTED')
  }

  const debriefSection = extractSection(body, /^##\s+Debrief\b[^\r\n]*/im)
  const scanForObjections = [
    ...extractBullets(recapBody),
    ...recap.openQuestions,
    ...debriefSection
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('_') && !l.startsWith('<!--')),
    ...transcriptLines.map((l) => l.text)
  ]
  for (const line of scanForObjections) {
    if (OBJECTION_CUE_RE.test(line)) {
      pushSignal('objection', line, line, 'INFERRED')
      if (signals.filter((s) => s.kind === 'objection').length >= 4) break
    }
  }

  const summaryText = (recap.overview || summarySection).replace(/\s+/g, ' ').trim()
  if (summaryText && signals.length === 0) {
    pushSignal('neutral', summaryText, summaryText, 'EXTRACTED')
  }
  for (const quote of recap.notableQuotes.slice(0, 2)) {
    pushSignal('neutral', quote, quote, 'EXTRACTED')
  }

  // Deal detection when sales cues appear (or commercial mode)
  const mode = (fm.mode ?? '').toLowerCase()
  const hasSalesCue =
    SALES_CUE_RE.test(title24) ||
    SALES_CUE_RE.test(recapBody) ||
    SALES_CUE_RE.test(transcriptLines.map((l) => l.text).join(' ')) ||
    /\b(sales|pre-sales|presales|bid|account|commercial)\b/i.test(mode)

  let deal: MeetingExtraction['deal'] = null
  if (hasSalesCue && (account || title24)) {
    const primaryStageText = [title24, ...recap.decisions].join('\n')
    let stage = ''
    for (const [candidateStage, re] of STAGE_RULES) {
      if (re.test(primaryStageText)) {
        stage = candidateStage
        break
      }
    }
    if (!stage) {
      stage = 'discovery'
      for (const [candidateStage, re] of STAGE_RULES) {
        if (re.test(fullContext)) {
          stage = candidateStage
          break
        }
      }
    }
    const datedCommitment = commitments.find((c) => c.due_hint)
    const velocity = datedCommitment
      ? { signal: 'hard-calendar-gate' as const, evidence: datedCommitment.due_hint }
      : commitments.length > 0
        ? { signal: 'soft-organizational-gate' as const, evidence: commitments[0].text.slice(0, 120) }
        : { signal: 'no-hard-date-found' as const, evidence: '' }
    const dealName =
      account && !title24.toLowerCase().includes(account.name.toLowerCase())
        ? `${account.name} ${title24}`.slice(0, 80)
        : title24 || `${account?.name ?? 'Commercial'} Opportunity`
    deal = {
      name: dealName,
      stage,
      win_likelihood_band: null,
      band_evidence: '',
      velocity,
      amount: null,
      close_date: null
    }
  }

  const sentiment: MeetingExtraction['sentiment'] =
    signals.some((s) => s.kind === 'objection') && !signals.some((s) => s.kind === 'positive')
      ? 'concerning'
      : signals.some((s) => s.kind === 'positive') && !signals.some((s) => s.kind === 'objection')
        ? 'good'
        : 'mixed'

  const hasExternalCustomer = Boolean(
    deal ||
      account ||
      externalDomains.size > 0 ||
      people.some((p) => Boolean(p.org) && !ownStems.has(p.org!.toLowerCase()))
  )

  return MeetingExtractionSchema.parse({
    title24,
    topics,
    sentiment,
    account,
    people,
    deal,
    signals,
    missed_signals: [],
    commitments,
    numeric_facts: [],
    feedback: [],
    call_type: { category: hasExternalCustomer ? 'sales' : 'internal', confidence: 0.7 }
  })
}

export interface EnsureDeterministicOptions {
  force?: boolean
  ownDomains?: readonly string[]
}

/**
 * Materialize deterministic on-device intelligence (entities + .brain/graph.json + wiki/) for one
 * saved meeting when no uncapped LLM provider is available or LLM extraction failed.
 * Safe and idempotent: never overwrites an up-to-date ok record unless `force` is set, respects
 * confidentiality/retention gates, and never runs on unreadable/corrupt/demo-tagged files.
 */
export async function ensureDeterministicMeetingGraph(
  s: Settings,
  file: string,
  options: EnsureDeterministicOptions = {}
): Promise<{ ok: boolean; applied: boolean; reason?: string }> {
  const key = basename(file)
  refuseIfDemoTagged('ensureDeterministicMeetingGraph', key)
  if (indexUnavailable(s)) return { ok: false, applied: false, reason: 'index-unavailable' }

  const source = await readSourceText(file)
  if (source.status !== 'ok') {
    return { ok: false, applied: false, reason: source.status }
  }
  const sourceVersion = source.observation.version
  const sourceDigest = source.observation.sourceDigest
  const sourceRootId = source.observation.sourceRootId
  if (!sourceDigest || !sourceRootId) {
    return { ok: false, applied: false, reason: 'missing-receipt' }
  }

  const existing = readIndex(s).ingested[key]
  if (!options.force && existing?.ok && (!sourceVersion || existing.sourceVersion === sourceVersion)) {
    return { ok: true, applied: false, reason: 'already-indexed' }
  }

  const skip = retentionGate(s, source.text)
  if (skip) {
    return { ok: false, applied: false, reason: 'retention-skipped' }
  }

  const extraction = extractMeetingDeterministically(source.text, file, { ownDomains: options.ownDomains })

  if (options.force && existing) {
    await retractMeeting(s, key, { reason: 'reclassify' }).catch((err) => {
      mainLog.warn('[brain] deterministic reingest retract failed:', err instanceof Error ? err.message : err)
    })
  }

  await withEntityLock(async () => {
    await ingestExtraction(
      s,
      extraction,
      source.text,
      file,
      source.text,
      sourceVersion,
      undefined,
      undefined,
      sourceDigest,
      sourceRootId
    )
    await publishIndexes(s).catch((err) => {
      mainLog.warn('[brain] deterministic publishIndexes failed:', err instanceof Error ? err.message : err)
    })
  })
  const afterRec = readIndex(s).ingested[key]
  if (afterRec && !afterRec.ok) return { ok: false, applied: false, reason: 'retention-skipped' }
  return { ok: true, applied: true }
}

/**
 * Scan saved local meetings and deterministically index any unextracted ones when no uncapped
 * LLM provider is currently available. Keeps Mantu Intelligence and the graph populated on boot
 * or after batch imports even while CLI subscriptions are capped.
 */
export async function syncDeterministicMeetingsIfNoProvider(
  s: Settings,
  options: { ownDomains?: readonly string[] } = {}
): Promise<{ indexed: number }> {
  if (hasUsableProvider(s) || indexUnavailable(s)) return { indexed: 0 }
  let indexed = 0
  try {
    const scan = await scanMeetingSources(s)
    const idx = readIndex(s)
    for (const folder of scan) {
      if (folder.status !== 'ok' || folder.source !== 'meetings') continue
      for (const item of folder.sources) {
        if (!item.local) continue
        const rec = idx.ingested[item.key]
        if (rec?.ok && (!item.version || rec.sourceVersion === item.version)) continue
        const res = await ensureDeterministicMeetingGraph(s, item.file, { ownDomains: options.ownDomains })
        if (res.applied) indexed += 1
      }
    }
  } catch (err) {
    mainLog.warn('[brain] deterministic boot sync failed:', err instanceof Error ? err.message : err)
  }
  return { indexed }
}
