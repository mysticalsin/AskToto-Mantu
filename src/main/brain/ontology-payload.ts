/**
 * The brain as the Auto-Ontology engine reads it: confidential records left out, every string redacted.
 */
import { RENDERABLE_PROVENANCE_STATES, type BrainRead, type Confidence } from '@shared/brain'
import { redactSecrets } from '@shared/redact'
import { excludeConfidentialFromEntity } from './context-retention'
import { allAtOnce, type Steps } from './in-steps'
import { createOntologyIdTracker } from './ontology-graph-ids'

export const DEFAULT_THRESHOLD = 0.9

export interface OntologyEntityNode {
  id: string
  kind: 'person' | 'account' | 'deal' | 'meeting' | 'topic' | string
  label: string
  aliases: string[]
  description: string
  certified: boolean
  occurredOn?: string
  meetings: string[]
}

export interface OntologyKnowledgeEdge {
  from: string
  to: string
  kind: string
  confidence: Confidence | string
  weight: number
  meetings: string[]
  reason?: string
}

export interface OntologyAttributeReading {
  id: string
  subjectId: string
  subjectLabel: string
  attributeKey: string
  value: string
  date: string
  orderIndex: number
  sourceFile: string
  quote: string
  unrealised: boolean
  certified: boolean
}

export interface OntologyCompilePayload {
  revision: number
  threshold?: number
  nodes: OntologyEntityNode[]
  edges: OntologyKnowledgeEdge[]
  readings: OntologyAttributeReading[]
}

type Clean = (raw: unknown) => string

/** The same names, file names and dates come back thousands of times, so each text is redacted once per payload.
 *  The memory lives for one build only. */
function cleanOnce(): Clean {
  const seen = new Map<string, string>()
  return (raw) => {
    if (typeof raw !== 'string') return ''
    let out = seen.get(raw)
    if (out === undefined) {
      out = redactSecrets(raw).replace(/\s+/g, ' ').trim()
      seen.set(raw, out)
    }
    return out
  }
}

function formatProvenantVal(val: unknown, clean: Clean): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return clean(String(val))
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if (typeof obj.value === 'number' && typeof obj.currency === 'string') {
      return `${obj.value} ${obj.currency}`
    }
    if (typeof obj.signal === 'string') return obj.signal
  }
  return ''
}

export function buildOntologyPayloadFromBrain(
  brain: BrainRead,
  confidential?: ReadonlySet<string>,
  excludedIds?: ReadonlySet<string>
): OntologyCompilePayload {
  return allAtOnce(ontologyPayloadSteps(brain, confidential, excludedIds))
}

/** The same build with a pause after each record, for `inSteps`: a large brain must not hold the main process. */
export function* ontologyPayloadSteps(
  brain: BrainRead,
  confidential?: ReadonlySet<string>,
  excludedIds?: ReadonlySet<string>
): Steps<OntologyCompilePayload> {
  const clean = cleanOnce()
  const conf = confidential ?? new Set<string>()
  const nodes: OntologyEntityNode[] = []
  const nodeIds = new Set<string>()
  const edges: OntologyKnowledgeEdge[] = []
  const readings: OntologyAttributeReading[] = []
  let readingSeq = 0

  const addNode = (n: OntologyEntityNode): void => {
    if (!n.id || nodeIds.has(n.id)) return
    nodeIds.add(n.id)
    nodes.push(n)
  }

  const pushProvenantReadings = (
    subjectId: string,
    subjectLabel: string,
    attributeKey: string,
    sidecar:
      | {
          value?: unknown
          state?: string
          source_file?: string
          date?: string
          quote?: string
          superseded?: Array<{ value?: unknown; source_file?: string; date?: string; quote?: string }>
        }
      | undefined,
    requireRenderableForCurrent = false
  ): void => {
    if (!sidecar) return
    const state = sidecar.state ?? 'extracted'
    const certified = RENDERABLE_PROVENANCE_STATES.has(state as 'verified' | 'pinned' | 'edited')
    if (Array.isArray(sidecar.superseded)) {
      for (const prev of sidecar.superseded) {
        const srcFile = clean(prev.source_file)
        if (srcFile && conf.has(srcFile)) continue
        const pv = formatProvenantVal(prev.value, clean)
        if (!pv) continue
        readings.push({
          id: `r-${subjectId}-${attributeKey}-${readingSeq++}`,
          subjectId,
          subjectLabel,
          attributeKey,
          value: pv,
          date: clean(prev.date),
          orderIndex: readingSeq,
          sourceFile: srcFile,
          quote: clean(prev.quote),
          unrealised: false,
          certified: false
        })
      }
    }
    const curFile = clean(sidecar.source_file)
    if (curFile && conf.has(curFile)) return
    const curVal = formatProvenantVal(sidecar.value, clean)
    if (curVal) {
      readings.push({
        id: `r-${subjectId}-${attributeKey}-${readingSeq++}`,
        subjectId,
        subjectLabel,
        attributeKey,
        value: curVal,
        date: clean(sidecar.date),
        orderIndex: readingSeq,
        sourceFile: curFile,
        quote: clean(sidecar.quote),
        unrealised: requireRenderableForCurrent && !certified,
        certified
      })
    }
  }

  // Track entity IDs excluded as confidential or externally excluded, and normalize IDs to `<kind>:<slug>`.
  const { canonicalEntityId, markExcluded, isConfidentialGraphId, resolveGraphNode, resolveGraphEdge } =
    createOntologyIdTracker(conf, clean, excludedIds)

  // 1. People (D3 confidential-filtered before entering the ontology)
  for (const rawP of brain.people ?? []) {
    yield
    const p = excludeConfidentialFromEntity(rawP, conf)
    if (!p) {
      markExcluded('person', rawP.id || rawP.name)
      continue
    }
    const id = canonicalEntityId('person', p.id || p.name)
    if (!id || isConfidentialGraphId(id)) {
      if (id) markExcluded('person', id)
      continue
    }
    const label = clean(p.name) || id
    const certified =
      RENDERABLE_PROVENANCE_STATES.has((p.role_provenance?.state ?? '') as 'verified' | 'pinned' | 'edited') ||
      RENDERABLE_PROVENANCE_STATES.has((p.org_provenance?.state ?? '') as 'verified' | 'pinned' | 'edited')
    addNode({
      id,
      kind: 'person',
      label,
      aliases: (p.aliases ?? []).map(clean).filter(Boolean),
      description: [clean(p.role), clean(p.account)].filter(Boolean).join(' at '),
      certified,
      meetings: (p.meetings ?? []).map((m) => clean(m.file || m.title)).filter(Boolean)
    })
    pushProvenantReadings(id, label, 'role', p.role_provenance)
    pushProvenantReadings(id, label, 'account', p.org_provenance)
    for (const c of p.commitments ?? []) {
      if (c.status === 'rejected') continue
      const src = clean(c.meeting)
      if (src && conf.has(src)) continue
      const text = clean(c.text)
      if (!text) continue
      const by = clean(c.by) || label
      const due = clean(c.due_hint)
      readings.push({
        id: `r-${id}-commit-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: 'commitment',
        value: `${by} owes: ${text}${due ? ` (due ${due})` : ''}${c.status === 'kept' ? ' [kept]' : c.status === 'broken' ? ' [broken]' : ''}`,
        date: clean(c.date) || src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: text,
        unrealised: true,
        certified: true
      })
    }
    for (const st of p.stance_trail ?? []) {
      const src = clean(st.meeting)
      if (src && conf.has(src)) continue
      const stmt = clean(st.statement)
      if (!stmt) continue
      readings.push({
        id: `r-${id}-stance-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: clean(st.kind) === 'risk' || clean(st.kind) === 'objection' ? 'risk' : 'stance',
        value: stmt,
        date: src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: stmt,
        unrealised: true,
        certified: true
      })
    }
    const accId = p.account ? canonicalEntityId('account', p.account) : ''
    if (accId) {
      edges.push({
        from: id,
        to: accId,
        kind: 'works-at',
        confidence: 'EXTRACTED',
        weight: Math.max(1, p.meetings?.length ?? 1),
        meetings: (p.meetings ?? []).map((m) => clean(m.file)).filter(Boolean)
      })
    }
  }

  // 2. Accounts (D3 confidential-filtered)
  for (const rawA of brain.accounts ?? []) {
    yield
    const a = excludeConfidentialFromEntity(rawA, conf)
    if (!a) {
      markExcluded('account', rawA.id || rawA.name)
      continue
    }
    const id = canonicalEntityId('account', a.id || a.name)
    if (!id || isConfidentialGraphId(id)) {
      if (id) markExcluded('account', id)
      continue
    }
    const label = clean(a.name) || id
    const certified = RENDERABLE_PROVENANCE_STATES.has(
      (a.sector_provenance?.state ?? '') as 'verified' | 'pinned' | 'edited'
    )
    addNode({
      id,
      kind: 'account',
      label,
      aliases: (a.aliases ?? []).map(clean).filter(Boolean),
      description: a.sector && a.sector !== 'other' ? clean(a.sector) : '',
      certified,
      meetings: (a.meetings ?? []).map((m) => clean(m.file || m.title)).filter(Boolean)
    })
    pushProvenantReadings(id, label, 'sector', a.sector_provenance)
    for (const wr of a.win_reasons ?? []) {
      const src = clean(wr.meeting)
      if (src && conf.has(src)) continue
      const stmt = clean(wr.statement)
      if (!stmt) continue
      readings.push({
        id: `r-${id}-win-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: 'win_reason',
        value: stmt,
        date: src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: clean(wr.quote) || stmt,
        unrealised: true,
        certified: true
      })
    }
    for (const lr of a.loss_reasons ?? []) {
      const src = clean(lr.meeting)
      if (src && conf.has(src)) continue
      const stmt = clean(lr.statement)
      if (!stmt) continue
      readings.push({
        id: `r-${id}-loss-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: 'risk',
        value: stmt,
        date: src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: clean(lr.quote) || stmt,
        unrealised: true,
        certified: true
      })
    }
    for (const dealSlug of a.deals ?? []) {
      const d = canonicalEntityId('deal', dealSlug)
      if (d) {
        edges.push({
          from: id,
          to: d,
          kind: 'has-deal',
          confidence: 'EXTRACTED',
          weight: 1,
          meetings: (a.meetings ?? []).map((m) => clean(m.file)).filter(Boolean)
        })
      }
    }
  }

  // 3. Deals (D3 confidential-filtered)
  for (const rawD of brain.deals ?? []) {
    yield
    const d = excludeConfidentialFromEntity(rawD, conf)
    if (!d) {
      markExcluded('deal', rawD.id || rawD.name)
      continue
    }
    const id = canonicalEntityId('deal', d.id || d.name)
    if (!id || isConfidentialGraphId(id)) {
      if (id) markExcluded('deal', id)
      continue
    }
    const label = clean(d.name) || id
    const certified =
      RENDERABLE_PROVENANCE_STATES.has((d.stage_provenance?.state ?? '') as 'verified' | 'pinned' | 'edited') ||
      RENDERABLE_PROVENANCE_STATES.has((d.amount?.state ?? '') as 'verified' | 'pinned' | 'edited')
    addNode({
      id,
      kind: 'deal',
      label,
      aliases: (d.aliases ?? []).map(clean).filter(Boolean),
      description: [clean(d.stage), clean(d.outcome)].filter(Boolean).join(', '),
      certified,
      meetings: (d.meetings ?? []).map((m) => clean(m.file || m.title)).filter(Boolean)
    })
    pushProvenantReadings(id, label, 'stage', d.stage_provenance)
    pushProvenantReadings(id, label, 'win_likelihood_band', d.win_likelihood_band_provenance)
    pushProvenantReadings(id, label, 'velocity', d.velocity_provenance)
    // MI-4 invariant: unverified extracted deal amount/close_date are marked unrealised
    pushProvenantReadings(id, label, 'amount', d.amount, true)
    pushProvenantReadings(id, label, 'close_date', d.close_date, true)
    for (const c of d.commitments ?? []) {
      if (c.status === 'rejected') continue
      const src = clean(c.meeting)
      if (src && conf.has(src)) continue
      const text = clean(c.text)
      if (!text) continue
      const by = clean(c.by) || label
      const due = clean(c.due_hint)
      readings.push({
        id: `r-${id}-commit-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: 'commitment',
        value: `${by} owes: ${text}${due ? ` (due ${due})` : ''}${c.status === 'kept' ? ' [kept]' : c.status === 'broken' ? ' [broken]' : ''}`,
        date: clean(c.date) || src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: text,
        unrealised: true,
        certified: true
      })
    }
    for (const sig of d.signals ?? []) {
      const src = clean(sig.meeting)
      if (src && conf.has(src)) continue
      const stmt = clean(sig.statement)
      if (!stmt) continue
      const kind = clean(sig.kind).toLowerCase()
      const attrKey =
        kind.includes('risk') || kind.includes('objection') || kind.includes('blocker') || kind.includes('loss')
          ? 'risk'
          : kind.includes('win') || kind.includes('positive') || kind.includes('buying')
            ? 'win_reason'
            : 'decision'
      readings.push({
        id: `r-${id}-sig-${readingSeq++}`,
        subjectId: id,
        subjectLabel: label,
        attributeKey: attrKey,
        value: stmt,
        date: src.slice(0, 10),
        orderIndex: readingSeq,
        sourceFile: src,
        quote: clean(sig.quote) || stmt,
        unrealised: true,
        certified: sig.confidence === 'EXTRACTED'
      })
    }
    const accId = d.account ? canonicalEntityId('account', d.account) : ''
    if (accId) {
      edges.push({
        from: accId,
        to: id,
        kind: 'has-deal',
        confidence: 'EXTRACTED',
        weight: Math.max(1, d.meetings?.length ?? 1),
        meetings: (d.meetings ?? []).map((m) => clean(m.file)).filter(Boolean)
      })
    }
  }

  // 4. Existing graph nodes & edges (skip confidential meeting nodes and confidential-only entities)
  for (const gn of brain.graph?.nodes ?? []) {
    yield
    const id = resolveGraphNode(gn.id, gn.type)
    if (!id) continue
    addNode({
      id,
      kind: gn.type,
      label: clean(gn.label) || id,
      aliases: [],
      description: '',
      certified: false,
      meetings: []
    })
  }
  for (const ge of brain.graph?.edges ?? []) {
    yield
    const pair = resolveGraphEdge(ge.from, ge.to)
    if (!pair) continue
    edges.push({
      from: pair.from,
      to: pair.to,
      kind: clean(ge.rel),
      confidence: ge.confidence,
      weight: 1,
      meetings: []
    })
  }

  // 5. Dated non-confidential meetings (for NVIDIA `derive.py` temporal ordering `precedes`)
  const meetingsRaw = (brain.meetings ?? []).filter((m) => !m.retention_skipped && !conf.has(clean(m.source_file)))
  for (let i = 0; i < meetingsRaw.length; i++) {
    yield
    const m = meetingsRaw[i]
    const file = clean(m.source_file)
    if (!file) continue
    const id = `meeting:${file}`
    if (isConfidentialGraphId(id)) continue
    addNode({
      id,
      kind: 'meeting',
      label: clean(m.title24) || file,
      aliases: [],
      description: (m.topics ?? []).map(clean).filter(Boolean).slice(0, 4).join(', '),
      certified: false,
      occurredOn: clean(m.date) || undefined,
      meetings: [file]
    })
  }

  // Drop entity-derived edges whose target was marked confidential/excluded in a later pass.
  return {
    revision: brain.index?.revision ?? 0,
    threshold: DEFAULT_THRESHOLD,
    nodes,
    edges: edges.filter((e) => !isConfidentialGraphId(e.from) && !isConfidentialGraphId(e.to)),
    readings
  }
}
