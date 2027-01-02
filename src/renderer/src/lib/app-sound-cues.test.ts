import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerState } from '../state'
import { mountComponent } from '../test-helpers/hook-runtime'

const playCue = vi.hoisted(() => vi.fn())
vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('./sound', () => ({ playCue, playClick: vi.fn(), setSoundsEnabled: vi.fn() }))

import { useAppSoundCues } from './app-sound-cues'

interface Slots {
  ask: AnswerState | null
  recap: AnswerState | null
}

function Cues({ ask, recap }: Slots): null {
  useAppSoundCues(ask, true, true, recap)
  return null
}

const run = (id: string, over: Partial<AnswerState> = {}): AnswerState => ({
  id,
  text: 'Synthetic.',
  streaming: true,
  error: null,
  prompt: '',
  ...over
})

beforeEach(() => {
  playCue.mockClear()
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

describe('the sound at the end of an answer', () => {
  it('chimes once for the summary and once for a question beside it, each when it ends', () => {
    const app = mountComponent(Cues, { ask: run('question'), recap: run('summary') } as Slots)
    expect(playCue).not.toHaveBeenCalled()
    const summary = run('summary', { streaming: false, completion: 'complete' })
    app.update({ recap: summary })
    expect(playCue.mock.calls).toEqual([['ready']])
    app.update({ ask: run('question', { text: 'Synthetic words.' }), recap: { ...summary } })
    expect(playCue).toHaveBeenCalledTimes(1)
    app.update({ ask: run('question', { streaming: false, error: 'It failed.' }) })
    expect(playCue.mock.calls).toEqual([['ready'], ['error']])
    app.unmount()
  })

  it('stays silent for a summary the person stopped', () => {
    const app = mountComponent(Cues, { ask: null, recap: run('summary') } as Slots)
    app.update({ recap: run('summary', { streaming: false, completion: 'incomplete' }) })
    expect(playCue).not.toHaveBeenCalled()
    app.unmount()
  })
})
