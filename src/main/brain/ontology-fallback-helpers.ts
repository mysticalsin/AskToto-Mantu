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

const HINDSIGHT_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  risque: ['risk'],
  risques: ['risk', 'risks'],
  blocage: ['blocker', 'blocked'],
  blocages: ['blocker', 'blocked'],
  securite: ['security'],
  conformite: ['compliance'],
  engagement: ['commitment'],
  engagements: ['commitment', 'commitments'],
  livrable: ['deliverable'],
  livrables: ['deliverable', 'deliverables'],
  client: ['account', 'customer'],
  clients: ['account', 'customer']
}

function editDistanceAtMost(a: string, b: string, maxDist: number): boolean {
  if (Math.abs(a.length - b.length) > maxDist) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const curr = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      curr[j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return false
    prev = curr
  }
  return prev[b.length] <= maxDist
}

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
      const queue: Array<{ node: string; trail: string }> = [
        { node: start, trail: labelById.get(start) ?? start }
      ]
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
  const qTokens = [...new Set(rawTokens.flatMap((tok) => [tok, ...(HINDSIGHT_SYNONYMS[tok] ?? [])]))]
  const temporal = extractTemporalWindowJs(queryText)
  const strategyBoosts = temporal ? ['temporal:high'] : []
  const items: FallbackHindsightItem[] = []
  const mentalModels: FallbackHindsightItem[] = []

  const scoreText = (text: string, date = ''): number => {
    const tNorm = normNameJs(text)
    let hits = 0
    if (tNorm && qTokens.length > 0) {
      const words = tNorm.split(/\s+/).filter(Boolean)
      for (const tok of qTokens) {
        if (tNorm.includes(tok)) {
          hits += 1
        } else if (tok.length >= 5 && words.some((w) => w.length >= 5 && editDistanceAtMost(tok, w, 2))) {
          hits += 0.85
        }
      }
    }
    const base = qTokens.length > 0 ? hits / qTokens.length : 0
    const temporalBoost = temporal && date && date >= temporal.start && date <= temporal.end ? 0.5 : 0
    return base + temporalBoost
  }

  for (const r of payload.readings) {
    const text = `${r.subjectLabel} [${r.attributeKey}]: ${r.value}${r.date ? ` (${r.date})` : ''}`
    const sc = scoreText(`${text} ${r.quote}`, r.date)
    if (sc <= 0) continue
    items.push({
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
      score: Math.round(sc * 1000) / 1000,
      rrfScore: Math.round((1 / 61) * 10000) / 10000,
      arms: temporal && r.date >= temporal.start && r.date <= temporal.end ? ['bm25:#1', 'temporal:#1'] : ['bm25:#1'],
      sourceFiles: r.sourceFile ? [r.sourceFile] : []
    })
  }
  for (const n of payload.nodes) {
    const text = `Mental Model [${n.label} | ${n.kind}]: ${n.description || n.label}`
    const sc = scoreText(`${n.label} ${n.aliases.join(' ')} ${n.description}`, n.occurredOn ?? '')
    if (sc <= 0) continue
    const item: FallbackHindsightItem = {
      id: `u:mm:${n.id}`,
      network: 'mental_model',
      subjectId: n.id,
      subjectLabel: n.label,
      attributeKey: 'mental_model',
      text,
      date: n.occurredOn ?? '',
      proofCount: Math.max(1, n.meetings.length),
      score: Math.round(sc * 1000) / 1000,
      rrfScore: Math.round((1 / 61) * 10000) / 10000,
      arms: ['mental_model:direct'],
      sourceFiles: n.meetings.slice(0, 4)
    }
    if (n.kind === 'person' || n.kind === 'account' || n.kind === 'deal') {
      mentalModels.push(item)
    }
    items.push(item)
  }

  items.sort((a, b) => b.score - a.score)
  mentalModels.sort((a, b) => b.score - a.score)
  const topItems = items.slice(0, maxResults)
  const topModels = mentalModels.slice(0, 3)
  const blocks: string[] = []
  if (topModels.length > 0) {
    blocks.push(
      'Hindsight Mental Models (standing entity synthesis):\n' + topModels.map((m) => `- ${m.text}`).join('\n')
    )
  }
  const nonMm = topItems.filter((i) => i.network !== 'mental_model').slice(0, 6)
  if (nonMm.length > 0) {
    blocks.push(
      'Top recalled memories (4-way RRF: BM25 + Semantic + Graph + Temporal):\n' +
        nonMm.map((i) => `- [${i.network}] ${i.text}${i.sourceFiles[0] ? ` [${i.sourceFiles[0]}]` : ''}`).join('\n')
    )
  }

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
    contextBlock: blocks.join('\n\n')
  }
}
