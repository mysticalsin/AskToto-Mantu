import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { speechPackInvocationPrecedesBootWindow } from './speech-pack-boot-order'

function indexSource(): string {
  return readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
}

/** Move the boot call to just after the first deferred window. */
export function moveSpeechPackCallAfterWindow(source: string): string {
  const call = source.match(/\n([ \t]*)startSpeechPackForBoot\(\)/)
  if (!call || call.index === undefined) return source
  const without = source.slice(0, call.index) + source.slice(call.index + call[0].length)
  const windowAt = without.indexOf('withBootFirstShowDeferred(createWindow)')
  if (windowAt < 0) return without
  const lineEnd = without.indexOf('\n', windowAt)
  return `${without.slice(0, lineEnd)}\n${call[1]}startSpeechPackForBoot()${without.slice(lineEnd)}`
}

describe('speech-pack boot order', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('registers speech-pack IPC before the first onboarding window can ask', () => {
    expect(speechPackInvocationPrecedesBootWindow(indexSource())).toBe(true)
  })

  it('fails when the boot call is moved after the window', () => {
    const moved = moveSpeechPackCallAfterWindow(indexSource())
    expect(moved).not.toBe(indexSource())
    expect(speechPackInvocationPrecedesBootWindow(moved)).toBe(false)
  })

  it('does not treat a type mention of the starter as a call', () => {
    const decoy = `
      let desktop: ReturnType<typeof startSpeechPackDesktopFromMain> | null = null
      withBootFirstShowDeferred(createWindow)
      startSpeechPackForBoot()
    `
    expect(speechPackInvocationPrecedesBootWindow(decoy)).toBe(false)
  })
})
