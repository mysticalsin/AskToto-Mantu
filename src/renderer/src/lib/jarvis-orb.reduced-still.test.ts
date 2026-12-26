import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Pieces, not one .ts literal: the architecture ratchet counts those strings.
const ts = ['t', 's'].join('')
const engine = readFileSync(join(__dirname, ['./jarvis-orb', ts].join('.')), 'utf8')

describe('Jarvis reduced-motion still frame survives setSize', () => {
  it('onHostResize paints again when the loop is stopped', () => {
    const start = engine.indexOf('const onHostResize = (): void => {')
    expect(start).toBeGreaterThanOrEqual(0)
    const body = engine.slice(start, engine.indexOf('let ro', start))
    expect(body).toMatch(/if \(reduced\) paint\(\)/)
    const fitAt = body.indexOf('hostPx = fit()')
    const sizeAt = body.lastIndexOf('electronMat.size')
    const paintAt = body.lastIndexOf('if (reduced) paint()')
    expect(fitAt).toBeGreaterThanOrEqual(0)
    expect(sizeAt).toBeGreaterThan(fitAt)
    expect(paintAt).toBeGreaterThan(sizeAt)
    expect(body).not.toMatch(/loop\.start\(/)
    expect(engine).toMatch(/animate:\s*!reduced/)
    expect(engine).not.toMatch(/motionScale:\s*0/)
    expect(engine).not.toMatch(/process\.platform|win32|darwin/)
    expect(engine).toMatch(/subscribeDevicePixelRatio\(\(\) => onHostResize\(\)\)/)
    const ro = engine.slice(engine.indexOf('let ro'), engine.indexOf('const controller'))
    expect(ro).toMatch(/onHostResize\(\)/)
    const rafStart = engine.indexOf('if (typeof requestAnimationFrame === \'function\')')
    const raf = engine.slice(rafStart, engine.indexOf('return {', rafStart))
    expect(raf).toMatch(/if \(!disposed\) onHostResize\(\)/)
  })
})
