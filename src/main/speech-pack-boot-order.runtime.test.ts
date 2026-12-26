import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { InfrastructureError, withInfraRetry } from './features/components/speech-pack/packaged-verifier-harness'
import { speechPackRegistersBeforeFirstWindow } from '../test-helpers/speech-pack-boot-order'

const CALL = '\n      startSpeechPackForBoot()\n'
const FIRST_WINDOW = 'withBootFirstShowDeferred(createWindow)'
const SECOND_WINDOW = "withBootFirstShowDeferred(() => runStep('createWindow', createWindow))"

function indexSource(): string {
  return readFileSync(new URL('./index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

function withoutCall(source: string): string {
  const at = source.indexOf(CALL)
  if (at < 0) throw new Error('boot call not found')
  return source.slice(0, at) + '\n' + source.slice(at + CALL.length)
}

function insertAfter(source: string, needle: string, line: string): string {
  const at = source.indexOf(needle)
  if (at < 0) throw new Error(needle)
  const end = source.indexOf('\n', at)
  return `${source.slice(0, end)}\n      ${line}${source.slice(end)}`
}

function replaceCall(source: string, line: string): string {
  const at = source.indexOf(CALL)
  if (at < 0) throw new Error('boot call not found')
  return `${source.slice(0, at)}\n      ${line}\n${source.slice(at + CALL.length)}`
}

export function bootMutant(source: string, id: string): string {
  if (id === 'M1') return withoutCall(source)
  if (id === 'M4') {
    return insertAfter(
      withoutCall(source).replace(
        '\n      if (onboardingExclusiveLive()) {',
        '\n      void (() => { startSpeechPackForBoot() })\n      if (onboardingExclusiveLive()) {'
      ),
      FIRST_WINDOW,
      'startSpeechPackForBoot()'
    )
  }
  if (id === 'M5') {
    return insertAfter(
      withoutCall(source).replace(
        '\n      if (onboardingExclusiveLive()) {',
        '\n      function bootSpeechPack() { startSpeechPackForBoot() }\n      if (onboardingExclusiveLive()) {'
      ),
      FIRST_WINDOW,
      'bootSpeechPack()'
    )
  }
  if (id === 'M6') return replaceCall(source, 'if (false) startSpeechPackForBoot()')
  if (id === 'M7') return insertAfter(withoutCall(source), FIRST_WINDOW, 'startSpeechPackForBoot()')
  if (id === 'M8') return replaceCall(source, '/* startSpeechPackForBoot() */')
  if (id === 'M9') return insertAfter(withoutCall(source), SECOND_WINDOW, 'startSpeechPackForBoot()')
  if (id === 'M10') {
    return insertAfter(
      withoutCall(source).replace(
        '\n      if (onboardingExclusiveLive()) {',
        '\n      void (() => { startSpeechPackForBoot() })\n      const startSpeechAlias = startSpeechPackForBoot\n      if (onboardingExclusiveLive()) {'
      ),
      FIRST_WINDOW,
      'startSpeechAlias()'
    )
  }
  if (id === 'M11') {
    return replaceCall(source, 'let speechBootDecoy: ReturnType<typeof startSpeechPackDesktopFromMain> | null = null')
  }
  if (id === 'M12') return replaceCall(source, 'if (0) startSpeechPackForBoot()')
  if (id === 'microtask') return replaceCall(source, 'queueMicrotask(() => startSpeechPackForBoot())')
  if (id === 'timeout') return replaceCall(source, 'setTimeout(() => startSpeechPackForBoot(), 0)')
  if (id === 'decoy-computed') {
    return insertAfter(
      withoutCall(source).replace(
        '\n      if (onboardingExclusiveLive()) {',
        '\n      void (() => { startSpeechPackForBoot() })\n      const speechFns = { go: startSpeechPackForBoot }\n      if (onboardingExclusiveLive()) {'
      ),
      FIRST_WINDOW,
      'speechFns.go()'
    )
  }
  throw new Error(id)
}

const MUTANTS = [
  'M1',
  'M4',
  'M5',
  'M6',
  'M7',
  'M8',
  'M9',
  'M10',
  'M11',
  'M12',
  'microtask',
  'timeout',
  'decoy-computed'
]

describe('speech-pack boot reachable order', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.runtime.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        // Never ends by itself: on a machine that stalls, a 20 ms call was once done before its 5 ms limit fired.
        await new Promise(() => undefined)
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
  })

  it('registers speech on the real synchronous path before the first window', () => {
    expect(checkerExit(indexSource())).toBe(0)
  })

  it('does not register when startSpeechPackForBoot is gutted', () => {
    const source = indexSource()
    const gutted = gutStartSpeechPackForBoot(source)
    const marker = 'const startSpeechPackForBoot = (): void => {'
    const body = gutted.slice(gutted.indexOf(marker), gutted.indexOf(marker) + marker.length + 12)
    expect(gutted).toContain('\n      startSpeechPackForBoot()\n')
    expect(body).not.toContain('startSpeechPackDesktopFromMain')
    expect(speechPackRegistersBeforeFirstWindow(source)).toBe(true)
    expect(speechPackRegistersBeforeFirstWindow(gutted)).toBe(false)
  })

  it('kills dead calls, late helpers, and deferred registration', () => {
    for (const id of MUTANTS) {
      const code = checkerExit(bootMutant(indexSource(), id))
      expect(code, id).not.toBe(0)
    }
  })
})

function checkerExit(source: string): number {
  return speechPackRegistersBeforeFirstWindow(source) ? 0 : 1
}

function gutStartSpeechPackForBoot(source: string): string {
  const marker = 'const startSpeechPackForBoot = (): void => {'
  const at = source.indexOf(marker)
  if (at < 0) throw new Error('startSpeechPackForBoot not found')
  const open = at + marker.length - 1
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return `${source.slice(0, open + 1)} return ${source.slice(i)}`
    }
  }
  throw new Error('startSpeechPackForBoot body did not close')
}
