import { describe, expect, it } from 'vitest'
import { LOCAL_PIM_COPY, LOCAL_PIM_IPC, localPimSnapshot } from '../shared/local-pim'
import { createLocalPimPreloadApi } from './local-pim'

describe('createLocalPimPreloadApi', () => {
  it('returns a valid snapshot and drops a field the main process should not have sent', async () => {
    const ready = localPimSnapshot('ready')
    const api = createLocalPimPreloadApi({
      invoke: async (channel) => ({ ...ready, secret: 'SENTINEL-TITLE' }) && channel === LOCAL_PIM_IPC.read
        ? { ...ready, secret: 'SENTINEL-TITLE' }
        : null
    })
    const snapshot = await api.localPim.read()
    expect(snapshot.state).toBe('ready')
    expect(snapshot.message).toBe(LOCAL_PIM_COPY.ready)
    expect(JSON.stringify(snapshot)).not.toContain('SENTINEL-TITLE')
    expect(snapshot).not.toHaveProperty('secret')
  })

  it('replaces a malformed payload with the error snapshot', async () => {
    const api = createLocalPimPreloadApi({
      invoke: async () => ({ state: 'pwned', message: 'SENTINEL-TITLE', agenda: [], tasks: [] })
    })
    const snapshot = await api.localPim.read()
    expect(snapshot.state).toBe('error')
    expect(JSON.stringify(snapshot)).not.toContain('SENTINEL-TITLE')
  })

  it('sends an explicit confirmation with the access request', async () => {
    const seen: unknown[] = []
    const api = createLocalPimPreloadApi({
      invoke: async (channel, payload) => {
        seen.push([channel, payload])
        return { agenda: 'full', tasks: 'full' }
      }
    })
    await api.localPim.requestAccess()
    expect(seen).toEqual([[LOCAL_PIM_IPC.requestAccess, { confirmed: true }]])
  })
})
