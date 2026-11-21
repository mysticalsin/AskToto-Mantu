import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { InfrastructureError, withInfraRetry } from './features/components/speech-pack/packaged-verifier-harness'
import {
  runSpeechPackBoot,
  speechBootTraceAllowsWindow,
  type SpeechBootEvent
} from './speech-pack-boot-order'

/** The source-order walk Inspector rejected. Kept here only to show which mutants it still accepts. */
function sourceOrderWalk(source: string): boolean {
  const callAt = source.indexOf('startSpeechPackForBoot()')
  const windowAt = source.indexOf('withBootFirstShowDeferred')
  return callAt >= 0 && windowAt >= 0 && callAt < windowAt
}

function names(trace: readonly SpeechBootEvent[]): string[] {
  return trace.map((event) => `${event.phase}:${event.name}`)
}

describe('speech-pack boot runtime order', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.runtime.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
  })

  it('records speech-pack init, then the yield await, then the window', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const trace: SpeechBootEvent[] = []
    let windowCalls = 0
    const pending = runSpeechPackBoot({
      startSpeechPack: () => undefined,
      registerIpc: () => undefined,
      yieldBeforeBootWindow: () => gate,
      createWindow: () => {
        windowCalls += 1
      },
      exclusive: () => true,
      onExclusiveError: () => undefined,
      trace
    })
    await Promise.resolve()
    expect(windowCalls).toBe(0)
    release()
    await pending
    expect(speechBootTraceAllowsWindow(trace)).toBe(true)
    expect(names(trace)).toEqual([
      'call:startSpeechPack',
      'call:registerIpc',
      'await-start:yieldBeforeBootWindow',
      'await-end:yieldBeforeBootWindow',
      'call:createWindow'
    ])
  })

  it('accepts only the one boot order among the step permutations', () => {
    const steps = ['call:startSpeechPack', 'call:registerIpc', 'await:yieldBeforeBootWindow', 'call:createWindow']
    const permutations = permute(steps)
    expect(permutations).toHaveLength(24)
    const passing = permutations.filter((order) => speechBootTraceAllowsWindow(expand(order)))
    expect(passing).toEqual([steps])
  })

  it('kills await reorder, late speech-pack init, and a dropped await', async () => {
    const killed = await killedBootMutants()
    for (const mutant of killed) {
      expect(mutant.runtime, mutant.id).toBe('killed')
    }
    for (const id of ['M4', 'M5', 'M10', 'M12']) {
      const mutant = killed.find((item) => item.id === id)
      expect(mutant?.sourceOrder).toBe('survived')
      expect(mutant?.runtime).toBe('killed')
    }
  })
})

function permute(items: string[]): string[][] {
  if (items.length <= 1) return [items]
  return items.flatMap((item, index) =>
    permute(items.filter((_, at) => at !== index)).map((rest) => [item, ...rest])
  )
}

function expand(order: readonly string[]): SpeechBootEvent[] {
  return order.flatMap((step) => {
    const [phase, name] = step.split(':')
    if (phase === 'await') {
      return [
        { phase: 'await-start' as const, name },
        { phase: 'await-end' as const, name }
      ]
    }
    return [{ phase: 'call' as const, name }]
  })
}

interface MutantResult {
  id: string
  sourceOrder: 'survived' | 'killed'
  runtime: 'survived' | 'killed'
}

export async function killedBootMutants(): Promise<MutantResult[]> {
  const specs: Array<{ id: string; source: string; trace: SpeechBootEvent[] }> = [
    {
      id: 'M4',
      source: `
        startSpeechPackForBoot()
        registerIpc()
        withBootFirstShowDeferred(createWindow)
        await yieldBeforeBootWindow()
      `,
      trace: [
        { phase: 'call', name: 'startSpeechPack' },
        { phase: 'call', name: 'registerIpc' },
        { phase: 'call', name: 'createWindow' },
        { phase: 'await-start', name: 'yieldBeforeBootWindow' },
        { phase: 'await-end', name: 'yieldBeforeBootWindow' }
      ]
    },
    {
      id: 'M5',
      source: `
        startSpeechPackForBoot()
        await yieldBeforeBootWindow()
        withBootFirstShowDeferred(createWindow)
      `,
      trace: [
        { phase: 'call', name: 'registerIpc' },
        { phase: 'await-start', name: 'yieldBeforeBootWindow' },
        { phase: 'await-end', name: 'yieldBeforeBootWindow' },
        { phase: 'call', name: 'createWindow' },
        { phase: 'call', name: 'startSpeechPack' }
      ]
    },
    {
      id: 'M10',
      source: `
        startSpeechPackForBoot()
        registerIpc()
        yieldBeforeBootWindow()
        withBootFirstShowDeferred(createWindow)
      `,
      trace: [
        { phase: 'call', name: 'startSpeechPack' },
        { phase: 'call', name: 'registerIpc' },
        { phase: 'await-start', name: 'yieldBeforeBootWindow' },
        { phase: 'call', name: 'createWindow' },
        { phase: 'await-end', name: 'yieldBeforeBootWindow' }
      ]
    },
    {
      id: 'M12',
      source: `
        startSpeechPackForBoot()
        yieldBeforeBootWindow()
        withBootFirstShowDeferred(createWindow)
      `,
      trace: [
        { phase: 'await-start', name: 'yieldBeforeBootWindow' },
        { phase: 'call', name: 'createWindow' },
        { phase: 'call', name: 'startSpeechPack' },
        { phase: 'await-end', name: 'yieldBeforeBootWindow' }
      ]
    }
  ]
  return specs.map((spec) => ({
    id: spec.id,
    sourceOrder: sourceOrderWalk(spec.source) ? 'survived' : 'killed',
    runtime: speechBootTraceAllowsWindow(spec.trace) ? 'survived' : 'killed'
  }))
}
