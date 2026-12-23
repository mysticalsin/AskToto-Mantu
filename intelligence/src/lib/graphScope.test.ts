import { describe, expect, it } from 'vitest'
import { GRAPH_CAP, scopeGraph } from './graphScope'

const node = (id: string, type: string, account?: string) => ({ id, type, account, label: id.split(':')[1] })
const graph = {
  nodes: [node('account:contoso', 'account'), node('account:fabrikam', 'account'), node('person:ann', 'person', 'contoso'), node('deal:d1', 'deal')],
  edges: [{ from: 'account:contoso', to: 'deal:d1' }, { from: 'account:fabrikam', to: 'person:ann' }]
}
const big = { nodes: [...graph.nodes, ...Array.from({ length: GRAPH_CAP }, (_, i) => node(`person:p${i}`, 'person', 'other'))], edges: graph.edges }

describe('a large relationship graph', () => {
  it('is drawn whole up to the cap', () => {
    expect(scopeGraph(graph, null)).toBe(graph)
  })

  it('shows accounts only until one is picked', () => {
    expect(scopeGraph(big, null).nodes.map((n) => n.id)).toEqual(['account:contoso', 'account:fabrikam'])
    expect(scopeGraph(big, null).edges).toEqual([])
  })

  it('then adds that account with its people and neighbours', () => {
    const picked = scopeGraph(big, 'account:contoso')
    expect(picked.nodes.map((n) => n.id)).toEqual(['account:contoso', 'account:fabrikam', 'person:ann', 'deal:d1'])
    expect(picked.edges).toHaveLength(2)
  })
})
