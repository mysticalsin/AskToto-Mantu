import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8')
const review = readFileSync(join(__dirname, '../Review.tsx'), 'utf8')
const COPY = 'Connect an AI provider to summarize.'

describe('keyless meeting summary', () => {
  it('names the missing provider in one sentence and offers Connect ahead of the generic failure', () => {
    const message = app.slice(app.indexOf('recapUnavailable={'), app.indexOf('onRecapSaved'))
    expect(message).toContain(`message: '${COPY}'`)
    expect(message).not.toContain('Could not start the answer.')
    expect(message).not.toContain('Your transcript is saved either way.')
    expect(message).not.toMatch(/—/)
    const connectAt = review.indexOf(': recapUnavailable ?')
    const errorAt = review.indexOf(': recap?.error ?')
    expect(connectAt).toBeGreaterThan(-1)
    expect(errorAt).toBeGreaterThan(-1)
    expect(connectAt).toBeLessThan(errorAt)
    const branch = review.slice(connectAt, review.indexOf(': recap?.error ?', connectAt))
    expect(branch).toContain('>Connect<')
    expect(branch).not.toMatch(/—/)
  })
})
