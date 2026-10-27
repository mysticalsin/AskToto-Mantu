import type { BrainGraph } from '@shared/brain'
import { slugify } from './entity-values'

/**
 * Prune `.brain/graph.json` after a meeting is retracted (BRAIN-S1). Pure.
 *
 * Removed: the meeting's node and every edge touching it; the nodes of deleted entities and their edges; a
 * `works-at` / `belongs-to` edge whose two ends no longer share a surviving meeting (the edge existed only
 * because of the deleted meeting); an `in-sector` edge to a sector the account no longer has; a sector node left
 * with no edge. The graph carries no per-edge citation, so the shared-meeting test is how an edge is traced back
 * to a meeting.
 */
export interface GraphPruneInput {
  file: string
  /** True for the node id of a deleted entity (`person:<slug>`). */
  isDead: (nodeId: string) => boolean
  /** Surviving meeting files per entity node id (`person:<slug>`), for the shared-meeting test. */
  meetingsOf: ReadonlyMap<string, ReadonlySet<string>>
  /** Current sector per surviving account node id (`account:<slug>`). */
  sectorOf: ReadonlyMap<string, string>
}

export interface GraphPruneResult {
  graph: BrainGraph
  removedNodes: number
  removedEdges: number
}

export function pruneGraph(graph: BrainGraph, input: GraphPruneInput): GraphPruneResult {
  const meetingNode = `meeting:${slugify(input.file)}`
  const gone = (id: string): boolean => id === meetingNode || input.isDead(id)
  const shares = (a: string, b: string): boolean => {
    const ma = input.meetingsOf.get(a)
    const mb = input.meetingsOf.get(b)
    if (!ma || !mb) return true // not enough information to prove the edge came from the deleted meeting
    for (const m of ma) if (mb.has(m)) return true
    return false
  }
  const edges = graph.edges.filter((e) => {
    if (gone(e.from) || gone(e.to)) return false
    if ((e.rel === 'works-at' || e.rel === 'belongs-to') && !shares(e.from, e.to)) return false
    if (e.rel === 'in-sector') {
      const sector = input.sectorOf.get(e.from)
      if (sector !== undefined && e.to !== `sector:${sector}`) return false
    }
    return true
  })
  const linked = new Set<string>()
  for (const e of edges) {
    linked.add(e.from)
    linked.add(e.to)
  }
  const nodes = graph.nodes.filter((n) => !gone(n.id) && (n.type !== 'sector' || linked.has(n.id)))
  return {
    graph: { nodes, edges },
    removedNodes: graph.nodes.length - nodes.length,
    removedEdges: graph.edges.length - edges.length
  }
}
