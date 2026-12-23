import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '..')
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })

describe('readable without squinting', () => {
  it('has no text under 12px and none fainter than white/60', () => {
    const bad = sources(SRC).filter((file) => /text-\[(8|9|10|11)px\]|text-white\/(1|2|3|4|5)\d?\b/.test(readFileSync(file, 'utf8')))
    expect(bad).toEqual([])
  })

  it('says what it is doing while it reads, and lets the keyboard skip the header', () => {
    const app = readFileSync(join(SRC, 'App.tsx'), 'utf8')
    expect(app).toContain('Reading your meetings')
    expect(app).toContain('Still reading')
    expect(app).toContain('Skip to content')
  })
})
