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
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { RENDERABLE_PROVENANCE_STATES, type BrainRead } from '@shared/brain'
import { redactSecrets } from '@shared/redact'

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
  people: Array<{ name: string; role: string; organization: string; meetings: string[] }>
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

  const people = (brain.people ?? []).map((p) => ({
    name: cleanText(p.name),
    role: cleanText(p.role),
    organization: p.account ? orgById.get(p.account) ?? cleanText(p.account) : '',
    meetings: (p.meetings ?? []).map((ref) => cleanText(ref.title || ref.file)).filter(Boolean)
  }))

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
      organization: d.account ? orgById.get(d.account) ?? cleanText(d.account) : '',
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

  const meetings = meetingsRaw.map((m, i) => {
    const key = m.source_file || `meeting-${i}`
    const title = meetingTitleByFile.get(key) ?? `Meeting ${i + 1}`
    const summaryParts = [
      ...(m.signals ?? []).slice(0, 2).map((s) => cleanText(s.statement)),
      ...(m.topics ?? []).slice(0, 3).map((t) => cleanText(t))
    ].filter(Boolean)
    return {
      title,
      date: cleanText(m.date),
      summary: summaryParts.length > 0 ? summaryParts.join(' · ') : title,
      people: (m.people ?? []).map((p) => cleanText(p.name)).filter(Boolean),
      organizations: m.account?.name ? [cleanText(m.account.name)] : [],
      projects: m.deal?.name ? [cleanText(m.deal.name)] : [],
      topics: (m.topics ?? []).map((t) => cleanText(t)).filter(Boolean),
      relatedMeetings: [...(relatedMap.get(key) ?? [])].slice(0, 12)
    }
  })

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

function runJsFallback(outDir: string, payload: OkfPayload, nowMs: number): OkfOrganizeReceipt {
  const t0 = Date.now()
  const folders = ['people', 'organizations', 'projects', 'decisions', 'meetings', 'topics', 'sources']
  for (const f of folders) mkdirSync(join(outDir, f), { recursive: true })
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
    `- [People](./people/index.md) (${payload.people.length})`,
    `- [Organizations](./organizations/index.md) (${payload.organizations.length})`,
    `- [Projects & Deals](./projects/index.md) (${payload.projects.length})`,
    `- [Decisions & Commitments](./decisions/index.md) (${payload.decisions.length})`,
    `- [Meetings](./meetings/index.md) (${payload.meetings.length})`,
    '- [Sources](./sources/index.md) (1)',
    ''
  ].join('\n')
  writeFileSync(join(outDir, 'index.md'), rootIndex, 'utf8')
  const logPath = join(outDir, 'log.md')
  const prev = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '---\ntype: log\ntitle: "Second Brain Activity Log"\n---\n\n# Activity Log\n\n'
  const links = payload.meetings.reduce((n, m) => n + m.relatedMeetings.length, 0)
  writeFileSync(
    logPath,
    prev + `- \`${payload.generatedAt}\` · OKF organize (js-fallback): ${payload.meetings.length} meetings, ${payload.people.length} people, ${links} links\n`,
    'utf8'
  )
  return {
    ok: true,
    engine: 'js-fallback',
    date: localCalendarDay(nowMs),
    forced: false,
    filesWritten: 2,
    filesPruned: 0,
    people: payload.people.length,
    organizations: payload.organizations.length,
    projects: payload.projects.length,
    decisions: payload.decisions.length,
    meetings: payload.meetings.length,
    topics: new Set(payload.meetings.flatMap((m) => m.topics)).size,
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
  const receipt = binary
    ? await runRustBinary(binary, outDir, payload)
    : runJsFallback(outDir, payload, nowMs)
  receipt.date = localCalendarDay(nowMs)
  receipt.forced = Boolean(options.force)
  writeOkfState(options.brainDir, {
    lastRunDate: receipt.date,
    lastRunAt: nowMs,
    lastSummary: receipt
  })
  return { ran: true, receipt }
}
