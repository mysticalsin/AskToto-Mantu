/**
 * Mantu Intelligence Daily Self-Cleaning OKF Organizer (https://second-brain-mantu.vercel.app/fr).
 *
 * - Runs automatically ONCE PER CALENDAR DAY whenever the device is open (no fixed clock time:
 *   triggers on app open, OS wake/resume, or active-session tick if today's local date hasn't run yet).
 * - Executes the native Rust `okf-organizer` binary (with automatic JS parity fallback if the binary
 *   is not built in dev/test) to organize people/, organizations/, projects/, decisions/, meetings/,
 *   topics/, sources/, per-folder index.md, root index.md, and append-only log.md.
 * - Partition-scoped inside `brainDir` (G19 multi-owner isolation), respects RENDERABLE_PROVENANCE_STATES
 *   for deal amounts, filters rejected commitments and retention-skipped meetings, and redacts secrets.
 * - Supports on-demand Force Run from the Mantu Intelligence dashboard button.
 */
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { RENDERABLE_PROVENANCE_STATES, type BrainRead } from '@shared/brain'
import { redactSecrets } from '@shared/redact'
import { exportBrainOntologyYaml } from './ontology-engine'

const execFileAsync = promisify(execFile)

export const OKF_STATE_FILE = 'okf-organizer-state.json'
export const OKF_DIR_NAME = 'Second-Brain'

export interface OkfOrganizerState {
  lastRunDate: string | null
  lastRunAt: number | null
  lastSummary: OkfOrganizeReceipt | null
}

export interface OkfOrganizeReceipt {
  ok: boolean
  engine: 'rust-okf-organizer' | 'js-fallback'
  date: string
  forced: boolean
  filesWritten: number
  filesPruned: number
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

export function readOkfState(brainDir: string): OkfOrganizerState {
  const file = join(brainDir, OKF_STATE_FILE)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<OkfOrganizerState>
    return {
      lastRunDate: typeof parsed.lastRunDate === 'string' ? parsed.lastRunDate : null,
      lastRunAt: typeof parsed.lastRunAt === 'number' ? parsed.lastRunAt : null,
      lastSummary: parsed.lastSummary ?? null
    }
  } catch {
    return { lastRunDate: null, lastRunAt: null, lastSummary: null }
  }
}

export function writeOkfState(brainDir: string, state: OkfOrganizerState): void {
  const file = join(brainDir, OKF_STATE_FILE)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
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
  const agendaHistory = brain.agendaHistory ?? []

  const peopleByKey = new Map<string, OkfPayload['people'][number]>()
  for (const p of brain.people ?? []) {
    const name = cleanText(p.name)
    if (!name) continue
    const key = normKey(name)
    const ag = agendaPeople[key]
    peopleByKey.set(key, {
      name,
      role: cleanText(p.role),
      organization: p.account ? (orgById.get(p.account) ?? cleanText(p.account)) : '',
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
    recordedMeetingKeys.add(`${date}|${normKey(title)}`)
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

export function resolveOkfRustBinaryPath(extraRoots: readonly string[] = []): string | null {
  const exe = process.platform === 'win32' ? 'okf-organizer.exe' : 'okf-organizer'
  const candidates: string[] = []
  for (const r of extraRoots) {
    candidates.push(join(r, 'okf-organizer', exe))
    candidates.push(join(r, 'native', 'okf-organizer', 'target', 'release', exe))
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'okf-organizer', exe))
  }
  candidates.push(join(__dirname, '..', '..', 'native', 'okf-organizer', 'target', 'release', exe))
  candidates.push(join(process.cwd(), 'native', 'okf-organizer', 'target', 'release', exe))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function runRustBinary(binaryPath: string, outDir: string, payload: OkfPayload): Promise<OkfOrganizeReceipt> {
  const jsonInput = JSON.stringify(payload)
  const tmpInput = join(outDir, '.okf-input.tmp.json')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(tmpInput, jsonInput, { encoding: 'utf8', mode: 0o600 })
  try {
    const { stdout } = await execFileAsync(binaryPath, ['--out', outDir, '--input', tmpInput], {
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024
    })
    const parsed = JSON.parse(stdout.trim()) as Omit<OkfOrganizeReceipt, 'date' | 'forced'>
    return {
      ...parsed,
      date: localCalendarDay(),
      forced: false
    }
  } finally {
    try {
      unlinkSync(tmpInput)
    } catch {
      /* ignore cleanup */
    }
  }
}

function isSymlinkPath(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

function writeFileSafeNoSymlink(filePath: string, content: string): boolean {
  const parent = dirname(filePath)
  if (isSymlinkPath(parent) || isSymlinkPath(filePath)) return false
  mkdirSync(parent, { recursive: true })
  if (existsSync(filePath)) {
    try {
      if (readFileSync(filePath, 'utf8') === content) return false
    } catch {
      /* overwrite */
    }
  }
  writeFileSync(filePath, content, 'utf8')
  return true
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

function isManagedFrontmatterJs(text: string): boolean {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('---')) return false
  const rest = trimmed.slice(3)
  const end = rest.indexOf('\n---')
  if (end === -1) return false
  return rest
    .slice(0, end)
    .split(/\r?\n/)
    .some((line) => line.trim() === 'managed_by: metis-okf')
}

function pruneStaleManagedJs(dir: string, activeFiles: Set<string>): number {
  if (!existsSync(dir) || isSymlinkPath(dir)) return 0
  let pruned = 0
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.md') || name === 'index.md' || activeFiles.has(name)) continue
    const full = join(dir, name)
    if (isSymlinkPath(full)) continue
    try {
      if (!lstatSync(full).isFile()) continue
      const content = readFileSync(full, 'utf8')
      if (isManagedFrontmatterJs(content)) {
        unlinkSync(full)
        pruned += 1
      }
    } catch {
      /* ignore individual prune error */
    }
  }
  return pruned
}

function runJsFallback(outDir: string, payload: OkfPayload, nowMs: number): OkfOrganizeReceipt {
  const t0 = Date.now()
  let filesWritten = 0
  let filesPruned = 0
  const folders = ['people', 'organizations', 'projects', 'decisions', 'meetings', 'topics', 'sources'] as const
  for (const f of folders) {
    const dir = join(outDir, f)
    if (!isSymlinkPath(dir)) mkdirSync(dir, { recursive: true })
  }

  const writeCategory = (
    folder: string,
    title: string,
    items: Array<{ label: string; slugBase: string; collisionSlugBase?: string; body: string }>
  ) => {
    const dir = join(outDir, folder)
    const active = new Set<string>()
    const indexRows: string[] = []
    for (const item of items) {
      const primary = `${item.slugBase}.md`
      const file = !active.has(primary)
        ? (active.add(primary), primary)
        : uniqueJsMdFile(item.collisionSlugBase || item.slugBase, active)
      if (writeFileSafeNoSymlink(join(dir, file), item.body)) filesWritten += 1
      indexRows.push(`- [${item.label}](./${file})`)
    }
    filesPruned += pruneStaleManagedJs(dir, active)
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
    if (writeFileSafeNoSymlink(join(dir, 'index.md'), idxBody)) filesWritten += 1
    return active.size
  }

  const peopleCount = writeCategory(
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
            ? `- **Last met:** ${p.lastMet}${p.meetingCount && p.meetingCount > 1 ? ` (${p.meetingCount} meetings)` : ''}`
            : ''
        ].filter(Boolean)
        return {
          label: p.name,
          slugBase: jsSlugify(p.name),
          body: `---\ntype: person\ntitle: ${JSON.stringify(p.name)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${p.name}\n${metaLines.length ? '\n' + metaLines.join('\n') + '\n' : ''}`
        }
      })
  )
  const orgsCount = writeCategory(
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
  const projCount = writeCategory(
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
  const decCount = writeCategory(
    'decisions',
    'Decisions & Commitments',
    payload.decisions
      .filter((d) => d.title)
      .map((d, i) => ({
        label: d.title,
        slugBase: jsSlugify(d.date ? `${d.date}-${d.title}` : `${i + 1}-${d.title}`),
        body: `---\ntype: decision\ntitle: ${JSON.stringify(d.title)}\ntimestamp: "${d.date || payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${d.title}\n`
      }))
  )
  const mtgCount = writeCategory(
    'meetings',
    'Meetings',
    payload.meetings
      .filter((m) => m.title)
      .map((m) => ({
        label: m.title,
        slugBase: jsSlugify(m.title),
        collisionSlugBase: m.date ? jsSlugify(`${m.title}-${m.date}`) : undefined,
        body: `---\ntype: meeting\ntitle: ${JSON.stringify(m.title)}\ntimestamp: "${m.date || payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${m.title}\n\n${m.summary}\n`
      }))
  )
  const topicsList = [...new Set(payload.meetings.flatMap((m) => m.topics).filter(Boolean))]
  const topicCount = writeCategory(
    'topics',
    'Topics',
    topicsList.map((t) => ({
      label: t,
      slugBase: jsSlugify(t),
      body: `---\ntype: topic\ntitle: ${JSON.stringify(t)}\ntimestamp: "${payload.generatedAt}"\nmanaged_by: metis-okf\n---\n\n# ${t}\n`
    }))
  )
  writeCategory('sources', 'Sources', [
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
    `- [Decisions & Commitments](./decisions/index.md) (${decCount})`,
    `- [Meetings](./meetings/index.md) (${mtgCount})`,
    `- [Topics](./topics/index.md) (${topicCount})`,
    '- [Sources](./sources/index.md) (1)',
    ''
  ].join('\n')
  if (writeFileSafeNoSymlink(join(outDir, 'index.md'), rootIndex)) filesWritten += 1

  const logPath = join(outDir, 'log.md')
  const links = payload.meetings.reduce((n, m) => n + m.relatedMeetings.length, 0)
  if (!isSymlinkPath(logPath)) {
    const prev = existsSync(logPath)
      ? readFileSync(logPath, 'utf8')
      : '---\ntype: log\ntitle: "Second Brain Activity Log"\n---\n\n# Activity Log\n\n'
    writeFileSafeNoSymlink(
      logPath,
      prev +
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

export async function runOkfDailyOrganize(options: {
  brainDir: string
  brain: BrainRead
  force?: boolean
  nowMs?: number
  binaryRoots?: readonly string[]
}): Promise<{ ran: boolean; skipped?: 'already-ran-today'; receipt: OkfOrganizeReceipt | null }> {
  const nowMs = options.nowMs ?? Date.now()
  const state = readOkfState(options.brainDir)
  if (!options.force && !shouldRunDailyOkf(state, nowMs)) {
    return { ran: false, skipped: 'already-ran-today', receipt: state.lastSummary }
  }
  // Partition-scoped inside brainDir so multi-owner isolation (G19) always holds
  const outDir = join(options.brainDir, OKF_DIR_NAME)
  const payload = buildOkfPayloadFromBrain(options.brain, nowMs)
  const binary = resolveOkfRustBinaryPath(options.binaryRoots)
  let receipt: OkfOrganizeReceipt
  if (binary) {
    try {
      receipt = await runRustBinary(binary, outDir, payload)
    } catch {
      receipt = runJsFallback(outDir, payload, nowMs)
    }
  } else {
    receipt = runJsFallback(outDir, payload, nowMs)
  }
  // Export Apache Ossie-compatible semantic ontology YAML alongside the OKF Second Brain folders.
  try {
    const yaml = await exportBrainOntologyYaml(options.brainDir, options.brain, options.binaryRoots)
    if (yaml && writeFileSafeNoSymlink(join(outDir, 'ontology.yaml'), yaml)) {
      receipt.filesWritten += 1
    }
  } catch {
    /* best-effort ontology export; never fail OKF organize */
  }
  receipt.date = localCalendarDay(nowMs)
  receipt.forced = Boolean(options.force)
  writeOkfState(options.brainDir, {
    lastRunDate: receipt.date,
    lastRunAt: nowMs,
    lastSummary: receipt
  })
  return { ran: true, receipt }
}
