import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readBootSpy, speechPackRegistersBeforeFirstWindow } from '../test-helpers/speech-pack-boot-order'

describe('speech-pack boot order boundaries', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('rejects a window created before the yield or before registerIpc', () => {
    const beforeBoth = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    const beforeYield = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  registerIpc()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    const beforeIpc = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  await yieldBeforeBootWindow()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    expect(speechPackRegistersBeforeFirstWindow(beforeBoth)).toBe(false)
    expect(speechPackRegistersBeforeFirstWindow(beforeYield)).toBe(false)
    expect(speechPackRegistersBeforeFirstWindow(beforeIpc)).toBe(false)
    const ready = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  registerIpc()\n  await yieldBeforeBootWindow()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    expect(readBootSpy(ready)).toEqual(['speech', 'registerIpc', 'yield', 'window'])
  })

  it('accepts a synchronous registration and rejects a dead one', () => {
    const live = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  registerIpc()\n  await yieldBeforeBootWindow()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    const dead = `app.whenReady().then(async () => {\n  if (false) startSpeechPackForBoot()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    expect(speechPackRegistersBeforeFirstWindow(live)).toBe(true)
    expect(speechPackRegistersBeforeFirstWindow(dead)).toBe(false)
    expect(speechPackRegistersBeforeFirstWindow('')).toBe(false)
  })
})
