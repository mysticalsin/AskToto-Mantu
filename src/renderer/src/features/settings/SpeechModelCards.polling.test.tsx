import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechModelCard, SpeechModelCardState } from '@shared/speech-model-cards'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { SpeechModelCardList, SpeechModelCards } from './SpeechModelCards'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type ListProps = Parameters<typeof SpeechModelCardList>[0]

let mounted: Mounted<Parameters<typeof SpeechModelCards>[0]> | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const card = (state: SpeechModelCardState, progress = 0): SpeechModelCard => ({
  id: 'whisper-small',
  label: 'Whisper Small',
  downloadBytes: 1,
  languages: 'all',
  state,
  progress,
  picked: false
})

const list = (): ListProps => mounted!.byType(SpeechModelCardList)[0]!.props as ListProps

describe('the speech model cards while something moves', () => {
  it('follows a download to its end, and tells the rest of Settings when it has finished', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let now = card('not-downloaded')
    const events: string[] = []
    const speechModels = vi.fn(async (request?: { action: string }) => {
      if (request?.action === 'download') now = card('downloading')
      return { cards: [now], pace: { meeting: 0, behind: false } }
    })
    vi.stubGlobal('window', {
      toto: { speechModels },
      dispatchEvent: (event: Event) => events.push(event.type)
    })
    mounted = mountComponent(SpeechModelCards, { onUse: () => {} })
    await mounted.settle()

    list().onAction('download', now)
    await mounted.settle()
    now = card('downloading', 0.42)
    vi.advanceTimersByTime(1000)
    await mounted.settle()
    expect(list().cards[0]!.progress).toBe(0.42)

    events.length = 0
    now = card('ready')
    vi.advanceTimersByTime(1000)
    await mounted.settle()
    expect(events).toEqual(['metis:speech-tier-changed'])
  })

  it('hands the answer to the page, and saves a Use that no card calls in use (cloud speech)', async () => {
    const speechModels = vi.fn(async () => ({ cards: [card('ready')], pace: { meeting: 0, behind: false } }))
    vi.stubGlobal('window', { toto: { speechModels }, dispatchEvent: () => true })
    const onUse = vi.fn()
    const onCards = vi.fn()
    mounted = mountComponent(SpeechModelCards, { onUse, onCards })
    await mounted.settle()
    expect(onCards).toHaveBeenLastCalledWith([card('ready')])

    list().onAction('use', card('ready'))
    await mounted.settle()
    expect(onUse).toHaveBeenCalledWith('whisper')
  })

  it('asks again at once when the engine, the language or the source changes, not at the next poll', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let now = card('in-use')
    const speechModels = vi.fn(async () => ({ cards: [now], pace: { meeting: 0, behind: false } }))
    vi.stubGlobal('window', { toto: { speechModels }, dispatchEvent: () => true })
    const onUse = (): void => {}
    mounted = mountComponent(SpeechModelCards, { onUse, choice: 'whisper,auto,local' })
    await mounted.settle()
    expect(list().cards[0]!.state).toBe('in-use')

    now = card('selected')
    mounted.update({ onUse, choice: 'whisper,auto,cloud' })
    await mounted.settle()
    expect(list().cards[0]!.state).toBe('selected')
  })

  it('draws nothing without the bridge', async () => {
    vi.stubGlobal('window', {})
    mounted = mountComponent(SpeechModelCards, { onUse: () => {} })
    await mounted.settle()
    expect(mounted.tree()).toBeNull()
  })
})
