/**
 * Mantu Intelligence Native Rust Auto-Ontology Engine Client & TypeScript Fallback.
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { BrainGraph, BrainRead, Confidence } from '@shared/brain'
import { redactSecrets } from '@shared/redact'
import { inSteps } from './in-steps'
import {
  DEFAULT_THRESHOLD,
  ontologyPayloadSteps,
  type OntologyAttributeReading,
  type OntologyCompilePayload,
  type OntologyEntityNode,
  type OntologyKnowledgeEdge
} from './ontology-payload'
import { findJoinPathsJs, formatFallbackOntologyYaml, runHindsightRecallJsFallback } from './ontology-fallback-helpers'
import { knownToExist } from '../infra/storage/known-files'

export interface OntologySemanticEdge {
  sourceId: string
  targetId: string
  role: 'supersedes' | 'contradicts' | 'precedes' | string
  subjectId: string
  subjectLabel: string
  attributeKey: string
  currentValue: string
  previousValue: string
  reason: string
  sourceFiles: string[]
}

export interface OntologyMergeRecord {
  kind: string
  canonicalId: string
  canonicalLabel: string
  duplicateIds: string[]
  similarity: number
}

export interface OntologyAuditReport {
  loopsRemoved: number
  mutualResolved: number
  misdatedRemoved: number
  duplicatesMerged: number
  danglingRemoved: number
  mergesApplied: number
  revisionsDerived: number
  contradictionsDetected: number
  precedesDerived: number
}

export interface CompiledOntologyResult {
  ok: boolean
  engine: 'rust-ontology-engine' | 'js-fallback'
  revision: number
  compileMs: number
  nodes: OntologyEntityNode[]
  edges: OntologyKnowledgeEdge[]
  semanticEdges: OntologySemanticEdge[]
  merges: OntologyMergeRecord[]
  aliasToCanonical: Record<string, string>
  audit: OntologyAuditReport
  pathCount: number
}

export interface OntologyQueryResult {
  ok: boolean
  engine: 'rust-ontology-engine' | 'js-fallback'
  coverage: number
  matchedTerms: string[]
  missingTerms: string[]
  matchedEntities: string[]
  joinPaths: string[]
  revisions: string[]
  contradictions: string[]
  timeline: string[]
  knowledgePaths: string[]
  noteBlock: string
  queryMs: number
}

export interface HindsightRecalledItem {
  id: string
  network: 'world' | 'experience' | 'observation' | 'mental_model' | string
  subjectId: string
  subjectLabel: string
  attributeKey: string
  text: string
  date: string
  proofCount: number
  score: number
  rrfScore: number
  arms: string[]
  sourceFiles: string[]
}

export interface HindsightRecallResult {
  ok: boolean
  engine: 'rust-hindsight-engine' | 'js-fallback'
  recallMs: number
  totalUnits: number
  temporalWindow: string | null
  strategyBoosts: string[]
  items: HindsightRecalledItem[]
  mentalModels: HindsightRecalledItem[]
  observations: HindsightRecalledItem[]
  causalChains: string[]
  joinPaths: string[]
  contextBlock: string
}

export interface HindsightMentalModel {
  id: string
  subjectId: string
  subjectLabel: string
  subjectKind: string
  text: string
  date: string
  proofCount: number
  sourceFiles: string[]
}

export interface HindsightMentalModelsResult {
  ok: boolean
  engine: 'rust-hindsight-engine' | 'js-fallback'
  count: number
  totalUnits: number
  buildMs: number
  mentalModels: HindsightMentalModel[]
}

export interface HindsightRecallOptions {
  maxResults?: number
  referenceDate?: string
  extraRoots?: readonly string[]
  expectedWriteGen?: number
  confidential?: ReadonlySet<string>
}

export interface HindsightRetainFact {
  network?: 'world' | 'experience' | 'observation' | 'mental_model'
  subjectId: string
  subjectLabel: string
  attributeKey: string
  text: string
  date?: string
  sourceFile?: string
}

const WORKER_TIMEOUT_MS = 4_000
const MAX_CACHED_PARTITIONS = 8

// ── Binary Resolution (dev, packaged macOS, packaged Windows) ──────────────────────────────────

export function resolveOntologyRustBinaryPath(extraRoots: readonly string[] = []): string | null {
  if (process.env.METIS_DISABLE_RUST_ONTOLOGY === '1') return null
  const exe = process.platform === 'win32' ? 'ontology-engine.exe' : 'ontology-engine'
  const candidates: string[] = []
  for (const r of extraRoots) {
    candidates.push(join(r, 'ontology-engine', exe))
    candidates.push(join(r, 'native', 'ontology-engine', 'target', 'release', exe))
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'ontology-engine', exe))
  }
  candidates.push(join(__dirname, '..', '..', 'native', 'ontology-engine', 'target', 'release', exe))
  candidates.push(join(process.cwd(), 'native', 'ontology-engine', 'target', 'release', exe))
  for (const candidate of candidates) {
    if (knownToExist(candidate)) return candidate
  }
  return null
}

// ── Persistent Rust NDJSON Daemon Client ───────────────────────────────────────────────────────

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

class RustOntologyDaemon {
  private proc: ChildProcessByStdio<Writable, Readable, null> | null = null
  private binaryPath: string | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private failedAt = 0

  async call(
    req: Record<string, unknown>,
    extraRoots: readonly string[] = []
  ): Promise<Record<string, unknown> | null> {
    // Rate-limit respawns for 10s if the binary crashed or timed out
    if (this.failedAt > 0 && Date.now() - this.failedAt < 10_000) return null
    const bin = this.binaryPath ?? resolveOntologyRustBinaryPath(extraRoots)
    if (!bin) return null
    if (!this.ensureSpawned(bin)) return null

    const id = this.nextId++
    const line = `${JSON.stringify({ ...req, id })}\n`

    return await new Promise<Record<string, unknown> | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.killWithCooldown()
        resolve(null)
      }, WORKER_TIMEOUT_MS)

      this.pending.set(id, {
        resolve: (val) => resolve(val),
        reject: () => resolve(null),
        timer
      })

      try {
        this.proc?.stdin.write(line, 'utf8', (err) => {
          if (err) {
            const p = this.pending.get(id)
            if (p) {
              clearTimeout(p.timer)
              this.pending.delete(id)
              this.killWithCooldown()
              resolve(null)
            }
          }
        })
      } catch {
        const p = this.pending.get(id)
        if (p) {
          clearTimeout(p.timer)
          this.pending.delete(id)
        }
        this.killWithCooldown()
        resolve(null)
      }
    })
  }

  private ensureSpawned(bin: string): boolean {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return true
    try {
      // Ignore stderr so a full 4 KB Windows pipe can never deadlock the child process.
      const child = spawn(bin, ['--serve'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
      })
      this.proc = child
      this.binaryPath = bin
      this.buffer = ''

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.buffer += chunk
        let nl = this.buffer.indexOf('\n')
        while (nl !== -1) {
          const rawLine = this.buffer.slice(0, nl).trim()
          this.buffer = this.buffer.slice(nl + 1)
          if (rawLine) this.dispatchLine(rawLine)
          nl = this.buffer.indexOf('\n')
        }
        // Guard against unbounded stdout buffer on malformed output
        if (this.buffer.length > 16 * 1024 * 1024) {
          this.killWithCooldown()
        }
      })

      child.on('exit', () => {
        if (this.proc === child) {
          this.proc = null
          this.rejectAll('ontology-engine exited')
        }
      })
      child.on('error', () => {
        if (this.proc === child) {
          this.killWithCooldown()
        }
      })
      return true
    } catch {
      this.failedAt = Date.now()
      return false
    }
  }

  private dispatchLine(rawLine: string): void {
    try {
      const parsed = JSON.parse(rawLine) as Record<string, unknown>
      const id = typeof parsed.id === 'number' ? parsed.id : null
      if (id !== null) {
        const waiter = this.pending.get(id)
        if (waiter) {
          clearTimeout(waiter.timer)
          this.pending.delete(id)
          waiter.resolve(parsed)
        }
      }
    } catch {
      /* ignore malformed stdout line */
    }
  }

  private rejectAll(reason: string): void {
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      this.pending.delete(id)
      waiter.reject(new Error(reason))
    }
  }

  private killWithCooldown(): void {
    this.failedAt = Date.now()
    this.shutdown()
  }

  shutdown(): void {
    const p = this.proc
    this.proc = null
    this.buffer = ''
    this.rejectAll('ontology-engine shutdown')
    if (p) {
      try {
        p.stdin.end()
      } catch {
        /* ignore stdin close error */
      }
      try {
        p.kill('SIGKILL')
      } catch {
        /* already exited */
      }
    }
  }
}

const daemon = new RustOntologyDaemon()

// Ensure clean teardown when Electron/Node exits (zero orphan processes on Mac & Windows).
process.once('exit', () => daemon.shutdown())

export function shutdownOntologyEngine(): void {
  daemon.shutdown()
}

// ── In-memory Compiled Snapshot Cache (keyed by partitionKey) ──────────────────────────────────

interface PartitionCacheEntry {
  revision: number
  writeGen: number
  confidentialFp: string
  excludedFp: string
  compiled: CompiledOntologyResult
  payload: OntologyCompilePayload
}

const partitionCache = new Map<string, PartitionCacheEntry>()
/** Compiles and clears, in the order they started. A compile is built in pieces, so a later one can be done first. */
let turns = 0
/** Per partition, the turn of the newest compile sent to the engine or of the last clear. */
const newestTurn = new Map<string, number>()
let clearedAllTurn = 0

export { buildOntologyPayloadFromBrain } from './ontology-payload'
export type {
  OntologyAttributeReading,
  OntologyCompilePayload,
  OntologyEntityNode,
  OntologyKnowledgeEdge
} from './ontology-payload'

export function confidentialSetFingerprint(confidential?: ReadonlySet<string>): string {
  if (!confidential || confidential.size === 0) return 'none'
  const sorted = [...confidential].sort().join('\0')
  return createHash('sha256').update(sorted).digest('hex').slice(0, 16)
}

export function clearOntologyCache(partitionKey?: string): void {
  if (!partitionKey) {
    clearedAllTurn = ++turns
    partitionCache.clear()
    void daemon.call({ op: 'evict', partitionKey: '*' }).catch(() => undefined)
    return
  }
  newestTurn.set(partitionKey, ++turns)
  partitionCache.delete(partitionKey)
  void daemon.call({ op: 'evict', partitionKey }).catch(() => undefined)
}

export function getCachedCompiledOntology(partitionKey: string): CompiledOntologyResult | null {
  return partitionCache.get(partitionKey)?.compiled ?? null
}

// ── JS Parity Fallback (when Rust binary is absent in unit tests / stripped environments) ──────

const CORP_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'company',
  'sas',
  'sarl',
  'sa',
  'gmbh',
  'ag',
  'plc',
  'bv',
  'nv',
  'srl',
  'spa',
  'pty',
  'group',
  'holdings'
])

function stripCorpWordsJs(norm: string, stripCorp: boolean): string {
  const words = norm.split(/\s+/).filter(Boolean)
  if (stripCorp) {
    while (words.length > 1 && CORP_SUFFIXES.has(words[words.length - 1])) {
      words.pop()
    }
  }
  return words.join(' ')
}
const ANTISYMMETRIC = new Set([
  'has_component',
  'builds',
  'supersedes',
  'precedes',
  'covers',
  'works_at',
  'works-at',
  'owns',
  'belongs_to',
  'belongs-to',
  'has_deal',
  'has-deal',
  'reports_to',
  'reports-to'
])
const PROTECTED_KINDS = new Set(['timestamp', 'subject', 'meeting', 'date'])
const CONF_RANK: Record<string, number> = { EXTRACTED: 3, INFERRED: 2, AMBIGUOUS: 1 }

function normNameJs(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function tokenizeQueryJs(norm: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (tok: string): void => {
    if (tok.length >= 2 && !seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
    }
  }
  for (const part of norm.split(' ')) {
    if (!part) continue
    push(part)
    // For space-free CJK/Kana/Hangul runs, also emit 2-char overlapping bigrams so
    // queries like "田中健太のセキュリティ" match stored "田中健太" and "セキュリティ".
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{3,}/.test(part)) {
      const chars = Array.from(part)
      for (let i = 0; i + 1 < chars.length; i += 1) {
        push(chars[i]! + chars[i + 1]!)
      }
    }
  }
  return out
}

function parseIsoDaysJs(raw: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return null
  const ms = Date.parse(`${raw.slice(0, 10)}T00:00:00Z`)
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null
}

function trigramCosineJs(a: string, b: string): number {
  if (a === b) return 1
  const vec = (s: string): Map<string, number> => {
    const p = `  ${s}  `
    const m = new Map<string, number>()
    for (let i = 0; i + 3 <= p.length; i++) {
      const tri = p.slice(i, i + 3)
      m.set(tri, (m.get(tri) ?? 0) + 1)
    }
    return m
  }
  const va = vec(a)
  const vb = vec(b)
  let dot = 0
  let na = 0
  let nb = 0
  for (const [k, v] of va) {
    na += v * v
    const bv = vb.get(k)
    if (bv) dot += v * bv
  }
  for (const v of vb.values()) nb += v * v
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}

export function compileOntologyJsFallback(payload: OntologyCompilePayload): CompiledOntologyResult {
  const t0 = performance.now()
  const threshold = payload.threshold ?? DEFAULT_THRESHOLD
  const audit: OntologyAuditReport = {
    loopsRemoved: 0,
    mutualResolved: 0,
    misdatedRemoved: 0,
    duplicatesMerged: 0,
    danglingRemoved: 0,
    mergesApplied: 0,
    revisionsDerived: 0,
    contradictionsDetected: 0,
    precedesDerived: 0
  }

  const nodes = payload.nodes.map((n) => ({ ...n, aliases: [...n.aliases], meetings: [...n.meetings] }))
  const edges = payload.edges.map((e) => ({ ...e, meetings: [...e.meetings] }))
  const readings = payload.readings.map((r) => ({ ...r }))

  // 1. Same-type Union-Find canonicalization
  const parent = nodes.map((_, i) => i)
  const find = (x: number): number => {
    let cur = x
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]]
      cur = parent[cur]
    }
    return cur
  }
  const degree = new Map<string, number>()
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
  }
  const byKind = new Map<string, number[]>()
  for (let i = 0; i < nodes.length; i++) {
    if (!PROTECTED_KINDS.has(nodes[i].kind)) {
      const list = byKind.get(nodes[i].kind) ?? []
      list.push(i)
      byKind.set(nodes[i].kind, list)
    }
  }
  const normLabels = nodes.map((n) => normNameJs(n.label))
  const aliasSets = nodes.map((n, i) => new Set([normLabels[i], ...n.aliases.map(normNameJs)].filter(Boolean)))
  const clusterSim = new Map<number, number>()

  for (const [kind, idxs] of byKind) {
    const stripCorp = kind === 'account' || kind === 'organization'
    for (let a = 0; a < idxs.length; a++) {
      const i = idxs[a]
      for (let b = a + 1; b < idxs.length; b++) {
        const j = idxs[b]
        let sim = 0
        for (const al of aliasSets[i]) {
          if (aliasSets[j].has(al)) {
            sim = 1
            break
          }
        }
        if (sim === 0) {
          const la = stripCorpWordsJs(normLabels[i], stripCorp)
          const lb = stripCorpWordsJs(normLabels[j], stripCorp)
          if (stripCorp && la && la === lb) {
            sim = 1
          } else {
            const wa = new Set(la.split(/\s+/).filter(Boolean))
            const wb = new Set(lb.split(/\s+/).filter(Boolean))
            const subset =
              wa.size >= 2 && wb.size >= 2 && ([...wa].every((w) => wb.has(w)) || [...wb].every((w) => wa.has(w)))
            if (!subset) continue
            const s = trigramCosineJs(normLabels[i], normLabels[j])
            const ratio = Math.min(la.length, lb.length) / Math.max(1, Math.max(la.length, lb.length))
            if (s >= threshold || (ratio >= 0.72 && s >= 0.78)) sim = s
            else continue
          }
        }
        const ra = find(i)
        const rb = find(j)
        if (ra !== rb) parent[rb] = ra
        const root = find(i)
        clusterSim.set(root, Math.max(clusterSim.get(root) ?? 0, sim))
      }
    }
  }

  const clusters = new Map<number, number[]>()
  for (let i = 0; i < nodes.length; i++) {
    const r = find(i)
    const list = clusters.get(r) ?? []
    list.push(i)
    clusters.set(r, list)
  }

  const mergedNodes: OntologyEntityNode[] = []
  const merges: OntologyMergeRecord[] = []
  const aliasToCanonical: Record<string, string> = {}

  for (const [root, members] of clusters) {
    if (members.length === 1) {
      mergedNodes.push(nodes[members[0]])
      continue
    }
    members.sort((a, b) => {
      const na = nodes[a]
      const nb = nodes[b]
      if (nb.certified !== na.certified) return nb.certified ? 1 : -1
      const degDiff = (degree.get(nb.id) ?? 0) - (degree.get(na.id) ?? 0)
      if (degDiff !== 0) return degDiff
      if (nb.label.length !== na.label.length) return nb.label.length - na.label.length
      return na.id.localeCompare(nb.id)
    })
    const canon = nodes[members[0]]
    const dupIds: string[] = []
    const aliasSet = new Set(canon.aliases)
    const mtgSet = new Set(canon.meetings)
    for (const idx of members.slice(1)) {
      const dup = nodes[idx]
      dupIds.push(dup.id)
      aliasToCanonical[dup.id] = canon.id
      if (dup.label !== canon.label && !aliasSet.has(dup.label)) {
        aliasSet.add(dup.label)
        canon.aliases.push(dup.label)
      }
      for (const a of dup.aliases) {
        if (a !== canon.label && !aliasSet.has(a)) {
          aliasSet.add(a)
          canon.aliases.push(a)
        }
      }
      for (const m of dup.meetings) {
        if (!mtgSet.has(m)) {
          mtgSet.add(m)
          canon.meetings.push(m)
        }
      }
      canon.certified = canon.certified || dup.certified
    }
    merges.push({
      kind: canon.kind,
      canonicalId: canon.id,
      canonicalLabel: canon.label,
      duplicateIds: dupIds,
      similarity: Math.round((clusterSim.get(root) ?? 1) * 1000) / 1000
    })
    mergedNodes.push(canon)
  }
  audit.mergesApplied = merges.length

  const labelById = new Map(mergedNodes.map((n) => [n.id, n.label]))
  for (const e of edges) {
    if (aliasToCanonical[e.from]) e.from = aliasToCanonical[e.from]
    if (aliasToCanonical[e.to]) e.to = aliasToCanonical[e.to]
  }
  for (const r of readings) {
    if (aliasToCanonical[r.subjectId]) {
      r.subjectId = aliasToCanonical[r.subjectId]
      r.subjectLabel = labelById.get(r.subjectId) ?? r.subjectLabel
    }
  }

  // 2. Deterministic semantic edge derivation (`supersedes`, `contradicts`, `precedes`)
  const semanticEdges: OntologySemanticEdge[] = []
  const grouped = new Map<string, OntologyAttributeReading[]>()
  for (const r of readings) {
    if (r.unrealised || !r.attributeKey.trim() || !r.value.trim()) continue
    const k = `${r.attributeKey.trim().toLowerCase()}\0${r.subjectId}`
    const list = grouped.get(k) ?? []
    list.push(r)
    grouped.set(k, list)
  }
  for (const group of grouped.values()) {
    group.sort((a, b) => {
      const da = parseIsoDaysJs(a.date) ?? -1e12
      const db = parseIsoDaysJs(b.date) ?? -1e12
      if (da !== db) return da - db
      if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex
      return a.id.localeCompare(b.id)
    })
    const runs: OntologyAttributeReading[][] = []
    for (const item of group) {
      const prev = runs.at(-1)?.at(-1)
      if (prev && prev.value.trim().toLowerCase() === item.value.trim().toLowerCase()) {
        runs[runs.length - 1].push(item)
      } else {
        runs.push([item])
      }
    }
    for (let i = 0; i + 1 < runs.length; i++) {
      const replaced = runs[i]
      const later = runs[i + 1][0]
      const lastEarlier = replaced[replaced.length - 1]
      const sameMeeting =
        (lastEarlier.sourceFile !== '' && lastEarlier.sourceFile === later.sourceFile) ||
        (lastEarlier.orderIndex === later.orderIndex && lastEarlier.date !== '' && lastEarlier.date === later.date)
      const targets = sameMeeting ? [lastEarlier] : replaced
      for (const earlier of targets) {
        const role = sameMeeting ? 'contradicts' : 'supersedes'
        if (role === 'supersedes') audit.revisionsDerived += 1
        else audit.contradictionsDetected += 1
        semanticEdges.push({
          sourceId: sameMeeting ? earlier.id : later.id,
          targetId: sameMeeting ? later.id : earlier.id,
          role,
          subjectId: later.subjectId,
          subjectLabel: later.subjectLabel,
          attributeKey: later.attributeKey.trim().toLowerCase(),
          currentValue: later.value,
          previousValue: earlier.value,
          reason: sameMeeting
            ? `both state '${later.attributeKey}' for ${later.subjectLabel} in the same meeting: '${earlier.value}' vs '${later.value}'`
            : `both state '${later.attributeKey}' for ${later.subjectLabel}: '${later.value}' (${later.date}) replaced '${earlier.value}' (${earlier.date})`,
          sourceFiles: [...new Set([earlier.sourceFile, later.sourceFile].filter(Boolean))]
        })
      }
    }
  }

  const dated = mergedNodes
    .map((n) => ({ node: n, days: n.occurredOn ? parseIsoDaysJs(n.occurredOn) : null }))
    .filter((x): x is { node: OntologyEntityNode; days: number } => x.days !== null)
    .sort((a, b) => a.days - b.days || a.node.id.localeCompare(b.node.id))
  const totalPairs = (dated.length * (dated.length - 1)) / 2
  const emitPrecedes = (
    a: { node: OntologyEntityNode; days: number },
    b: { node: OntologyEntityNode; days: number }
  ) => {
    if (a.days >= b.days) return
    audit.precedesDerived += 1
    semanticEdges.push({
      sourceId: a.node.id,
      targetId: b.node.id,
      role: 'precedes',
      subjectId: a.node.id,
      subjectLabel: a.node.label,
      attributeKey: 'date',
      currentValue: b.node.label,
      previousValue: a.node.label,
      reason: `${a.node.occurredOn} is ${b.days - a.days} day(s) before ${b.node.occurredOn}`,
      sourceFiles: [...new Set([...a.node.meetings, ...b.node.meetings])]
    })
  }
  if (totalPairs <= 600) {
    for (let i = 0; i < dated.length; i++) {
      for (let j = i + 1; j < dated.length; j++) emitPrecedes(dated[i], dated[j])
    }
  } else {
    for (let i = 0; i + 1 < dated.length; i++) emitPrecedes(dated[i], dated[i + 1])
  }

  // 3. Structural graph audit
  const nodeDates = new Map(mergedNodes.map((n) => [n.id, n.occurredOn ? parseIsoDaysJs(n.occurredOn) : null]))
  const deduped = new Map<string, OntologyKnowledgeEdge>()
  for (const e of edges) {
    if (!e.from || !e.to || e.from === e.to) {
      audit.loopsRemoved += 1
      continue
    }
    if (!nodeDates.has(e.from) || !nodeDates.has(e.to)) {
      audit.danglingRemoved += 1
      continue
    }
    if (e.kind === 'precedes') {
      const d1 = nodeDates.get(e.from)
      const d2 = nodeDates.get(e.to)
      if (d1 !== null && d1 !== undefined && d2 !== null && d2 !== undefined && d1 >= d2) {
        audit.misdatedRemoved += 1
        continue
      }
    }
    const key = `${e.from}\0${e.to}\0${e.kind}`
    const prev = deduped.get(key)
    if (prev) {
      audit.duplicatesMerged += 1
      prev.weight += Math.max(1, e.weight)
      if ((CONF_RANK[e.confidence] ?? 0) > (CONF_RANK[prev.confidence] ?? 0)) prev.confidence = e.confidence
      prev.meetings = [...new Set([...prev.meetings, ...e.meetings])]
    } else {
      deduped.set(key, { ...e, weight: Math.max(1, e.weight) })
    }
  }
  const dropped = new Set<string>()
  for (const [key, fwd] of deduped) {
    if (dropped.has(key) || !ANTISYMMETRIC.has(fwd.kind)) continue
    const revKey = `${fwd.to}\0${fwd.from}\0${fwd.kind}`
    const bwd = deduped.get(revKey)
    if (!bwd || dropped.has(revKey)) continue
    audit.mutualResolved += 1
    const fwdRank = (CONF_RANK[fwd.confidence] ?? 0) * 10_000 + fwd.weight
    const bwdRank = (CONF_RANK[bwd.confidence] ?? 0) * 10_000 + bwd.weight
    dropped.add(bwdRank > fwdRank ? key : revKey)
  }
  const cleanEdges = [...deduped.entries()].filter(([k]) => !dropped.has(k)).map(([, v]) => v)

  return {
    ok: true,
    engine: 'js-fallback',
    revision: payload.revision,
    compileMs: Math.round((performance.now() - t0) * 100) / 100,
    nodes: mergedNodes,
    edges: cleanEdges,
    semanticEdges,
    merges,
    aliasToCanonical,
    audit,
    pathCount: cleanEdges.length + semanticEdges.length
  }
}

export function queryOntologyJsFallback(
  compiled: CompiledOntologyResult,
  query: string,
  maxPaths = 12
): OntologyQueryResult {
  const t0 = performance.now()
  const qNorm = ` ${normNameJs(query)} `
  const qTokens = [
    ...new Set(
      normNameJs(query)
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    )
  ]
  if (qTokens.length === 0) {
    return {
      ok: true,
      engine: 'js-fallback',
      coverage: 0,
      matchedTerms: [],
      missingTerms: [],
      matchedEntities: [],
      joinPaths: [],
      revisions: [],
      contradictions: [],
      timeline: [],
      knowledgePaths: [],
      noteBlock: '',
      queryMs: 0
    }
  }
  const matchedEntities: string[] = []
  const matchedSet = new Set<string>()
  const covered = new Set<string>()
  for (const n of compiled.nodes) {
    const names = [n.label, ...n.aliases].map(normNameJs)
    if (names.some((nm) => nm.length >= 3 && qNorm.includes(` ${nm} `))) {
      matchedEntities.push(n.id)
      matchedSet.add(n.id)
      for (const nm of names) {
        for (const w of nm.split(/\s+/)) if (qTokens.includes(w)) covered.add(w)
      }
    }
  }
  const revisions: string[] = []
  const contradictions: string[] = []
  for (const se of compiled.semanticEdges) {
    const hay = normNameJs(`${se.subjectLabel} ${se.attributeKey} ${se.reason}`)
    if (matchedSet.has(se.subjectId) || qTokens.some((t) => hay.includes(t))) {
      for (const t of qTokens) if (hay.includes(t)) covered.add(t)
      if (se.role === 'supersedes' && revisions.length < 4) {
        revisions.push(
          `${se.subjectLabel} [${se.attributeKey}]: '${se.currentValue}' rather than '${se.previousValue}' (${se.reason})`
        )
      } else if (se.role === 'contradicts' && contradictions.length < 4) {
        contradictions.push(
          `${se.subjectLabel} [${se.attributeKey}]: '${se.previousValue}' but also '${se.currentValue}' (${se.reason})`
        )
      }
    }
  }
  const labelById = new Map(compiled.nodes.map((n) => [n.id, n.label]))
  const knowledgePaths: string[] = []
  for (const e of compiled.edges) {
    if (knowledgePaths.length >= maxPaths) break
    if (matchedSet.has(e.from) || matchedSet.has(e.to)) {
      knowledgePaths.push(`${labelById.get(e.from) ?? e.from} --[${e.kind}]--> ${labelById.get(e.to) ?? e.to}`)
    }
  }
  const joinPaths = findJoinPathsJs(compiled.edges, matchedEntities, labelById)
  const matchedTerms = qTokens.filter((t) => covered.has(t))
  const missingTerms = qTokens.filter((t) => !covered.has(t))
  const sections: string[] = []
  if (revisions.length > 0) {
    sections.push(
      `Revised values (the first value is current; the second was stated earlier and is superseded):\n${revisions.map((l) => `- ${l}`).join('\n')}`
    )
  }
  if (contradictions.length > 0) {
    sections.push(
      `Unresolved contradictions (do not pick one silently; report both readings):\n${contradictions.map((l) => `- ${l}`).join('\n')}`
    )
  }
  if (joinPaths.length > 0) {
    sections.push(`Connected ontology paths:\n${joinPaths.map((l) => `- ${l}`).join('\n')}`)
  }
  if (knowledgePaths.length > 0) {
    sections.push(
      `Grounded relations (\`subject --[relation]--> object\`):\n${knowledgePaths
        .slice(0, 6)
        .map((l) => `- ${l}`)
        .join('\n')}`
    )
  }
  return {
    ok: true,
    engine: 'js-fallback',
    coverage: qTokens.length > 0 ? Math.round((matchedTerms.length / qTokens.length) * 1000) / 1000 : 0,
    matchedTerms,
    missingTerms,
    matchedEntities,
    joinPaths,
    revisions,
    contradictions,
    timeline: [],
    knowledgePaths,
    noteBlock: sections.join('\n\n'),
    queryMs: Math.round((performance.now() - t0) * 100) / 100
  }
}

// ── Public High-Level API (Rust primary + automatic JS parity fallback) ────────────────────────

export interface CompileOntologyOptions {
  extraRoots?: readonly string[]
  writeGen?: number
  confidential?: ReadonlySet<string>
  excludedIds?: ReadonlySet<string>
}

export interface QueryOntologyOptions {
  maxPaths?: number
  extraRoots?: readonly string[]
  expectedWriteGen?: number
  confidential?: ReadonlySet<string>
}

function normalizeCompileOptions(opts?: readonly string[] | CompileOntologyOptions): {
  extraRoots: readonly string[]
  writeGen: number
  confidential?: ReadonlySet<string>
  excludedIds?: ReadonlySet<string>
} {
  if (!opts) return { extraRoots: [], writeGen: 0 }
  if (Array.isArray(opts)) return { extraRoots: opts, writeGen: 0 }
  const o = opts as CompileOntologyOptions
  return {
    extraRoots: o.extraRoots ?? [],
    writeGen: o.writeGen ?? 0,
    confidential: o.confidential,
    excludedIds: o.excludedIds
  }
}

export async function compileBrainOntology(
  partitionKey: string,
  brain: BrainRead,
  options?: readonly string[] | CompileOntologyOptions
): Promise<CompiledOntologyResult> {
  const { extraRoots, writeGen, confidential, excludedIds } = normalizeCompileOptions(options)
  const revision = brain.index?.revision ?? 0
  const confidentialFp = confidentialSetFingerprint(confidential)
  const excludedFp = confidentialSetFingerprint(excludedIds)
  const cached = partitionCache.get(partitionKey)
  if (
    cached &&
    cached.revision === revision &&
    cached.writeGen === writeGen &&
    cached.confidentialFp === confidentialFp &&
    cached.excludedFp === excludedFp
  ) {
    return cached.compiled
  }
  const turn = ++turns
  const payload = await inSteps(ontologyPayloadSteps(brain, confidential, excludedIds))
  // Sending the payload, or compiling it here when the engine is absent, is one more long piece of work.
  await new Promise((resolve) => setImmediate(resolve))
  // A newer compile or a clear that came meanwhile stands, in the engine and here: this one answers its caller only.
  const overtaken = (): boolean => Math.max(newestTurn.get(partitionKey) ?? 0, clearedAllTurn) > turn
  if (overtaken()) return compileOntologyJsFallback(payload)
  newestTurn.set(partitionKey, turn)
  const rustResp = await daemon.call({ op: 'compile', partitionKey, payload }, extraRoots)
  const compiled: CompiledOntologyResult =
    rustResp && rustResp.ok === true
      ? (rustResp as unknown as CompiledOntologyResult)
      : compileOntologyJsFallback(payload)
  if (overtaken()) return compiled

  if (partitionCache.size >= MAX_CACHED_PARTITIONS && !partitionCache.has(partitionKey)) {
    const oldest = partitionCache.keys().next().value
    if (oldest !== undefined) {
      partitionCache.delete(oldest)
      void daemon.call({ op: 'evict', partitionKey: oldest }, extraRoots).catch(() => undefined)
    }
  }
  partitionCache.set(partitionKey, { revision, writeGen, confidentialFp, excludedFp, compiled, payload })
  return compiled
}

export async function queryBrainOntology(
  partitionKey: string,
  queryText: string,
  maxPathsOrOptions: number | QueryOntologyOptions = 12,
  extraRootsArg: readonly string[] = []
): Promise<OntologyQueryResult | null> {
  const opts: QueryOntologyOptions =
    typeof maxPathsOrOptions === 'number'
      ? { maxPaths: maxPathsOrOptions, extraRoots: extraRootsArg }
      : maxPathsOrOptions
  const maxPaths = Math.max(1, Math.min(64, Math.floor(opts.maxPaths ?? 12)))
  const extraRoots = opts.extraRoots ?? extraRootsArg

  const cached = partitionCache.get(partitionKey)
  if (!cached) return null
  if (opts.expectedWriteGen !== undefined && cached.writeGen !== opts.expectedWriteGen) {
    return null
  }
  if (opts.confidential !== undefined) {
    const expectedFp = confidentialSetFingerprint(opts.confidential)
    if (cached.confidentialFp !== expectedFp) {
      return null
    }
  }
  const rustResp = await daemon.call({ op: 'query', partitionKey, query: queryText, maxPaths }, extraRoots)
  if (rustResp && rustResp.ok === true) {
    return rustResp as unknown as OntologyQueryResult
  }
  // If daemon restarted and lost RAM state, re-hydrate with cached payload once
  if (rustResp && rustResp.ok === false && String(rustResp.error || '').includes('not compiled')) {
    const hydrated = await daemon.call(
      { op: 'query', partitionKey, query: queryText, maxPaths, payload: cached.payload },
      extraRoots
    )
    if (hydrated && hydrated.ok === true) return hydrated as unknown as OntologyQueryResult
  }
  return queryOntologyJsFallback(cached.compiled, queryText, maxPaths)
}

export async function exportBrainOntologyYaml(
  partitionKey: string,
  brain?: BrainRead,
  options?: readonly string[] | CompileOntologyOptions
): Promise<string | null> {
  const normalized = normalizeCompileOptions(options)
  if (brain) {
    const cachedBefore = partitionCache.get(partitionKey)
    const rev = brain.index?.revision ?? 0
    const fp = confidentialSetFingerprint(normalized.confidential)
    if (
      !cachedBefore ||
      cachedBefore.revision !== rev ||
      cachedBefore.writeGen !== normalized.writeGen ||
      cachedBefore.confidentialFp !== fp
    ) {
      await compileBrainOntology(partitionKey, brain, normalized)
    }
  }
  const cached = partitionCache.get(partitionKey)
  if (!cached) return null
  const rustResp = await daemon.call(
    { op: 'export_yaml', partitionKey, payload: cached.payload },
    normalized.extraRoots
  )
  if (rustResp && rustResp.ok === true && typeof rustResp.yaml === 'string') {
    return rustResp.yaml
  }
  // Minimal JS fallback YAML
  return formatFallbackOntologyYaml(cached.compiled)
}

/**
 * Project a compiled & audited ontology graph back onto Métis's exact `BrainGraph` display shape
 * (person / account / deal / sector nodes + audited knowledge edges) so Mantu Intelligence keeps
 * 100% of its existing visuals, GraphView, and ConnectionsView while benefiting from zero self-loops,
 * zero mutual contradictions, deduplicated weights, and enriched entity relationships.
 * Meeting nodes remain in the semantic ontology index for join-path queries but are never projected
 * onto the visual BrainGraph to preserve strict schema parity and visual density.
 */
export function projectCompiledBrainGraph(compiled: CompiledOntologyResult): BrainGraph {
  const visibleNodes: BrainGraph['nodes'] = []
  const visibleIds = new Set<string>()
  for (const n of compiled.nodes) {
    if (n.kind !== 'person' && n.kind !== 'account' && n.kind !== 'deal' && n.kind !== 'sector') {
      continue
    }
    visibleIds.add(n.id)
    visibleNodes.push({ id: n.id, type: n.kind, label: n.label })
  }
  const visibleEdges: BrainGraph['edges'] = []
  for (const e of compiled.edges) {
    if (!visibleIds.has(e.from) || !visibleIds.has(e.to)) continue
    const conf: Confidence =
      e.confidence === 'EXTRACTED' || e.confidence === 'INFERRED' || e.confidence === 'AMBIGUOUS'
        ? e.confidence
        : 'EXTRACTED'
    visibleEdges.push({
      from: e.from,
      to: e.to,
      rel: e.kind,
      confidence: conf
    })
  }
  return { nodes: visibleNodes, edges: visibleEdges }
}

// ── Hindsight Biomimetic Memory API (4-way RRF + Mental Models + Observations + Retain) ────────

function recallHindsightJsFallback(
  payload: OntologyCompilePayload,
  queryText: string,
  maxResults: number
): HindsightRecallResult {
  return runHindsightRecallJsFallback(payload, queryText, maxResults, normNameJs, tokenizeQueryJs)
}

export async function recallBrainHindsight(
  partitionKey: string,
  queryText: string,
  options: HindsightRecallOptions = {}
): Promise<HindsightRecallResult | null> {
  const cached = partitionCache.get(partitionKey)
  if (!cached) return null
  if (options.expectedWriteGen !== undefined && cached.writeGen !== options.expectedWriteGen) {
    return null
  }
  if (options.confidential !== undefined) {
    const expectedFp = confidentialSetFingerprint(options.confidential)
    if (cached.confidentialFp !== expectedFp) {
      return null
    }
  }
  const maxResults = Math.max(1, Math.min(24, Math.floor(options.maxResults ?? 10)))
  const referenceDate = options.referenceDate ?? new Date().toISOString().slice(0, 10)
  const extraRoots = options.extraRoots ?? []

  const rustResp = await daemon.call(
    { op: 'hindsight_recall', partitionKey, query: queryText, maxResults, referenceDate },
    extraRoots
  )
  if (rustResp && rustResp.ok === true) {
    return rustResp as unknown as HindsightRecallResult
  }
  if (rustResp && rustResp.ok === false && String(rustResp.error || '').includes('not compiled')) {
    const hydrated = await daemon.call(
      {
        op: 'hindsight_recall',
        partitionKey,
        query: queryText,
        maxResults,
        referenceDate,
        payload: cached.payload
      },
      extraRoots
    )
    if (hydrated && hydrated.ok === true) return hydrated as unknown as HindsightRecallResult
  }
  return recallHindsightJsFallback(cached.payload, queryText, maxResults)
}

export async function getBrainMentalModels(
  partitionKey: string,
  options: {
    limit?: number
    extraRoots?: readonly string[]
    expectedWriteGen?: number
    confidential?: ReadonlySet<string>
  } = {}
): Promise<HindsightMentalModelsResult | null> {
  const cached = partitionCache.get(partitionKey)
  if (!cached) return null
  if (options.expectedWriteGen !== undefined && cached.writeGen !== options.expectedWriteGen) {
    return null
  }
  if (options.confidential !== undefined) {
    const expectedFp = confidentialSetFingerprint(options.confidential)
    if (cached.confidentialFp !== expectedFp) {
      return null
    }
  }
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 12)))
  const extraRoots = options.extraRoots ?? []
  const rustResp = await daemon.call({ op: 'hindsight_mental_models', partitionKey, limit }, extraRoots)
  if (rustResp && rustResp.ok === true) {
    return rustResp as unknown as HindsightMentalModelsResult
  }
  const models: HindsightMentalModel[] = cached.payload.nodes
    .filter((n) => n.kind === 'person' || n.kind === 'account' || n.kind === 'deal')
    .slice(0, limit)
    .map((n) => ({
      id: `u:mm:${n.id}`,
      subjectId: n.id,
      subjectLabel: n.label,
      subjectKind: n.kind,
      text: `Mental Model [${n.label} | ${n.kind}]: ${n.description || n.label}`,
      date: n.occurredOn ?? '',
      proofCount: Math.max(1, n.meetings.length),
      sourceFiles: n.meetings.slice(0, 6)
    }))
  return {
    ok: true,
    engine: 'js-fallback',
    count: models.length,
    totalUnits: cached.payload.nodes.length + cached.payload.readings.length,
    buildMs: 0,
    mentalModels: models
  }
}

export async function retainBrainHindsightFact(
  partitionKey: string,
  fact: HindsightRetainFact,
  extraRoots: readonly string[] = []
): Promise<{ ok: boolean; totalUnits?: number }> {
  const cached = partitionCache.get(partitionKey)
  if (!cached || !fact.text.trim()) return { ok: false }
  const cleanText = redactSecrets(fact.text.trim())
  const date = fact.date ?? new Date().toISOString().slice(0, 10)
  const sourceFile = fact.sourceFile ?? ''
  const mirrorId = `retained:${fact.subjectId}:${fact.attributeKey}:${date}:${cached.payload.readings.length}`
  const alreadyMirrored = cached.payload.readings.some(
    (r) =>
      r.subjectId === fact.subjectId && r.attributeKey === fact.attributeKey && r.value === cleanText && r.date === date
  )
  // Mirror into cached.payload.readings so daemon restarts, re-hydration, and JS fallback never lose retained facts.
  if (!alreadyMirrored) {
    cached.payload.readings.push({
      id: mirrorId,
      subjectId: fact.subjectId,
      subjectLabel: fact.subjectLabel,
      attributeKey: fact.attributeKey,
      value: cleanText,
      quote: cleanText,
      date,
      orderIndex: cached.payload.readings.length + 1,
      sourceFile,
      unrealised: false,
      certified: false
    })
  }
  const rustResp = await daemon.call(
    {
      op: 'hindsight_retain',
      partitionKey,
      network: fact.network ?? 'experience',
      subjectId: fact.subjectId,
      subjectLabel: fact.subjectLabel,
      attributeKey: fact.attributeKey,
      text: cleanText,
      date,
      sourceFile
    },
    extraRoots
  )
  if (rustResp && rustResp.ok === true) {
    return { ok: true, totalUnits: typeof rustResp.totalUnits === 'number' ? rustResp.totalUnits : undefined }
  }
  // Rust daemon unavailable: fact is still retained in cached.payload.readings for JS fallback & next hydration.
  return { ok: true, totalUnits: cached.payload.nodes.length + cached.payload.readings.length }
}
