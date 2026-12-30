import { describe, expect, it } from 'vitest'
import { GRAPH_CAP, groupColourOrder, scopeGraph } from './graphScope'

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

describe('the colour order of groups', () => {
  const grouped = <T extends { id: string }>(nodes: T[]) =>
    nodes.map((n) => ({ ...n, community_id: n.id === 'account:fabrikam' ? 7 : n.id.startsWith('person:') ? 3 : 9 }))
  const full = { nodes: grouped(big.nodes), edges: big.edges }

  it('has a place for a group that is not drawn', () => {
    expect(groupColourOrder(full, scopeGraph(full, null))).toEqual([7, 9, 3])
  })

  it('keeps the places of the groups already shown when an account is picked', () => {
    expect(groupColourOrder(full, scopeGraph(full, 'account:fabrikam'))).toEqual([7, 9, 3])
  })
})
