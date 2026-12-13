import { slugify } from './store'

export type OntologyEntityKind = 'person' | 'account' | 'deal'

export interface OntologyIdTracker {
  canonicalEntityId(kind: OntologyEntityKind, raw: string): string
  markExcluded(kind: OntologyEntityKind, raw: string): void
  isConfidentialGraphId(id: string): boolean
  normalizeGraphNodeId(rawId: string, nodeType?: string): string
  resolveGraphNode(rawId: unknown, nodeType?: string): string | null
  resolveGraphEdge(rawFrom: unknown, rawTo: unknown): { from: string; to: string } | null
}

/**
 * Normalizes ontology entity and graph IDs to `<kind>:<slug>` and tracks
 * confidential-excluded entities across both bare and prefixed forms.
 */
export function createOntologyIdTracker(
  confidentialFiles: ReadonlySet<string>,
  clean: (v: unknown) => string,
  externalExcludedIds?: ReadonlySet<string>
): OntologyIdTracker {
  const excludedIds = new Set<string>()
  if (externalExcludedIds) {
    for (const raw of externalExcludedIds) {
      const c = clean(raw)
      if (!c) continue
      excludedIds.add(c)
      const colon = c.indexOf(':')
      if (colon >= 0) excludedIds.add(c.slice(colon + 1))
    }
  }
  const bareToPrefixed = new Map<string, string>()
  const confSlugSet = new Set<string>([...confidentialFiles].map((f) => slugify(f)))

  const canonicalEntityId = (kind: OntologyEntityKind, raw: string): string => {
    const c = clean(raw)
    if (!c) return ''
    if (c.startsWith(`${kind}:`)) {
      bareToPrefixed.set(c.slice(kind.length + 1), c)
      return c
    }
    const slugged = slugify(c) || c
    const prefixed = `${kind}:${slugged}`
    bareToPrefixed.set(c, prefixed)
    bareToPrefixed.set(slugged, prefixed)
    return prefixed
  }

  const markExcluded = (kind: OntologyEntityKind, raw: string): void => {
    const hiddenRaw = clean(raw)
    if (!hiddenRaw) return
    excludedIds.add(hiddenRaw)
    excludedIds.add(canonicalEntityId(kind, hiddenRaw))
  }

  const isConfidentialGraphId = (id: string): boolean => {
    if (excludedIds.has(id) || confidentialFiles.has(id)) return true
    const colon = id.indexOf(':')
    const stripped = colon >= 0 ? id.slice(colon + 1) : id
    if (excludedIds.has(stripped)) return true
    return confidentialFiles.has(stripped) || confSlugSet.has(stripped) || confSlugSet.has(slugify(stripped))
  }

  const normalizeGraphNodeId = (rawId: string, nodeType?: string): string => {
    const c = clean(rawId)
    if (!c) return ''
    if (c.includes(':')) return c
    const mapped = bareToPrefixed.get(c)
    if (mapped) return mapped
    if (nodeType === 'person' || nodeType === 'account' || nodeType === 'deal') {
      return canonicalEntityId(nodeType, c)
    }
    return c
  }

  const resolveGraphNode = (rawId: unknown, nodeType?: string): string | null => {
    const raw = clean(rawId)
    if (!raw) return null
    const id = normalizeGraphNodeId(raw, nodeType)
    if (!id || isConfidentialGraphId(raw) || isConfidentialGraphId(id)) return null
    return id
  }

  const resolveGraphEdge = (rawFrom: unknown, rawTo: unknown): { from: string; to: string } | null => {
    const rf = clean(rawFrom)
    const rt = clean(rawTo)
    if (!rf || !rt) return null
    const from = normalizeGraphNodeId(rf)
    const to = normalizeGraphNodeId(rt)
    if (
      !from ||
      !to ||
      isConfidentialGraphId(rf) ||
      isConfidentialGraphId(rt) ||
      isConfidentialGraphId(from) ||
      isConfidentialGraphId(to)
    ) {
      return null
    }
    return { from, to }
  }

  return {
    canonicalEntityId,
    markExcluded,
    isConfidentialGraphId,
    normalizeGraphNodeId,
    resolveGraphNode,
    resolveGraphEdge
  }
}
