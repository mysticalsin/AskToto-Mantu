import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { deferred, mountComponent } from '../../../test-helpers/hook-runtime'
import { useConnections } from './use-connections'

vi.mock('react', async (original) =>
  (await import('../../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.unstubAllGlobals()
})

const KEY = 'ab'.repeat(12)
const ID = `cmcp-${KEY}`

function settings(over: Record<string, unknown> = {}): PublicSettings {
  return {
    mcpConnections: [],
    liveCoach: true,
    liveCoachSources: {},
    managedKeys: [],
    ...over
  } as unknown as PublicSettings
}

function install(toto: Record<string, unknown>): void {
  vi.stubGlobal('window', { toto, matchMedia: () => ({ matches: false }) })
}

function Probe(props: { settings: PublicSettings }): JSX.Element {
  const data = useConnections(props.settings)
  return <span data-probe="" ready={data.ready} rows={data.rows} tiles={data.tiles} reload={data.reload} />
}

function probeOf(mounted: ReturnType<typeof mountComponent>): {
  ready: boolean
  rows: { id: string }[]
  tiles: { label: string; connectedRowId: string | null }[]
  reload: () => void
} {
  return mounted.one((el) => el.props['data-probe'] !== undefined, 'probe').props as never
}

describe('useConnections', () => {
  it('keeps the other stores when one call fails', async () => {
    install({
      customMcp: {
        list: async () => {
          throw new Error('list down')
        },
        catalog: async () => ({ ok: false })
      },
      m365: {
        status: async () => ({ ok: true, view: { status: 'connected', grantedScopes: ['Mail.Read'] } })
      },
      operatorStatus: async () => {
        throw new Error('operator down')
      },
      liveCoach: {
        sourcesList: async () => {
          throw new Error('sources down')
        }
      }
    })
    const mounted = mountComponent(Probe, {
      settings: settings({
        mcpConnections: [
          {
            id: 'plane',
            kind: 'plane',
            label: 'Plane',
            endpointUrl: 'https://plane.example.test/mcp',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      })
    })
    await mounted.settle()
    const probe = probeOf(mounted)
    expect(probe.ready).toBe(true)
    expect(probe.rows.map((row) => row.id)).toEqual(['plane', 'm365'])
    expect(probe.tiles.some((tile) => tile.label === 'Microsoft 365')).toBe(true)
  })

  it('ignores a late result from an older load', async () => {
    const first = deferred<{ ok: boolean; servers: unknown[] }>()
    const second = deferred<{ ok: boolean; servers: unknown[] }>()
    const list = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    install({
      customMcp: { list, catalog: async () => ({ ok: true, entries: [] }) },
      m365: { status: async () => ({ ok: false }) },
      operatorStatus: async () => ({ mcpServers: [] }),
      liveCoach: { sourcesList: async () => [] }
    })
    const mounted = mountComponent(Probe, { settings: settings() })
    probeOf(mounted).reload()
    second.resolve({ ok: true, servers: [] })
    await mounted.settle()
    first.resolve({
      ok: true,
      servers: [
        {
          id: ID,
          label: 'Late',
          transport: 'https',
          target: 'late.example.test',
          authType: 'none',
          hasSecret: false,
          state: 'enabled',
          health: 'healthy',
          tools: []
        }
      ]
    })
    await mounted.settle()
    expect(probeOf(mounted).rows).toEqual([])
  })

  it('drops a catalog entry that carries a path and keeps a pinned local one', async () => {
    install({
      customMcp: {
        list: async () => ({ ok: true, servers: [] }),
        catalog: async () => ({
          ok: true,
          entries: [
            {
              key: KEY,
              label: 'Spotlight Ref',
              transport: 'stdio',
              target: 'C:\\Users\\owner\\ref.exe',
              auth: 'none',
              catalogId: 'spotlight-ref',
              secret: 'hunter2'
            },
            { key: 'bad', label: 'Nope', transport: 'https', target: 'evil.example/secret', auth: 'none' }
          ]
        })
      },
      m365: { status: async () => ({ ok: true, view: { status: 'not_configured', grantedScopes: [] } }) },
      operatorStatus: async () => ({ mcpServers: [{ id: 'a', kind: 'x', label: 'Managed', tools: ['t'] }] }),
      liveCoach: { sourcesList: async () => null }
    })
    const mounted = mountComponent(Probe, { settings: settings() })
    await mounted.settle()
    const probe = probeOf(mounted)
    expect(probe.rows.map((row) => row.id)).toEqual(['operator:a'])
    const labels = probe.tiles.map((tile) => tile.label)
    expect(labels).toContain('Spotlight Ref')
    expect(labels).not.toContain('Nope')
    expect(labels).not.toContain('Microsoft 365')
    expect(JSON.stringify(probe.tiles)).not.toMatch(/Users|hunter2|secret/)
  })
})
