import {
  renderNonNumeric,
  renderNumeric,
  factRow,
  plainFactRow,
  changelogEntries,
  formatNumber,
  type ChangeRow
} from './publish-provenance'
import { yamlSafeTitle } from '../features/meetings/transcript-document-format'
import { getMeetingSpeechReadLimitBytes, publicMeetingTextAsync } from '../features/meetings/meeting-speech'
import { app } from 'electron'
import { isSalesReadable } from '@shared/call-type-visibility'
import { existsSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import type { Settings } from '@shared/ipc'
import {
  type PersonEntity,
  type AccountEntity,
  type DealEntity,
  type MeetingExtraction,
  type MeetingRef,
  type EntityKind,
  type LedgerCommitment
} from '@shared/brain'
import { hasMeetingFlag, readMeetingFields } from '../features/meetings/meeting-document'
import { resolveMeetingsFolder, decodeSavedMeetingAsync, writeSaved, parseRecapMarkdown } from '../transcripts'
import { listEntities, readAccount, readDeal, readMeetingExtraction, listMeetingExtractions, slugify } from './store'
import { AliasMapUnavailableError, loadAliasMap } from './alias-map-load'
import { resolveEntitySlug, type AliasMap } from './corrections'
import { isUser, readContact } from './who-said'
import { scrubEntity, type AnyEntity, type Matcher } from './forget-scrub'
import { isSuppressed, unfinishedErasures } from './forget-suppress'
import { inSteps, type Steps } from './in-steps'
import {
  AGENTS_MD,
  AI_NOTICE,
  CLAUDE_MD,
  KIND_DIR,
  listPages,
  pageKind,
  publishingRevoked,
  README_MD,
  removeGeneratedPage,
  WIKI_DIRS,
  WIKI_ROOT_DOCS,
  wikiDir
} from './wiki-files'

export { removeWiki, wikiDir } from './wiki-files'
import { storageAt } from '../infra/storage/meetings-storage'
import { readFlaggedFiles, type FileFlags } from './confidential-flags'
import { addConfidentialTeamMeetings, listSavedMeetingFiles, TEAM_KEY_PREFIX } from './confidential-sources'

/**
 * Task MI-5 — the Dust-readable markdown mirror. Renders the CRM-corrected brain (entities +
 * per-meeting note cards + an llms.txt-shaped index) as plain markdown under
 * `<resolveMeetingsFolder()>/wiki/`, gated entirely by `settings.publishBrainPages`.
 *
 * LOAD-BEARING invariant, reused verbatim from MI-4 (src/shared/brain.ts's RENDERABLE_PROVENANCE_STATES,
 * src/main/brain/context.ts's formatDeal): a field renders its value only when a human has verified it
 * (state ∈ {verified, pinned, edited}) or — for the softer, non-numeric fields only — the model's own
 * extraction was tagged EXTRACTED. amount/close_date NEVER render outside the strict verified/pinned/
 * edited set, matching the money-card gate. See fieldRenderInfo/numericRenderInfo below.
 *
 * Determinism: every render path here reads already-sorted store accessors (listEntities is alphabetical),
 * sorts everything else itself, and never touches the wall clock — `updated:`/`date:` frontmatter always
 * comes from meeting dates already stamped in the brain, never `Date.now()`. Writes go through the same
 * atomic tmp+rename `writeSaved` helper transcripts.ts/store.ts use, always with `encrypt: false` — the
 * wiki mirror's whole purpose is plaintext readability, so it is never written through the ATKENC envelope
 * regardless of `encryptTranscripts`.
 */

function entityPagePath(s: Settings, kind: EntityKind, id: string): string {
  return join(wikiDir(s), KIND_DIR[kind], `${id}.md`)
}

/** The stable identity key a meeting note card is filed under — the SAME slug ingestExtraction already
 *  uses for `.brain/meetings/<slug>.json` (slugify(basename(file))), so a card and its extraction always
 *  agree on where to look for each other without a second lookup table. */
function meetingSlug(file: string): string {
  return slugify(basename(file))
}

function meetingCardPath(s: Settings, file: string): string {
  return join(wikiDir(s), 'meetings', `${meetingSlug(file)}.md`)
}

function ensureWikiDirs(s: Settings): void {
  if (publishingRevoked()) return
  const root = wikiDir(s)
  for (const d of [root, ...WIKI_DIRS.map((name) => join(root, name))]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
}

/** Every wiki file is plaintext, always — regardless of `encryptTranscripts` — via the same atomic
 *  tmp+rename path writeSaved uses for every other saved artifact (full-file regeneration, never a
 *  read-modify-write). The caller's settings may predate a model call, so publishing is asked again here,
 *  and again after the write, which a removal can overtake. A page a person wrote is never replaced. */
async function writeWikiFile(path: string, content: string): Promise<boolean> {
  if (publishingRevoked()) return true
  const kind = await pageKind(path)
  // Not written: a person's file stays theirs, and one that cannot be read is reported so it is tried again.
  if (kind === 'theirs' || kind === 'unreadable') return kind === 'theirs'
  await writeSaved(path, content, false)
  if (publishingRevoked()) await removeGeneratedPage(path)
  return true
}

function appVersion(): string {
  try {
    return app.getVersion() || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

// ── YAML-safe scalars (mirrors transcripts.ts's yamlSafeTitle convention) ────────────────────────────

const yamlStr = (s: string): string => `"${yamlSafeTitle(s)}"`
function yamlList(items: string[]): string {
  return `[${items.map(yamlStr).join(', ')}]`
}

function buildFrontmatter(fields: Array<[string, string]>): string {
  return ['---', ...fields.map(([k, v]) => `${k}: ${v}`), '---', ''].join('\n')
}

// ── Confidential meetings ─────────────────────────────────────────────────────────────────────────────

/** The ingest keys of every meeting that must be kept OUT of the published wiki — a basename for the
 *  user's own meetings, `team/<owner>/<file>` for a shared-folder one (see addConfidentialTeamMeetings):
 *  those flagged `confidential: true` in their frontmatter, PLUS every meeting this device cannot read
 *  and every team meeting it cannot positively clear. Read fresh on every publish call (no cache) —
 *  this runs once per publish/index-regen, not per keystroke, and
 *  correctness (a just-flagged meeting disappearing from the very next publish) matters far more than the
 *  cost of a handful of extra file reads at this app's single-exec scale.
 *
 *  QA MQA-074/MQA-077: unreadable means UNKNOWN, and unknown must fail CLOSED. Every consumer below reads
 *  absence from this set as "safe to publish" (NOT_CONFIDENTIAL, timelineRows, openCommitmentRows,
 *  confidentialOnly, topByActivity), so skipping a file whose read throws — a cloud-only OneDrive
 *  Files-On-Demand placeholder while offline, an AV/sync lock on the very file setMeetingConfidential just
 *  renamed — or whose envelope cannot be unwrapped here (readSavedFile yields '' for that, see decodeSaved)
 *  would publish in plaintext exactly the meeting the flag exists to suppress, and would leave a stale note
 *  card in place. graphify.ts's own confidentiality gate is already fail-closed for the same reason. The
 *  cost of the conservative direction is only a temporarily unpublished meeting, which the next successful
 *  publish restores.
 *
 *  QA MQA-031: "once per publish" is what the batch entry points below MUST enforce — each call here is a
 *  full readdir + synchronous read+decrypt of EVERY saved meeting, so letting publishAll/publishForExtraction
 *  re-scan per page turns one toggle into O(pages × meetings) blocking main-process reads. They read it once
 *  and thread the result through `knownConfidential`. */
/** `known` is the ask path's per-file memo (confidential-memo.ts). Publish paths pass none and read every file. */
export async function readConfidentialMeetings(s: Settings, known?: FileFlags): Promise<Set<string>> {
  const folder = resolveMeetingsFolder(s)
  const out = new Set(await readFlaggedFiles(folder, await listSavedMeetingFiles(folder), known))
  await addConfidentialTeamMeetings(s, out)
  return out
}

// ── Render gate ────────────────────────────────────────────────────────────────────────────────────────

// ── Timeline / commitments (confidential meetings excluded) ────────────────────────────────────────────

function timelineRows(meetings: MeetingRef[], confidential: Set<string>): MeetingRef[] {
  return [...meetings]
    .filter((m) => !confidential.has(m.file))
    .sort((a, b) => (a.date === b.date ? a.file.localeCompare(b.file) : a.date > b.date ? -1 : 1))
}

function openCommitmentRows(commitments: LedgerCommitment[], confidential: Set<string>): LedgerCommitment[] {
  return commitments
    .filter((c) => c.status === 'open' && !confidential.has(c.meeting))
    .sort((a, b) => (a.date === b.date ? a.meeting.localeCompare(b.meeting) : a.date > b.date ? -1 : 1))
}

function newestDate(meetings: MeetingRef[], confidential: Set<string>): string {
  const dates = meetings
    .filter((m) => !confidential.has(m.file))
    .map((m) => m.date)
    .filter(Boolean)
    .sort()
  return dates[dates.length - 1] ?? ''
}

// ── Shared page assembly ───────────────────────────────────────────────────────────────────────────────

function pageHeader(
  kind: EntityKind,
  id: string,
  title: string,
  aliases: string[],
  tags: string[],
  updated: string
): string {
  const fm = buildFrontmatter([
    ['type', yamlStr(`brain-${kind}`)],
    ['title', yamlStr(title)],
    ['aliases', yamlList(aliases)],
    ['tags', yamlList(tags)],
    ['updated', yamlStr(updated)],
    ['ai_generated', 'true'],
    ['generated_by', yamlStr(`asktoto/${appVersion()}`)],
    ['resource', yamlStr(`../../.brain/entities/${kind}/${id}.json`)]
  ])
  return `${fm}\n# ${title}\n\n${AI_NOTICE}\n`
}

function timelineSection(rows: MeetingRef[]): string {
  if (rows.length === 0) return '## Timeline\n\nNo meetings on record.\n'
  const lines = rows.map(
    (m) => `- [${m.title || m.file}](../meetings/${meetingSlug(m.file)}.md)${m.date ? ` — ${m.date}` : ''}`
  )
  return `## Timeline\n\n${lines.join('\n')}\n`
}

/** The current name of the record a said name leads to. The said one stands where an erasure touches it. */
function currentName(s: Settings, kind: EntityKind, id: string, said: string): string {
  const read = kind === 'person' ? readContact : kind === 'account' ? readAccount : readDeal
  const name = read(s, id)?.name
  if (!name) return said
  const erasures = unfinishedErasures(s)
  const touched = erasures?.mentions(name) || (kind === 'person' && (erasures?.isErased(id) || isSuppressed(s, name)))
  return touched ? said : name
}

function commitmentsSection(rows: LedgerCommitment[], owner: (said: string) => string): string {
  if (rows.length === 0) return '## Open commitments\n\nNone open.\n'
  const lines = rows.map((c) => {
    const due = c.due_hint ? ` (${c.due_hint})` : ''
    return `- ${owner(c.by)} owes: ${c.text}${due} — [${c.meeting}](../meetings/${meetingSlug(c.meeting)}.md)`
  })
  return `## Open commitments\n\n${lines.join('\n')}\n`
}

function changelogSection(rows: ChangeRow[]): string {
  if (rows.length === 0) return '## Changelog\n\nNo prior values on record.\n'
  return `## Changelog\n\n${rows.map((r) => `- ${r.date}: ${r.text}`).join('\n')}\n`
}

// ── Person page ────────────────────────────────────────────────────────────────────────────────────────

function renderPersonPage(p: PersonEntity, confidential: Set<string>, owner: (said: string) => string): string {
  const id = p.id || slugify(p.name)
  const role = renderNonNumeric(p.role_provenance, confidential)
  const org = renderNonNumeric(p.org_provenance, confidential)
  const rows = timelineRows(p.meetings, confidential)
  const header = pageHeader('person', id, p.name, p.aliases, ['person'], newestDate(p.meetings, confidential))
  const facts = [
    '## Current facts',
    '',
    '| Field | Value | Source |',
    '|---|---|---|',
    factRow('Role', role, (v) => v as string),
    factRow('Organization', org, (v) => v as string)
  ].join('\n')
  const changelog = changelogSection(
    changelogEntries(
      [
        { label: 'Role', field: p.role_provenance, format: (v) => String(v) },
        { label: 'Organization', field: p.org_provenance, format: (v) => String(v) }
      ],
      confidential
    )
  )
  return [
    header,
    facts,
    '',
    timelineSection(rows),
    '',
    commitmentsSection(openCommitmentRows(p.commitments ?? [], confidential), owner),
    '',
    changelog
  ].join('\n')
}

// ── Account page ───────────────────────────────────────────────────────────────────────────────────────

function renderAccountPage(a: AccountEntity, confidential: Set<string>): string {
  const id = a.id || slugify(a.name)
  const sector = renderNonNumeric(a.sector_provenance, confidential)
  const rows = timelineRows(a.meetings, confidential)
  const header = pageHeader('account', id, a.name, a.aliases, ['account'], newestDate(a.meetings, confidential))
  const facts = [
    '## Current facts',
    '',
    '| Field | Value | Source |',
    '|---|---|---|',
    factRow('Sector', sector, (v) => v as string),
    plainFactRow('Strategic', a.strategic ? 'Yes' : 'No')
  ].join('\n')
  const changelog = changelogSection(
    changelogEntries([{ label: 'Sector', field: a.sector_provenance, format: (v) => String(v) }], confidential)
  )
  return [header, facts, '', timelineSection(rows), '', changelog].join('\n')
}

// ── Deal page ──────────────────────────────────────────────────────────────────────────────────────────

function formatBand(v: unknown): string {
  return v ? String(v) : 'unrated'
}
function formatVelocity(v: unknown): string {
  const vv = v as { signal: string; evidence: string }
  return vv.evidence ? `${vv.signal} — ${vv.evidence}` : vv.signal
}
function formatAmount(v: unknown): string {
  const vv = v as { value: number; currency: string }
  return `${formatNumber(vv.value)} ${vv.currency}`
}

function renderDealPage(d: DealEntity, confidential: Set<string>, owner: (said: string) => string): string {
  const id = d.id || slugify(d.name)
  const stage = renderNonNumeric(d.stage_provenance, confidential)
  const band = renderNonNumeric(d.win_likelihood_band_provenance, confidential)
  const velocity = renderNonNumeric(d.velocity_provenance, confidential)
  const amount = renderNumeric(d.amount, confidential)
  const closeDate = renderNumeric(d.close_date, confidential)
  const rows = timelineRows(d.meetings, confidential)
  const header = pageHeader('deal', id, d.name, d.aliases, ['deal'], newestDate(d.meetings, confidential))
  const facts = [
    '## Current facts',
    '',
    '| Field | Value | Source |',
    '|---|---|---|',
    plainFactRow('Outcome', d.outcome),
    factRow('Stage', stage, (v) => v as string),
    factRow('Win likelihood', band, formatBand),
    factRow('Velocity', velocity, formatVelocity),
    factRow('Amount', amount, formatAmount),
    factRow('Close date', closeDate, (v) => v as string)
  ].join('\n')
  const changelog = changelogSection(
    changelogEntries(
      [
        { label: 'Stage', field: d.stage_provenance, format: (v) => String(v) },
        { label: 'Win likelihood', field: d.win_likelihood_band_provenance, format: formatBand },
        { label: 'Velocity', field: d.velocity_provenance, format: formatVelocity },
        { label: 'Amount', field: d.amount, format: formatAmount },
        { label: 'Close date', field: d.close_date, format: (v) => String(v) }
      ],
      confidential
    )
  )
  return [
    header,
    facts,
    '',
    timelineSection(rows),
    '',
    commitmentsSection(openCommitmentRows(d.commitments, confidential), owner),
    '',
    changelog
  ].join('\n')
}

// ── Public entity publish/remove ──────────────────────────────────────────────────────────────────────

function* lookThrough(value: unknown, mentions: Matcher): Steps<void> {
  if (typeof value === 'string') {
    mentions(value)
    yield
  } else if (value && typeof value === 'object')
    for (const part of Object.values(value)) yield* lookThrough(part, mentions)
}

/** A record for its page. Until an erasure has come to its end its person is not there, though their record is, and no
 *  other record says anything of them. */
async function forPage<E extends AnyEntity>(
  s: Settings,
  kind: EntityKind,
  id: string,
  read: (s: Settings, id: string) => E | null
): Promise<E | null> {
  const seen = unfinishedErasures(s)
  if (!seen) return read(s, id)
  await inSteps(lookThrough(read(s, id), seen.mentions)) // a long record takes long, and the app goes on meanwhile
  const erasures = unfinishedErasures(s, seen) ?? seen // by then another may have begun, or the list be silent
  const record = read(s, id)
  if (!record) return null
  if (kind === 'person' && erasures.isErased(id)) return null
  const { e, kept } = scrubEntity(kind, record, erasures.mentions)
  return kept ? null : (e as E)
}

/** Regenerate one entity's wiki page (full-file, idempotent). No-ops when publishing is off, or when the
 *  entity no longer exists (tombstoned/merged away) — in the latter case any stale page is removed.
 *  `knownConfidential` is the batch callers' already-read set (see readConfidentialMeetings); a lone
 *  single-entity caller (a rename/merge/correction) omits it and gets the fresh read as before. The person's change
 *  is saved by then: when that read fails, the page stays as it is and the change still counts. */
export async function publishEntity(
  s: Settings,
  kind: EntityKind,
  id: string,
  knownConfidential?: Set<string>,
  knownAliases?: AliasMap | null
): Promise<boolean> {
  if (!s.publishBrainPages || !id) return true
  ensureWikiDirs(s)
  const confidential = knownConfidential ?? (await readConfidentialMeetings(s).catch(() => null))
  if (!confidential) return false
  // Person and deal pages name promise owners. With no answer they keep the said names.
  const aliases =
    kind === 'account' ? null : knownAliases === undefined ? await loadAliasMap(s).catch(() => null) : knownAliases
  const owner = (said: string): string =>
    aliases ? currentName(s, 'person', resolveEntitySlug(aliases, 'person', said), said) : said
  let md: string | null = null
  let meetings: MeetingRef[] = []
  if (kind === 'person') {
    const p = await forPage(s, kind, id, readContact)
    if (p) {
      meetings = p.meetings
      md = renderPersonPage(p, confidential, owner)
    }
  } else if (kind === 'account') {
    const a = await forPage(s, kind, id, readAccount)
    if (a) {
      meetings = a.meetings
      md = renderAccountPage(a, confidential)
    }
  } else {
    const d = await forPage(s, kind, id, readDeal)
    if (d) {
      meetings = d.meetings
      md = renderDealPage(d, confidential, owner)
    }
  }
  // QA #11: an entity whose EVERY meeting is confidential must get NO page. The rendered body is already
  // fully redacted (timeline/fact/changelog rows all gate on `confidential`), but the page HEADER still
  // prints the entity's real name + aliases, and the index would list it — leaking the identity of an
  // entity that appears only in confidential meetings. Skip ONLY that case: a zero-meeting entity carries
  // no confidential provenance to leak and publishes as before.
  const confidentialOnly = meetings.length > 0 && !meetings.some((m) => !confidential.has(m.file))
  if (md === null || confidentialOnly) return removeFromWiki(s, kind, id)
  return writeWikiFile(entityPagePath(s, kind, id), md)
}

/** Removes a vanished entity's page, only if Métis generated it (wiki-files.ts). False: still there, try again. */
export async function removeFromWiki(s: Settings, kind: EntityKind, id: string, onlyEntity?: string): Promise<boolean> {
  return removeGeneratedPage(entityPagePath(s, kind, id), onlyEntity)
}

export async function removeMeetingCard(s: Settings, file: string): Promise<boolean> {
  if (file.startsWith(TEAM_KEY_PREFIX)) return true // it has no card; its file name can be one of the owner's own
  return removeGeneratedPage(meetingCardPath(s, file))
}

// ── Meeting note card ──────────────────────────────────────────────────────────────────────────────────

/** Extracts the "## Notes & follow-ups" … "## Full transcript" span — the exact recap section
 *  recall.ts's recallRead parses, duplicated here rather than imported. NEVER
 *  reads past "## Full transcript": the note card is recap-derived only, transcript lines must never
 *  reach it. */
function extractRecapSection(text: string): string {
  const startMatch = text.match(/^## Notes & follow-ups[\r\n]+/m)
  if (!startMatch) return ''
  const afterStart = text.slice(startMatch.index! + startMatch[0].length)
  const endIdx = afterStart.search(/^## Full transcript/m)
  return (endIdx === -1 ? afterStart : afterStart.slice(0, endIdx)).trim()
}

/** A quote-shaped fragment longer than 15 words is trimmed to the first 15 (+ ellipsis) — the note
 *  card's own hard cap, independent of whatever length limit (if any) the source recap section used. */
function capQuote(s: string): string {
  const words = s.trim().split(/\s+/)
  return words.length <= 15 ? s.trim() : words.slice(0, 15).join(' ') + '…'
}

function mdLink(label: string, relPath: string): string {
  return `[${label}](${relPath})`
}

/** Regenerate one meeting's note card (full-file, idempotent). No-ops when publishing is off. A
 *  confidential-flagged meeting gets NO card — any stale one from before the flag was set is removed.
 *  `knownConfidential`/`knownAliases` carry the batch callers' already-built set and alias map, exactly
 *  as in publishEntity. */
export async function publishMeetingCard(
  s: Settings,
  meetingFile: string,
  knownConfidential?: Set<string>,
  knownAliases?: AliasMap | null
): Promise<boolean> {
  if (!s.publishBrainPages) return true
  // A shared-folder transcript lives in the teammate's folder, not this device's meetings folder, so it
  // has no note card here. Reducing its namespaced key to a basename would resolve to the user's OWN
  // same-named meeting and publish (or delete) that meeting's card under the shared slug.
  if (meetingFile.startsWith(TEAM_KEY_PREFIX)) return true
  const base = basename(meetingFile)
  if (!base.endsWith('.md')) return true
  const folder = resolveMeetingsFolder(s)
  const path = join(folder, base)
  // Gone or known to be confidential: nothing else may fail or delay this.
  if (!existsSync(path) || knownConfidential?.has(base)) return removeMeetingCard(s, base)
  ensureWikiDirs(s)
  // QA MQA-152: the alias map reads every entity file, so a batch caller hands its own down. Awaited before the
  // meeting is looked at: one deleted or flagged during this wait gets no card. Null: the disk gave no answer.
  const aliases = knownAliases === undefined ? await loadAliasMap(s).catch(() => null) : knownAliases
  // Only this file decides about its card, so a lone call asks for no other.
  if (!knownConfidential && (await readFlaggedFiles(folder, [base])).length > 0) return removeMeetingCard(s, base)
  let raw: string
  try {
    const maxBytes = getMeetingSpeechReadLimitBytes()
    const read = await storageAt(folder).read(base, { ...(maxBytes ? { maxBytes } : {}) })
    if (read.status === 'missing') return removeMeetingCard(s, base)
    if (read.status !== 'ok') return false
    const decoded = await decodeSavedMeetingAsync(read.bytes, false, path)
    if (!decoded.ok) return false
    // The set handed down can be older than the flag.
    if (hasMeetingFlag(decoded.text, 'confidential')) return removeMeetingCard(s, base)
    raw = await publicMeetingTextAsync(decoded.text)
  } catch {
    return false
  }
  if (!raw) return false // undecryptable on this device: leave any existing card alone rather than guess

  const fm = readMeetingFields(raw)
  if (fm.type && fm.type !== 'meeting-transcript') return true

  const recapMd = extractRecapSection(raw)
  const parsed = parseRecapMarkdown(recapMd)
  const title = fm.title || parsed.title24 || base.replace(/\.md$/, '')
  const date = fm.date || ''

  const extraction = readMeetingExtraction(s, meetingSlug(base))
  if (!isSalesReadable(extraction)) return removeMeetingCard(s, base) // recruiting calls never reach the wiki (D4)
  if (extraction && !aliases) return false // leave the card as it is rather than link to a wrong record
  const aliasMap: AliasMap = aliases ?? new Map()

  const link = (kind: EntityKind, said: string): string => {
    const id = resolveEntitySlug(aliasMap, kind, said)
    return mdLink(currentName(s, kind, id, said), `../${KIND_DIR[kind]}/${id}.md`)
  }
  const people = new Set<string>() // two said names can lead to one record, which is listed once
  for (const p of extraction?.people ?? []) {
    if (!p.name.trim() || isUser(p.name, s.profile?.name ?? '') || isSuppressed(s, p.name)) continue
    people.add(link('person', p.name))
  }
  const attendeeLinks = [...people]
  const accountLink = extraction?.account?.name.trim() ? link('account', extraction.account.name) : ''
  let dealLink = ''
  if (extraction?.deal && (extraction.deal.name || accountLink)) {
    dealLink = link('deal', extraction.deal.name || `${extraction.account?.name ?? 'Unknown'} deal`)
  }

  const fmFields: Array<[string, string]> = [
    ['type', yamlStr('brain-meeting')],
    ['title', yamlStr(title)],
    ['aliases', yamlList([])],
    ['tags', yamlList(parsed.tags)],
    ['date', yamlStr(date)],
    ['attendees', yamlList(attendeeLinks)],
    ['account', yamlStr(accountLink)],
    ['deal', yamlStr(dealLink)],
    ['ai_generated', 'true'],
    ['generated_by', yamlStr(`asktoto/${appVersion()}`)]
  ]

  const decisions = parsed.decisions.length
    ? parsed.decisions.map((d) => `- ${capQuote(d)}`).join('\n')
    : 'None recorded.'
  const actionItems = parsed.actionItems.length
    ? parsed.actionItems.map((a) => `- ${capQuote(a.text)}${a.owner ? ` (${a.owner})` : ''}`).join('\n')
    : 'None recorded.'
  const entityLines = [
    ...attendeeLinks.map((l) => `- ${l}`),
    ...(accountLink ? [`- ${accountLink}`] : []),
    ...(dealLink ? [`- ${dealLink}`] : [])
  ]

  const body = [
    buildFrontmatter(fmFields),
    `# ${title}`,
    '',
    AI_NOTICE,
    '## TL;DR',
    '',
    parsed.overview ? capQuote(parsed.overview) : 'No summary recorded.',
    '',
    '## Decisions',
    '',
    decisions,
    '',
    '## Action items',
    '',
    actionItems,
    '',
    '## Entities',
    '',
    entityLines.length ? entityLines.join('\n') : 'None recognized.',
    '',
    `Original meeting: [${base}](../../${base})`,
    ''
  ].join('\n')

  return writeWikiFile(meetingCardPath(s, base), body)
}

// ── Indexes: index.md / AGENTS.md / README.md ────────────────────────────────────────────────────────

function topByActivity<T extends { id?: string; name: string; meetings: MeetingRef[] }>(
  entities: T[],
  confidential: Set<string>,
  limit: number
): T[] {
  return (
    [...entities]
      // QA #11: never list an entity whose every meeting is confidential — it has no page (see
      // publishEntity) and listing it here would leak its name/identity through the index. (A zero-meeting
      // entity carries no confidential provenance, so it is still listed, matching publishEntity.)
      .filter((e) => e.meetings.length === 0 || e.meetings.some((m) => !confidential.has(m.file)))
      .map((e) => ({ e, date: newestDate(e.meetings, confidential) }))
      .sort((a, b) => (a.date === b.date ? a.e.name.localeCompare(b.e.name) : a.date > b.date ? -1 : 1))
      .slice(0, limit)
      .map((x) => x.e)
  )
}

function meetingRefsOf(entities: readonly AnyEntity[]): MeetingRef[] {
  const seen = new Map<string, MeetingRef>()
  for (const e of entities) for (const m of e.meetings) if (!seen.has(m.file)) seen.set(m.file, m)
  return [...seen.values()]
}

/** Regenerate index.md + AGENTS.md + README.md (full-file, idempotent). No-op when publishing is off.
 *  `knownConfidential` carries the batch callers' already-read set, exactly as in publishEntity. */
export async function publishIndexes(s: Settings, knownConfidential?: Set<string>): Promise<void> {
  if (!s.publishBrainPages) return
  ensureWikiDirs(s)
  const confidential = knownConfidential ?? (await readConfidentialMeetings(s))

  const erasures = unfinishedErasures(s)
  const accounts = listEntities(s, 'account')
    .map((id) => readAccount(s, id))
    .filter((a): a is AccountEntity => !!a)
  const people = listEntities(s, 'person')
    .filter((id) => !erasures?.isErased(id))
    .map((id) => readContact(s, id))
    .filter((p): p is PersonEntity => !!p)
  const deals = listEntities(s, 'deal')
    .map((id) => readDeal(s, id))
    .filter((d): d is DealEntity => !!d)

  const recentMeetings = timelineRows(meetingRefsOf([...people, ...accounts, ...deals]), confidential).slice(0, 20)
  const topAccounts = topByActivity(accounts, confidential, 10)
  const topPeople = topByActivity(people, confidential, 10)
  const topDeals = topByActivity(deals, confidential, 10)

  const titleOf = ({ title, file }: MeetingRef): string => (title && !erasures?.mentions(title) ? title : file)

  const updated = recentMeetings[0]?.date ?? ''
  const fm = buildFrontmatter([
    ['type', yamlStr('brain-index')],
    ['title', yamlStr('Meeting Intelligence — Métis')],
    ['aliases', yamlList([])],
    ['tags', yamlList(['index'])],
    ['updated', yamlStr(updated)],
    ['ai_generated', 'true'],
    ['generated_by', yamlStr(`asktoto/${appVersion()}`)]
  ])

  const section = (title: string, lines: string[]): string =>
    `## ${title}\n\n${lines.length ? lines.join('\n') : '_None yet._'}\n`

  const body = [
    fm,
    '# Meeting Intelligence — Métis',
    '',
    AI_NOTICE,
    '> This is the CRM-corrected knowledge built from every meeting Métis has captured — plain markdown,',
    '> Dust- and agent-readable, with every fact traceable to a meeting or a human edit.',
    '',
    section(
      'Recent meetings',
      recentMeetings.map((m) => `- [${titleOf(m)}](meetings/${meetingSlug(m.file)}.md)${m.date ? ` — ${m.date}` : ''}`)
    ),
    section(
      'Accounts',
      topAccounts.map((a) => `- [${a.name}](accounts/${a.id || slugify(a.name)}.md)`)
    ),
    section(
      'People',
      topPeople.map((p) => `- [${p.name}](people/${p.id || slugify(p.name)}.md)`)
    ),
    section(
      'Deals',
      topDeals.map((d) => `- [${d.name}](deals/${d.id || slugify(d.name)}.md)`)
    ),
    '## How to query',
    '',
    'Ask about an account, person, or deal by name — its page lists current facts (each sourced or marked',
    '"not established"), a meeting timeline, open commitments, and a changelog. See AGENTS.md for the full contract.'
  ].join('\n')

  // Keyed by WIKI_ROOT_DOCS so the set removeWiki erases can never drift from the set published here:
  // a fifth root doc added to the array without a body is a type error, not a file that survives erasure.
  const docs: Record<(typeof WIKI_ROOT_DOCS)[number], string> = {
    'index.md': body,
    'AGENTS.md': AGENTS_MD,
    'README.md': README_MD,
    'CLAUDE.md': CLAUDE_MD
  }
  for (const name of WIKI_ROOT_DOCS) await writeWikiFile(join(wikiDir(s), name), docs[name])
}

// ── Hooks: per-merge entity+card publish, full rebuild ───────────────────────────────────────────────

/** Resolves the entities touched by one meeting's merge (mirrors mergeExtraction's own slug resolution
 *  in ingest.ts) and republishes their pages plus that meeting's note card. Called from
 *  ingestExtraction after every merge (live AND backfill) — index regeneration is deliberately NOT done
 *  here; it is throttled separately (see ingest.ts's finishJob/maybeFinishDrain), matching how lintBrain
 *  batches. No-ops when publishing is off. */
export async function publishForExtraction(
  s: Settings,
  x: MeetingExtraction,
  ref: MeetingRef,
  aliasMap?: AliasMap
): Promise<void> {
  if (!s.publishBrainPages || x.call_type?.category === 'recruiting') return // recruiting never reaches the wiki
  // One scan for the whole merge: this runs on EVERY ingested meeting (live and backfill), so re-reading
  // the confidential flags per page would re-decrypt the entire meetings folder ~5-10x per meeting.
  const confidential = await readConfidentialMeetings(s)
  const accountSlug = x.account && x.account.name.trim() ? resolveEntitySlug(aliasMap, 'account', x.account.name) : null
  if (accountSlug) await publishEntity(s, 'account', accountSlug, confidential)
  for (const p of x.people) {
    if (!p.name.trim()) continue
    await publishEntity(s, 'person', resolveEntitySlug(aliasMap, 'person', p.name), confidential, aliasMap)
  }
  if (x.deal && (x.deal.name || accountSlug)) {
    const dslug = resolveEntitySlug(aliasMap, 'deal', x.deal.name || `${x.account?.name ?? 'unknown'} deal`)
    await publishEntity(s, 'deal', dslug, confidential, aliasMap)
  }
  // The map ingestExtraction already built for this merge (ingest.ts) — the card's links must resolve
  // through the SAME one mergeExtraction routed the entities with, and rebuilding it here would be a
  // second full-corpus scan per ingested meeting.
  await publishMeetingCard(s, ref.file, confidential, aliasMap)
}

/** Full regeneration of every wiki page from the current brain state — the rebuildAll completion hook,
 *  and the "just turned publishing on" / "confidential flag changed" entry point. Idempotent: running it
 *  twice over the same brain state produces byte-identical files. No-op when publishing is off. */
export async function publishAll(s: Settings): Promise<void> {
  if (!s.publishBrainPages) return
  ensureWikiDirs(s)
  await listPages(s) // one cloud check per folder, ahead of the page-by-page writes
  // One scan for the whole regeneration: a full-corpus rescan per page is O(pages × meetings) synchronous
  // read+decrypts on the main process, which is what froze the app for minutes on one Confidential toggle.
  const confidential = await readConfidentialMeetings(s)
  // The alias map is read once too (QA MQA-152): no page below mutates an entity, so one map serves every card.
  // No answer does not stop the run: confidential cards and pages must still go.
  const aliases = await loadAliasMap(s).catch(() => null)
  let unwritten = false
  for (const kind of ['person', 'account', 'deal'] as const) {
    for (const id of listEntities(s, kind)) await publishEntity(s, kind, id, confidential, aliases)
  }
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (!x?.source_file || !isSalesReadable(x)) continue
    if (!(await publishMeetingCard(s, x.source_file, confidential, aliases)) && !aliases) unwritten = true
  }
  await publishIndexes(s, confidential)
  if (unwritten) throw new AliasMapUnavailableError() // a card still shows what it showed: not done yet
}
