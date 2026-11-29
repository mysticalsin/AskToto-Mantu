/**
 * The overlay BrowserWindow is on screen. Electron applies the frame-rate setter only when offscreen
 * rendering is enabled, so this constructor must not set that option. index.ts and every file under
 * lifecycle must not call the setter. The token is split so this file does not contain the string it forbids.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ext = ['t', 's'].join('')
const offscreenOnlyFrameApi = ['setFrame', 'Rate'].join('')

function readText(path: string): string {
  return readFileSync(path, 'utf8')
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

describe('on-screen overlay does not use the offscreen frame-rate API', () => {
  it('keeps the overlay constructor on screen and keeps that API out of index and lifecycle', () => {
    const indexSrc = readText(join(__dirname, '..', `index.${ext}`))
    const open = 'win = new BrowserWindow('
    const close = 'observeQuitWindow(win'
    const start = indexSrc.indexOf(open)
    const end = indexSrc.indexOf(close, Math.max(start, 0))
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const slice = indexSrc.slice(start, end + close.length)
    expect(slice).not.toMatch(/offscreen\s*:/)
    expect(slice).toContain('backgroundThrottling: false')
    expect(indexSrc.includes(offscreenOnlyFrameApi)).toBe(false)
    const hits = filesUnder(__dirname).filter((path) => readText(path).includes(offscreenOnlyFrameApi))
    expect(hits).toEqual([])
  })
})
