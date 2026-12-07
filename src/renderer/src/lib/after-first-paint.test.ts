import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { afterFirstPaint } from './after-first-paint'

describe('afterFirstPaint', () => {
  it('does not run on the first frame and does run after the next one', () => {
    const frames: Array<() => void> = []
    let ran = 0
    afterFirstPaint(
      () => {
        ran += 1
      },
      (callback) => {
        frames.push(callback)
        return frames.length
      }
    )
    expect(ran).toBe(0)
    expect(frames).toHaveLength(1)
    frames.shift()?.()
    expect(ran).toBe(0)
    expect(frames).toHaveLength(1)
    frames.shift()?.()
    expect(ran).toBe(1)
  })

  it('a cancel before the second frame never runs the callback', () => {
    const frames: Array<() => void> = []
    let ran = 0
    const cancel = afterFirstPaint(
      () => {
        ran += 1
      },
      (callback) => {
        frames.push(callback)
        return frames.length
      }
    )
    frames.shift()?.()
    cancel()
    frames.shift()?.()
    expect(ran).toBe(0)
  })
})

function codeOnly(src: string): string {
  return src
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
}

describe('startup deferral', () => {
  const listen = codeOnly(readFileSync(join(__dirname, './listen-worker-host.ts'), 'utf8'))
  const views = codeOnly(readFileSync(join(__dirname, './lazy-views.ts'), 'utf8'))

  it('defers the Whisper model warm and the Shiki-bearing view chunks until after first paint', () => {
    expect(listen).toMatch(/afterFirstPaint\(\(\) => \{\s*void warm\(\)/)
    expect(listen).not.toMatch(/requestIdleCallback/)
    expect(views).toMatch(/afterFirstPaint\(/)
  })
})
