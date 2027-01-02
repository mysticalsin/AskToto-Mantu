import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../test-helpers/hook-runtime'
import { BrainView } from './BrainView'
import { AttentionSection, BrainFirstParts } from './brain/BrainFirstParts'
import { createEarlyParts } from './brain/early-parts'
import { TimeSavedCard } from './brain/TimeSavedCard'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Intelligence tab while the knowledge base is still being read', () => {
  it('hands on the parts that are in, and leaves the others unknown rather than empty', async () => {
    let answerAttention: (value: { items: never[] }) => void = () => undefined
    vi.stubGlobal('document', { hidden: false, addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('window', {
      toto: {
        brainRead: () => new Promise(() => undefined),
        brainStatus: () => Promise.resolve({ meetings: 7, revision: 1 }),
        recallList: () => Promise.resolve([]),
        brainAttention: () => new Promise((resolve) => (answerAttention = resolve)),
        getSettings: () => new Promise(() => undefined)
      }
    })
    const view = mountComponent(BrainView, { onBack: () => undefined })
    const parts = () => view.all().find((el) => el.type === BrainFirstParts)?.props

    await view.settle()
    expect(parts()).toMatchObject({ status: { meetings: 7 }, meetings: [], attention: null, timeSaved: null })

    answerAttention({ items: [] })
    await view.settle()
    expect(parts()?.attention).toEqual([])
    view.unmount()
  })

  it('draws nothing before the status says there is something in the brain', () => {
    const nothing = { timeSaved: null, attention: null, meetings: null }
    expect(BrainFirstParts({ ...nothing, status: null })).toBeNull()
  })

  it('leads from the estimate to the settings page that holds it', () => {
    const onOpenSettings = vi.fn()
    const view = mountComponent(BrainFirstParts, {
      status: { meetings: 7 } as never,
      timeSaved: { usageStats: {} as never, assumptions: {} as never },
      attention: null,
      meetings: null,
      onOpenSettings
    })
    view
      .all()
      .find((el) => el.type === TimeSavedCard)
      ?.props.onAdjust()
    expect(onOpenSettings).toHaveBeenCalledWith('intelligence')
    view.unmount()
  })

  it('opens a record only once there is one to show, and an unread transcript at any time', () => {
    const items = [
      { kind: 'lint' as const, entityKind: 'person' as const, id: 'p1', label: 'Ana', detail: 'two roles' },
      { kind: 'ingest_failed' as const, id: 'sync.md', label: 'Sync', detail: 'could not be read' }
    ]
    const off = (onOpenRecord?: () => void) => {
      const view = mountComponent(AttentionSection, { items, onOpenRecord, onOpenMeeting: () => undefined })
      const rows = view.byType('button').map((row) => row.props.disabled)
      view.unmount()
      return rows
    }

    expect(off().filter(Boolean)).toHaveLength(1)
    expect(off(() => undefined)).toEqual([false, false])
  })

  it('drops a part of a read that a later one replaced, and every part once the whole answer is in', async () => {
    let wanted = true
    const nextRead = createEarlyParts(() => wanted)
    const written: string[] = []
    let answerOld: (value: string) => void = () => undefined
    const older = nextRead()(new Promise<string>((resolve) => (answerOld = resolve)), (v) => written.push(v))
    const newer = nextRead()
    await newer(Promise.resolve('new'), (v) => written.push(v))
    answerOld('old')
    await older
    wanted = false
    await newer(Promise.resolve('late'), (v) => written.push(v))

    expect(written).toEqual(['new'])
  })
})
