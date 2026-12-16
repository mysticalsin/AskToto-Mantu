/**
 * Pure TypeScript fallback helpers for Mantu Intelligence's ontology & Hindsight memory engine.
 * Keeps `ontology-engine.ts` within its FF-04 line budget while maintaining Rust + TS parity on
 * hosts where the optional native Rust binary is not built (e.g. Linux / Windows CI).
 * Structural types are declared locally to avoid a circular import with `ontology-engine.ts` (FF-02).
 */

interface FallbackEntityNode {
  id: string
  kind: string
  label: string
  aliases: string[]
  description: string
  occurredOn?: string
  meetings: string[]
}

interface FallbackKnowledgeEdge {
  from: string
  to: string
  kind: string
}

interface FallbackReading {
  id: string
  subjectId: string
  subjectLabel: string
  attributeKey: string
  value: string
  date: string
  sourceFile: string
  quote: string
}

interface FallbackCompilePayload {
  nodes: FallbackEntityNode[]
  readings: FallbackReading[]
}

interface FallbackCompiledSummary {
  revision: number
  nodes: readonly Pick<FallbackEntityNode, 'id' | 'kind' | 'label'>[]
  edges: readonly unknown[]
  semanticEdges: readonly unknown[]
}

export interface FallbackHindsightItem {
  id: string
  network: 'world' | 'experience' | 'observation' | 'mental_model'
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

export interface FallbackHindsightResult {
  ok: boolean
  engine: 'rust-hindsight-engine' | 'js-fallback'
  recallMs: number
  totalUnits: number
  temporalWindow: string | null
  strategyBoosts: string[]
  items: FallbackHindsightItem[]
  mentalModels: FallbackHindsightItem[]
  observations: FallbackHindsightItem[]
  causalChains: string[]
  joinPaths: string[]
  contextBlock: string
}

import {
  buildTwoTierRecallBlock,
  fuseTwoPassRrf,
  scoreRecallBatch,
  type TwoTierRecallEntry
} from './recall-ranking'

function extractTemporalWindowJs(queryText: string): { label: string; start: string; end: string } | null {
  const qMatch = /\bQ([1-4])\s+(20\d{2})\b/i.exec(queryText)
  if (qMatch) {
    const q = Number(qMatch[1])
    const year = qMatch[2]
    const startMonth = String((q - 1) * 3 + 1).padStart(2, '0')
    const endMonth = String(q * 3).padStart(2, '0')
    return { label: `Q${q} ${year}`, start: `${year}-${startMonth}-01`, end: `${year}-${endMonth}-31` }
  }
  const ymMatch = /\b(20\d{2})-(\d{2})\b/.exec(queryText)
  if (ymMatch) {
    return {
      label: `${ymMatch[1]}-${ymMatch[2]}`,
      start: `${ymMatch[1]}-${ymMatch[2]}-01`,
      end: `${ymMatch[1]}-${ymMatch[2]}-31`
    }
  }
  return null
}

export function findJoinPathsJs(
  edges: readonly FallbackKnowledgeEdge[],
  matchedEntities: readonly string[],
  labelById: ReadonlyMap<string, string>
): string[] {
  if (matchedEntities.length < 2) return []
  const adj = new Map<string, Array<{ next: string; kind: string; reverse: boolean }>>()
  const pushAdj = (u: string, v: string, kind: string, reverse: boolean): void => {
    const list = adj.get(u)
    if (list) list.push({ next: v, kind, reverse })
    else adj.set(u, [{ next: v, kind, reverse }])
  }
  for (const e of edges) {
    pushAdj(e.from, e.to, e.kind, false)
    pushAdj(e.to, e.from, e.kind, true)
  }
  const joinPaths: string[] = []
  for (let i = 0; i < matchedEntities.length && joinPaths.length < 6; i++) {
    for (let j = i + 1; j < matchedEntities.length && joinPaths.length < 6; j++) {
      const start = matchedEntities[i]
      const goal = matchedEntities[j]
      const queue: Array<{ node: string; trail: string }> = [{ node: start, trail: labelById.get(start) ?? start }]
      const visited = new Set<string>([start])
      let depth = 0
      let found: string | null = null
      while (queue.length > 0 && depth < 4 && !found) {
        const levelSize = queue.length
        for (let k = 0; k < levelSize; k++) {
          const cur = queue.shift()!
          for (const step of adj.get(cur.node) ?? []) {
            if (visited.has(step.next)) continue
            const nextLabel = labelById.get(step.next) ?? step.next
            const arrow = step.reverse ? `<--[${step.kind}]--` : `--[${step.kind}]-->`
            const nextTrail = `${cur.trail} ${arrow} ${nextLabel}`
            if (step.next === goal) {
              found = nextTrail
              break
            }
            visited.add(step.next)
            queue.push({ node: step.next, trail: nextTrail })
          }
          if (found) break
        }
        depth += 1
      }
      if (found) joinPaths.push(found)
    }
  }
  return joinPaths
}

export function formatFallbackOntologyYaml(c: FallbackCompiledSummary): string {
  const conceptLines =
    c.nodes.length > 0
      ? [
          'concepts:',
          ...c.nodes.map(
            (n) =>
              `  - id: ${JSON.stringify(n.id)}\n    kind: ${JSON.stringify(n.kind)}\n    label: ${JSON.stringify(n.label)}`
          )
        ]
      : []
  return (
    [
      'ossie_version: "1.0"',
      'model: "mantu-intelligence-ontology"',
      `revision: ${c.revision}`,
      `concepts_count: ${c.nodes.length}`,
      `relationships_count: ${c.edges.length}`,
      `semantic_edges_count: ${c.semanticEdges.length}`,
      ...conceptLines
    ].join('\n') + '\n'
  )
}

export function runHindsightRecallJsFallback(
  payload: FallbackCompilePayload,
  queryText: string,
  maxResults: number,
  normNameJs: (s: string) => string,
  tokenizeQueryJs: (qNorm: string) => string[]
): FallbackHindsightResult {
  const t0 = performance.now()
  const qNorm = normNameJs(queryText)
  const rawTokens = tokenizeQueryJs(qNorm)
  const temporal = extractTemporalWindowJs(queryText)
  const strategyBoosts = temporal ? ['temporal:high'] : []
  type ScoredCandidate = FallbackHindsightItem & { coverageBucket: number; subjectHit: boolean }
  const scoredItems: ScoredCandidate[] = []
  const scoredModels: ScoredCandidate[] = []

  const nowMs = Date.now()
  const readingTexts = payload.readings.map(
    (r) => `${r.subjectLabel} [${r.attributeKey}]: ${r.value}${r.date ? ` (${r.date})` : ''}`
  )
  const readingScores = scoreRecallBatch(
    payload.readings.map((r, i) => ({
      textNorm: normNameJs(`${readingTexts[i]} ${r.quote}`),
      subjectNorm: normNameJs(r.subjectLabel),
      date: r.date
    })),
    rawTokens,
    { temporalWindow: temporal, nowMs }
  )
  for (let i = 0; i < payload.readings.length; i++) {
    const r = payload.readings[i]!
    const text = readingTexts[i]!
    const ranked = readingScores[i]!
    if (ranked.score <= 0) continue
    const arms = ['bm25:#1']
    if (ranked.subjectHit) arms.push('subject:boost')
    if (ranked.temporalHit) arms.push('temporal:#1')
    scoredItems.push({
      id: r.id,
      network:
        r.attributeKey === 'commitment' || r.attributeKey === 'risk' || r.attributeKey === 'win_reason'
          ? 'experience'
          : 'world',
      subjectId: r.subjectId,
      subjectLabel: r.subjectLabel,
      attributeKey: r.attributeKey,
      text,
      date: r.date,
      proofCount: 1,
      score: ranked.score,
      rrfScore: 0,
      arms,
      sourceFiles: r.sourceFile ? [r.sourceFile] : [],
      coverageBucket: ranked.coverageBucket,
      subjectHit: ranked.subjectHit
    })
  }
  const nodeScores = scoreRecallBatch(
    payload.nodes.map((n) => ({
      textNorm: normNameJs(`${n.label} ${n.aliases.join(' ')} ${n.description}`),
      subjectNorm: normNameJs(`${n.label} ${n.aliases.join(' ')}`),
      date: n.occurredOn ?? ''
    })),
    rawTokens,
    { temporalWindow: temporal, nowMs }
  )
  for (let i = 0; i < payload.nodes.length; i++) {
    const n = payload.nodes[i]!
    const text = `Mental Model (${n.label}, ${n.kind}): ${n.description || n.label}`
    const ranked = nodeScores[i]!
    if (ranked.score <= 0) continue
    const item: ScoredCandidate = {
      id: `u:mm:${n.id}`,
      network: 'mental_model',
      subjectId: n.id,
      subjectLabel: n.label,
      attributeKey: 'mental_model',
      text,
      date: n.occurredOn ?? '',
      proofCount: Math.max(1, n.meetings.length),
      score: ranked.score,
      rrfScore: 0,
      arms: ranked.subjectHit ? ['mental_model:direct', 'subject:boost'] : ['mental_model:direct'],
      sourceFiles: n.meetings.slice(0, 4),
      coverageBucket: ranked.coverageBucket,
      subjectHit: ranked.subjectHit
    }
    if (n.kind === 'person' || n.kind === 'account' || n.kind === 'deal') {
      scoredModels.push(item)
    }
    scoredItems.push(item)
  }

  const stripMeta = ({ coverageBucket: _cb, subjectHit: _sh, ...rest }: ScoredCandidate): FallbackHindsightItem => rest
  const topItems = fuseTwoPassRrf(scoredItems).slice(0, maxResults).map(stripMeta)
  const topModels = fuseTwoPassRrf(scoredModels).slice(0, 3).map(stripMeta)

  const twoTierEntries: TwoTierRecallEntry[] = [
    ...topModels.map((m) => ({
      id: m.id,
      tier: 'summary' as const,
      line: m.text,
      sourceFiles: m.sourceFiles,
      date: m.date
    })),
    ...topItems
      .filter((i) => i.network !== 'mental_model')
      .map((i) => ({
        id: i.id,
        tier: 'original' as const,
        line: `[${i.network}] ${i.text}${i.sourceFiles[0] ? ` [${i.sourceFiles[0]}]` : ''}`,
        sourceFiles: i.sourceFiles,
        date: i.date
      }))
  ]
  const shaped = buildTwoTierRecallBlock(twoTierEntries, { maxChars: 2200, maxOriginals: 6, maxSummaries: 3 })

  return {
    ok: true,
    engine: 'js-fallback',
    recallMs: Math.round((performance.now() - t0) * 100) / 100,
    totalUnits: payload.nodes.length + payload.readings.length,
    temporalWindow: temporal?.label ?? null,
    strategyBoosts,
    items: topItems,
    mentalModels: topModels,
    observations: [],
    causalChains: [],
    joinPaths: [],
    contextBlock: shaped.block
  }
}
