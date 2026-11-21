import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { speechPackRegistersBeforeFirstWindow } from './speech-pack-boot-order'

describe('speech-pack boot order boundaries', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('accepts a synchronous registration and rejects a dead one', () => {
    const live = `app.whenReady().then(async () => {\n  startSpeechPackForBoot()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    const dead = `app.whenReady().then(async () => {\n  if (false) startSpeechPackForBoot()\n  withBootFirstShowDeferred(createWindow)\n})\n`
    expect(speechPackRegistersBeforeFirstWindow(live)).toBe(true)
    expect(speechPackRegistersBeforeFirstWindow(dead)).toBe(false)
    expect(speechPackRegistersBeforeFirstWindow('')).toBe(false)
  })
})
