/**
 * Mantu Intelligence Daily Self-Cleaning OKF Organizer (https://second-brain-mantu.vercel.app/fr).
 *
 * - Runs automatically ONCE PER CALENDAR DAY whenever the device is open (no fixed clock time:
 *   triggers on app open, OS wake/resume, or active-session tick if today's local date hasn't run yet).
 * - Organizes people/, organizations/, projects/, decisions/, meetings/,
 *   topics/, sources/, per-folder index.md, root index.md, and append-only log.md.
 * - Partition-scoped inside `brainDir` (G19 multi-owner isolation), respects RENDERABLE_PROVENANCE_STATES
 *   for deal amounts, filters rejected commitments and retention-skipped meetings, and redacts secrets.
 * - Supports on-demand Force Run from the Mantu Intelligence dashboard button.
 */
import { shownClaim } from './shown-claim'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { RENDERABLE_PROVENANCE_STATES, type BrainRead } from '@shared/brain'
import { coachDay } from '@shared/live-coach/coach-day'
import { redactSecrets } from '@shared/redact'
import { recordingMark, recordingsOf } from './agenda-covered'
import {
  okfGeneration,
  OkfInterrupted,
  okfRunIsStale,
  openMirror,
  OKF_DIR_NAME,
  OKF_FOLDERS,
  OKF_STATE_FILE,
  trackOkfRun,
  type MirrorFs
} from './okf-mirror'
import { exportBrainOntologyYaml } from './ontology-engine'

export { OKF_DIR_NAME, OKF_STATE_FILE }

export interface OkfOrganizerState {
  lastRunDate: string | null
  lastRunAt: number | null
  lastSummary: OkfOrganizeReceipt | null
}

export interface OkfOrganizeReceipt {
  ok: boolean
  engine: 'js-fallback'
  date: string
  forced: boolean
  filesWritten: number
  filesPruned: number
  /** A person's own files and linked folders, left as they are. */
  filesKept?: number
  /** Our own pages that could not be written this time (locked). The day is then not marked done. */
  filesSkipped?: number
  people: number
  organizations: number
  projects: number
  decisions: number
  meetings: number
  topics: number
  connections: number
  durationMs: number
  error?: string
}

export interface OkfPayload {
  generatedAt: string
  people: Array<{
    name: string
    role: string
    organization: string
    email?: string
    lastMet?: string
    meetingCount?: number
    meetings: string[]
  }>
  organizations: Array<{ name: string; domain: string; people: string[]; projects: string[] }>
  projects: Array<{ name: string; organization: string; stage: string; value: string }>
  decisions: Array<{ title: string; date: string; owner: string; status: string; meeting: string }>
  meetings: Array<{
    title: string
    date: string
    summary: string
    people: string[]
    organizations: string[]
    projects: string[]
    topics: string[]
    relatedMeetings: string[]
  }>
}

export function localCalendarDay(atMs = Date.now()): string {
  const d = new Date(atMs)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export function shouldRunDailyOkf(state: OkfOrganizerState | null, nowMs = Date.now()): boolean {
  const today = localCalendarDay(nowMs)
  return !state || state.lastRunDate !== today
}

function parseOkfState(text: string): OkfOrganizerState {
  try {
    const parsed = JSON.parse(text) as Partial<OkfOrganizerState>
    return {
      lastRunDate: typeof parsed.lastRunDate === 'string' ? parsed.lastRunDate : null,
      lastRunAt: typeof parsed.lastRunAt === 'number' ? parsed.lastRunAt : null,
      lastSummary: parsed.lastSummary ?? null
    }
  } catch {
    return { lastRunDate: null, lastRunAt: null, lastSummary: null }
  }
}

export function readOkfState(brainDir: string): OkfOrganizerState {
  try {
    return parseOkfState(readFileSync(join(brainDir, OKF_STATE_FILE), 'utf8'))
  } catch {
    return parseOkfState('')
  }
}

/** `readOkfState` without holding the main thread: the file is in the synced folder. */
export async function loadOkfState(brainDir: string): Promise<OkfOrganizerState> {
  return parseOkfState(await readFile(join(brainDir, OKF_STATE_FILE), 'utf8').catch(() => ''))
}

export async function writeOkfState(brainDir: string, state: OkfOrganizerState): Promise<void> {
  const file = join(brainDir, OKF_STATE_FILE)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
}

function cleanText(raw: string | undefined | null): string {
  if (!raw) return ''
  return redactSecrets(String(raw)).replace(/\s+/g, ' ').trim()
}

export function buildOkfPayloadFromBrain(brain: BrainRead, nowMs = Date.now()): OkfPayload {
  const personById = new Map<string, string>()
  const orgById = new Map<string, string>()
  const dealById = new Map<string, string>()

  for (const p of brain.people ?? []) {
    const key = p.id || p.name
    if (key) personById.set(key, cleanText(p.name))
  }
  for (const a of brain.accounts ?? []) {
    const key = a.id || a.name
    if (key) orgById.set(key, cleanText(a.name))
  }
  for (const d of brain.deals ?? []) {
    const key = d.id || d.name
    if (key) dealById.set(key, cleanText(d.name))
  }

  // Filter out retention-skipped meetings (e.g. excluded recruiting calls)
  const meetingsRaw = (brain.meetings ?? []).filter((m) => !m.retention_skipped)
  // A calendar record linked to a meeting that is gone or excluded produces nothing.
  const liveFiles = new Set(meetingsRaw.map((m) => m.source_file))
  const meetingTitleByFile = new Map<string, string>()
  for (let i = 0; i < meetingsRaw.length; i++) {
    const m = meetingsRaw[i]
    const key = m.source_file || `meeting-${i}`
    meetingTitleByFile.set(key, cleanText(m.title24 || m.source_file || `Meeting ${i + 1}`))
  }

  // Compute cross-meeting links from shared entities/topics across meetings
  const relatedMap = new Map<string, Set<string>>()
  const byKey = new Map<string, string[]>()
  for (let i = 0; i < meetingsRaw.length; i++) {
    const m = meetingsRaw[i]
    const key = m.source_file || `meeting-${i}`
    relatedMap.set(key, new Set())
    const tokens: string[] = [
      ...(m.account?.name ? [`org:${m.account.name.toLowerCase()}`] : []),
      ...(m.deal?.name ? [`deal:${m.deal.name.toLowerCase()}`] : []),
      ...(m.people ?? []).map((p) => `person:${p.name.toLowerCase()}`),
      ...(m.topics ?? []).map((t) => `topic:${t.toLowerCase()}`)
    ]
    for (const token of tokens) {
      if (!token) continue
      const list = byKey.get(token) ?? []
      list.push(key)
      byKey.set(token, list)
    }
  }
  const MAX_RELATED_MEETINGS = 12
  for (const keys of byKey.values()) {
    if (keys.length < 2) continue
    // Pre-collect at most MAX_RELATED_MEETINGS + 1 distinct (key, title) candidates so even
    // duplicate-title groups stay strictly O(12 * K) instead of O(K^2).
    const candidates: Array<{ key: string; title: string }> = []
    const seenTitles = new Set<string>()
    for (let j = 0; j < keys.length && candidates.length < MAX_RELATED_MEETINGS + 1; j++) {
      const k = keys[j]
      const title = meetingTitleByFile.get(k) ?? k
      if (seenTitles.has(title)) continue
      seenTitles.add(title)
      candidates.push({ key: k, title })
    }
    for (let i = 0; i < keys.length; i++) {
      const a = keys[i]
      const rel = relatedMap.get(a)
      if (!rel || rel.size >= MAX_RELATED_MEETINGS) continue
      for (let c = 0; c < candidates.length; c++) {
        if (candidates[c].key === a) continue
        rel.add(candidates[c].title)
        if (rel.size >= MAX_RELATED_MEETINGS) break
      }
    }
  }

  const normKey = (v: string): string =>
    v
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()

  const agendaPeople = brain.agendaPeople ?? {}
  const liveMarks = new Set([...liveFiles].map(recordingMark))
  const agendaHistory = (brain.agendaHistory ?? []).filter(
    // An event stays out once a recording of it was removed, or was a call that makes no page (an interview, a delivery).
    (r) => recordingsOf(r).every((mark) => liveMarks.has(mark))
  )

  const peopleByKey = new Map<string, OkfPayload['people'][number]>()
  for (const p of brain.people ?? []) {
    const name = cleanText(p.name)
    if (!name) continue
    const key = normKey(name)
    const ag = agendaPeople[key]
    peopleByKey.set(key, {
      name,
      role: cleanText(shownClaim(p.role, p.role_provenance)),
      organization: cleanText(shownClaim(p.account ? (orgById.get(p.account) ?? p.account) : '', p.org_provenance)),
      ...(ag?.emails[0] ? { email: cleanText(ag.emails[0]) } : {}),
      ...(ag?.lastMetDate ? { lastMet: ag.lastMetDate } : {}),
      ...(ag?.meetingCount ? { meetingCount: ag.meetingCount } : {}),
      meetings: (p.meetings ?? []).map((ref) => cleanText(ref.title || ref.file)).filter(Boolean)
    })
  }
  // Enrich with agenda-only contacts (bounded so low-end machines stay fast).
  for (const rec of agendaHistory.slice(0, 200)) {
    const mtgTitle = cleanText(rec.subject)
    for (const att of rec.attendees) {
      const name = cleanText(att.name)
      if (!name) continue
      const key = normKey(name)
      if (!key) continue
      const existing = peopleByKey.get(key)
      if (existing) {
        if (!existing.email && att.email) existing.email = cleanText(att.email)
        if (!existing.organization && att.org) existing.organization = cleanText(att.org)
        if (!existing.lastMet || rec.date > existing.lastMet) existing.lastMet = rec.date
        if (mtgTitle && !existing.meetings.includes(mtgTitle) && existing.meetings.length < 25) {
          existing.meetings.push(mtgTitle)
        }
      } else if (peopleByKey.size < 300) {
        const ag = agendaPeople[key]
        peopleByKey.set(key, {
          name,
          role: '',
          organization: cleanText(att.org),
          ...(att.email ? { email: cleanText(att.email) } : {}),
          lastMet: ag?.lastMetDate || rec.date,
          meetingCount: ag?.meetingCount || 1,
          meetings: mtgTitle ? [mtgTitle] : []
        })
      }
    }
  }
  const people = [...peopleByKey.values()]

  const organizations = (brain.accounts ?? []).map((a) => ({
    name: cleanText(a.name),
    domain: cleanText(a.sector !== 'other' ? a.sector : ''),
    people: (a.people ?? []).map((id) => personById.get(id) ?? cleanText(id)).filter(Boolean),
    projects: (a.deals ?? []).map((id) => dealById.get(id) ?? cleanText(id)).filter(Boolean)
  }))

  const projects = (brain.deals ?? []).map((d) => {
    // MI-4 provenance render-gate invariant: only render verified/edited/pinned deal amounts
    const renderableAmount =
      d.amount && !d.amount.suppressed && RENDERABLE_PROVENANCE_STATES.has(d.amount.state)
        ? `${d.amount.value.value} ${d.amount.value.currency}`
        : ''
    return {
      name: cleanText(d.name),
      organization: d.account ? (orgById.get(d.account) ?? cleanText(d.account)) : '',
      stage: cleanText(d.stage || d.outcome),
      value: cleanText(renderableAmount)
    }
  })

  // Collect human-rejected commitments from BOTH person and deal ledgers so a rejected promise still
  // present on the raw meeting extraction can never be republished under decisions/.
  const rejectedCommitments = new Set<string>()
  for (const p of brain.people ?? []) {
    for (const c of p.commitments ?? []) {
      if (c.status === 'rejected') {
        const key = cleanText(c.text).toLowerCase()
        if (key) rejectedCommitments.add(key)
      }
    }
  }
  for (const d of brain.deals ?? []) {
    for (const c of d.commitments ?? []) {
      if (c.status === 'rejected') {
        const key = cleanText(c.text).toLowerCase()
        if (key) rejectedCommitments.add(key)
      }
    }
  }

  const decisions: OkfPayload['decisions'] = []
  const seenDecisions = new Set<string>()
  for (let i = 0; i < meetingsRaw.length; i++) {
    const m = meetingsRaw[i]
    const title = meetingTitleByFile.get(m.source_file || `meeting-${i}`) ?? `Meeting ${i + 1}`
    for (const c of m.commitments ?? []) {
      const text = cleanText(c.text)
      const norm = text.toLowerCase()
      if (!text || rejectedCommitments.has(norm) || seenDecisions.has(norm)) continue
      seenDecisions.add(norm)
      decisions.push({
        title: text.slice(0, 140),
        date: cleanText(m.date || localCalendarDay(nowMs)),
        owner: cleanText(c.by),
        status: 'open',
        meeting: title
      })
    }
  }
  // Also include active (non-rejected) deal commitments if not already captured
  for (const d of brain.deals ?? []) {
    for (const c of d.commitments ?? []) {
      if (c.status === 'rejected') continue
      const text = cleanText(c.text)
      const norm = text.toLowerCase()
      if (!text || rejectedCommitments.has(norm) || seenDecisions.has(norm)) continue
      seenDecisions.add(norm)
      decisions.push({
        title: text.slice(0, 140),
        date: cleanText(c.date || localCalendarDay(nowMs)),
        owner: cleanText(c.by),
        status: cleanText(c.status || 'open'),
        meeting: cleanText(c.meeting || d.name)
      })
    }
  }

  const recordedMeetingKeys = new Set<string>()
  const meetings = meetingsRaw.map((m, i) => {
    const key = m.source_file || `meeting-${i}`
    const title = meetingTitleByFile.get(key) ?? `Meeting ${i + 1}`
    const date = cleanText(m.date)
    recordedMeetingKeys.add(`${coachDay(date)}|${normKey(title)}`)
    if (m.source_file) recordedMeetingKeys.add(`file:${m.source_file}`)
    const summaryParts = [
      ...(m.signals ?? []).slice(0, 2).map((s) => cleanText(s.statement)),
      ...(m.topics ?? []).slice(0, 3).map((t) => cleanText(t))
    ].filter(Boolean)
    return {
      title,
      date,
      summary: summaryParts.length > 0 ? summaryParts.join(' · ') : title,
      people: (m.people ?? []).map((p) => cleanText(p.name)).filter(Boolean),
      organizations: m.account?.name ? [cleanText(m.account.name)] : [],
      projects: m.deal?.name ? [cleanText(m.deal.name)] : [],
      topics: (m.topics ?? []).map((t) => cleanText(t)).filter(Boolean),
      relatedMeetings: [...(relatedMap.get(key) ?? [])].slice(0, 12)
    }
  })

  // Append past agenda meetings not already represented by a recorded meeting extraction.
  for (const rec of agendaHistory.slice(0, 120)) {
    const title = cleanText(rec.subject)
    if (!title) continue
    if (rec.linkedMeetingFile && recordedMeetingKeys.has(`file:${rec.linkedMeetingFile}`)) continue
    const dedupe = `${rec.date}|${normKey(title)}`
    if (recordedMeetingKeys.has(dedupe)) continue
    recordedMeetingKeys.add(dedupe)
    const attendeeLabels = rec.attendees
      .map((a) => (a.name && a.email ? `${cleanText(a.name)} <${cleanText(a.email)}>` : cleanText(a.name || a.email)))
      .filter(Boolean)
      .slice(0, 6)
    const summaryParts = [
      `${rec.date}${rec.durationMin > 0 ? ` (${rec.durationMin}m)` : ''}`,
      attendeeLabels.length > 0 ? `Attendees: ${attendeeLabels.join(', ')}` : '',
      rec.coveredSummary ? `Covered: ${cleanText(rec.coveredSummary)}` : ''
    ].filter(Boolean)
    meetings.push({
      title,
      date: cleanText(rec.date),
      summary: summaryParts.join(' · ') || title,
      people: rec.attendees.map((a) => cleanText(a.name)).filter(Boolean),
      organizations: rec.orgs.map((o) => cleanText(o)).filter(Boolean),
      projects: [],
      topics: (rec.coveredTopics ?? []).map((t) => cleanText(t)).filter(Boolean),
      relatedMeetings: []
    })
  }

  return {
    generatedAt: new Date(nowMs).toISOString(),
    people,
    organizations,
    projects,
    decisions,
    meetings
  }
}

const RESERVED_OKF_SLUGS = new Set([
  'index',
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
])

function jsSlugify(input: string): string {
  const base =
    input
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'untitled'
  return RESERVED_OKF_SLUGS.has(base) ? `${base}-note` : base
}

function uniqueJsMdFile(baseSlug: string, active: Set<string>): string {
  const first = `${baseSlug}.md`
  if (!active.has(first)) {
    active.add(first)
    return first
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${baseSlug}-${n}.md`
    if (!active.has(candidate)) {
      active.add(candidate)
      return candidate
    }
  }
}

async function runJsFallback(
  mirror: Awaited<ReturnType<typeof openMirror>>,
  payload: OkfPayload,
  nowMs: number
): Promise<OkfOrganizeReceipt> {
  const t0 = Date.now()
  let filesWritten = 0
  let filesPruned = 0
  let filesKept = 0
  let filesSkipped = 0
  const write = async (pages: Array<{ rel: string; body: string }>): Promise<void> => {
    const r = await mirror.write(pages)
    filesWritten += r.written
    filesKept += r.kept
    filesSkipped += r.skipped
  }
  const writeCategory = async (
    folder: (typeof OKF_FOLDERS)[number],
    title: string,
    items: Array<{ label: string; slugBase: string; collisionSlugBase?: string; body: string }>
  ) => {
    const pages: Array<{ rel: string; body: string }> = []
    const active = new Set<string>()
    const indexRows: string[] = []
    for (const item of items) {
      const primary = `${item.slugBase}.md`
      const file = !active.has(primary)
        ? (active.add(primary), primary)
        : uniqueJsMdFile(item.collisionSlugBase || item.slugBase, active)
      pages.push({ rel: `${folder}/${file}`, body: item.body })
      indexRows.push(`- [${item.label}](./${file})`)
    }
    const idxBody = [
      '---',
      'type: index',
      `title: ${JSON.stringify(title)}`,
      `timestamp: "${payload.generatedAt}"`,
      'managed_by: metis-okf',
      '---',
      '',
      `# ${title}`,
      '',
      ...(indexRows.length > 0 ? indexRows : ['_No entries yet._']),
      ''
    ].join('\n')
    pages.push({ rel: `${folder}/index.md`, body: idxBody })
    await write(pages)
    const pruned = await mirror.prune(folder, active)
    filesPruned += pruned.deleted
    filesKept += pruned.kept
    filesSkipped += pruned.skipped
    return active.size
  }

  const peopleCount = await writeCategory(
    'people',
    'People',
    payload.people
      .filter((p) => p.name)
      .map((p) => {
        const metaLines = [
          p.role ? `- **Role:** ${p.role}` : '',
          p.email ? `- **Email:** ${p.email}` : '',
          p.organization ? `- **Organization:** ${p.organization}` : '',
          p.lastMet
            ? `- **Last invited:** ${p.lastMet}${p.meetingCount && p.meetingCount > 1 ? ` (${p.meetingCount} calendar invites)` : ''}`
            : ''
        ].filter(Boolean)
        return {
          label: p.name,
          slugBase: jsSlugify(p.name),
          body: `---\ntype: person\ntitle: ${JSON.stringify(p.name)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${p.name}\n${metaLines.length ? '\n' + metaLines.join('\n') + '\n' : ''}`
        }
      })
  )
  const orgsCount = await writeCategory(
    'organizations',
    'Organizations',
    payload.organizations
      .filter((o) => o.name)
      .map((o) => ({
        label: o.name,
        slugBase: jsSlugify(o.name),
        body: `---\ntype: organization\ntitle: ${JSON.stringify(o.name)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${o.name}\n`
      }))
  )
  const projCount = await writeCategory(
    'projects',
    'Projects & Deals',
    payload.projects
      .filter((p) => p.name)
      .map((p) => ({
        label: p.name,
        slugBase: jsSlugify(p.name),
        body: `---\ntype: project\ntitle: ${JSON.stringify(p.name)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${p.name}\n`
      }))
  )
  const decCount = await writeCategory(
    // Every entry is a promise. The folder keeps its name so pages written earlier stay where they were.
    'decisions',
    'Commitments',
    payload.decisions
      .filter((d) => d.title)
      .map((d, i) => ({
        label: d.title,
        slugBase: jsSlugify(d.date ? `${d.date}-${d.title}` : `${i + 1}-${d.title}`),
        body: `---\ntype: commitment\ntitle: ${JSON.stringify(d.title)}\ntimestamp: "${d.date || payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${d.title}\n`
      }))
  )
  const connected = (titles: string[]): string =>
    titles.length === 0
      ? ''
      : `\n## Connected Meetings\n\n${titles.map((t) => `- [${t}](./${jsSlugify(t)}.md)`).join('\n')}\n`
  const mtgCount = await writeCategory(
    'meetings',
    'Meetings',
    payload.meetings
      .filter((m) => m.title)
      .map((m) => ({
        label: m.title,
        slugBase: jsSlugify(m.title),
        collisionSlugBase: m.date ? jsSlugify(`${m.title}-${m.date}`) : undefined,
        body: `---\ntype: meeting\ntitle: ${JSON.stringify(m.title)}\ntimestamp: "${m.date || payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${m.title}\n\n${m.summary}\n${connected(m.relatedMeetings)}`
      }))
  )
  const topicsList = [...new Set(payload.meetings.flatMap((m) => m.topics).filter(Boolean))]
  const topicCount = await writeCategory(
    'topics',
    'Topics',
    topicsList.map((t) => ({
      label: t,
      slugBase: jsSlugify(t),
      body: `---\ntype: topic\ntitle: ${JSON.stringify(t)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${t}\n`
    }))
  )
  await writeCategory('sources', 'Sources', [
    {
      label: 'Métis Meetings & Mantu Intelligence',
      slugBase: 'metis-meetings',
      body: `---\ntype: data-source\ntitle: "Métis Meetings & Mantu Intelligence"\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# Métis Meetings & Mantu Intelligence\n`
    }
  ])

  const rootIndex = [
    '---',
    'type: index',
    'title: "Mantu Intelligence Second Brain"',
    `timestamp: "${payload.generatedAt}"`,
    'managed_by: metis-okf',
    '---',
    '',
    '# Mantu Intelligence Second Brain',
    '',
    `- [People](./people/index.md) (${peopleCount})`,
    `- [Organizations](./organizations/index.md) (${orgsCount})`,
    `- [Projects & Deals](./projects/index.md) (${projCount})`,
    `- [Commitments](./decisions/index.md) (${decCount})`,
    `- [Meetings](./meetings/index.md) (${mtgCount})`,
    `- [Topics](./topics/index.md) (${topicCount})`,
    '- [Sources](./sources/index.md) (1)',
    ''
  ].join('\n')
  await write([{ rel: 'index.md', body: rootIndex }])

  const links = payload.meetings.reduce((n, m) => n + m.relatedMeetings.length, 0)
  // A run that changed nothing leaves the log alone too.
  if (filesWritten + filesPruned > 0) {
    await mirror.append(
      'log.md',
      '---\ntype: log\ntitle: "Second Brain Activity Log"\n---\n\n# Activity Log\n\n',
      `- \`${payload.generatedAt}\` · OKF organize (js-fallback): ${mtgCount} meetings, ${peopleCount} people, ${links} links (wrote ${filesWritten}, pruned ${filesPruned})\n`
    )
  }

  return {
    ok: true,
    engine: 'js-fallback',
    date: localCalendarDay(nowMs),
    forced: false,
    filesWritten,
    filesPruned,
    filesKept,
    filesSkipped,
    people: peopleCount,
    organizations: orgsCount,
    projects: projCount,
    decisions: decCount,
    meetings: mtgCount,
    topics: topicCount,
    connections: links,
    durationMs: Date.now() - t0
  }
}

interface OkfRunOptions {
  brainDir: string
  brain: BrainRead
  force?: boolean
  nowMs?: number
  binaryRoots?: readonly string[]
  /** True once the run must end: a meeting started or publishing was turned off. */
  shouldStop?: () => boolean
  /** `okfGeneration()` as it was before `brain` was read, so a retraction since then is noticed. */
  since?: number
  fs?: MirrorFs
}

type OkfRunResult = { ran: boolean; skipped?: 'already-ran-today'; receipt: OkfOrganizeReceipt | null }

export function runOkfDailyOrganize(options: OkfRunOptions): Promise<OkfRunResult> {
  return trackOkfRun(organize(options))
}

async function organize(options: OkfRunOptions): Promise<OkfRunResult> {
  const since = options.since ?? okfGeneration()
  const shouldStop = (): boolean => okfRunIsStale(since) || !!options.shouldStop?.()
  const assertCurrent = (): void => {
    if (shouldStop()) throw new OkfInterrupted('organizer run interrupted')
  }
  const nowMs = options.nowMs ?? Date.now()
  const state = await loadOkfState(options.brainDir)
  if (!options.force && !shouldRunDailyOkf(state, nowMs)) {
    return { ran: false, skipped: 'already-ran-today', receipt: state.lastSummary }
  }
  assertCurrent()
  const payload = buildOkfPayloadFromBrain(options.brain, nowMs)
  const mirror = await openMirror(options.brainDir, { fs: options.fs, shouldStop, generatedAt: payload.generatedAt })
  let receipt: OkfOrganizeReceipt
  try {
    // Partition-scoped inside brainDir so multi-owner isolation (G19) always holds
    receipt = await runJsFallback(mirror, payload, nowMs)
    // Export Apache Ossie-compatible semantic ontology YAML alongside the OKF Second Brain folders.
    try {
      const yaml = await exportBrainOntologyYaml(options.brainDir, options.brain, options.binaryRoots)
      assertCurrent()
      if (yaml) {
        const r = await mirror.write([{ rel: 'ontology.yaml', body: yaml }])
        receipt.filesWritten += r.written
        receipt.filesKept = (receipt.filesKept ?? 0) + r.kept
        receipt.filesSkipped = (receipt.filesSkipped ?? 0) + r.skipped
      }
    } catch (error) {
      if (error instanceof OkfInterrupted) throw error
      /* best-effort ontology export; never fail OKF organize */
    }
  } finally {
    // Kept even for an interrupted run: the purge recognises what was written without reading it.
    await mirror.save()
  }
  assertCurrent()
  receipt.date = localCalendarDay(nowMs)
  receipt.forced = Boolean(options.force)
  await writeOkfState(options.brainDir, {
    lastRunDate: receipt.filesSkipped ? null : receipt.date,
    lastRunAt: nowMs,
    lastSummary: receipt
  })
  return { ran: true, receipt }
}
