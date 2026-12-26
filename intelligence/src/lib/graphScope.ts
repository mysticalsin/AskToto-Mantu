// A graph of thousands of nodes takes seconds to settle and cannot be read. Above the cap only accounts are
// drawn, and picking one adds its people and whatever is linked to it.
import { slug } from './slug.ts'

export const GRAPH_CAP = 300

interface Graph<N, E> {
  nodes: N[]
  edges: E[]
}

export function scopeGraph<N extends { id: string; type: string; label: string; account?: string | null }, E extends { from: string; to: string }>(
  graph: Graph<N, E>,
  picked: string | null
): Graph<N, E> {
  if (graph.nodes.length <= GRAPH_CAP) return graph
  const account = graph.nodes.find((n) => n.id === picked && n.type === 'account')
  const near = new Set<string>()
  if (account) {
    for (const e of graph.edges) {
      if (e.from === account.id) near.add(e.to)
      if (e.to === account.id) near.add(e.from)
    }
  }
  const home = account ? slug(account.label) : ''
  const nodes = graph.nodes.filter((n) => n.type === 'account' || near.has(n.id) || (!!home && slug(n.account ?? '') === home))
  const ids = new Set(nodes.map((n) => n.id))
  return { nodes, edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }
}
