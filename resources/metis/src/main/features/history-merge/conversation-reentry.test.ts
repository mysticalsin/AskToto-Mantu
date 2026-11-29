import { afterEach, describe, expect, it } from 'vitest'
import { createConversationService, harness } from '../conversations'
import { asksFromConversationService } from './ask-source'
import { installAskHistorySource, migrateAsksIfInstalled } from './install'

describe('conversation open does not deadlock history migration', () => {
  afterEach(() => {
    installAskHistorySource(null)
  })

  it('opens while the meetings callback awaits ask migration', async () => {
    const h = harness()
    const service = createConversationService({
      store: h.store(),
      scope: () => h.current.scope,
      now: () => h.clock.now,
      saveEnabled: () => true,
      assistants: async () => h.assistants,
      meetings: async () => {
        await migrateAsksIfInstalled()
        return ['m1.md']
      },
      remote: () => h.remote
    })
    installAskHistorySource(asksFromConversationService(service))
    const opened = service.open({ assistantId: 'sys-general' })
    const result = await Promise.race([
      opened.then((value) => ({ state: 'opened' as const, value })),
      new Promise<{ state: 'hung' }>((resolve) => setTimeout(() => resolve({ state: 'hung' }), 1000))
    ])
    expect(result.state).toBe('opened')
    if (result.state !== 'opened') return
    expect(result.value).toMatchObject({ ok: true })
  })
})
