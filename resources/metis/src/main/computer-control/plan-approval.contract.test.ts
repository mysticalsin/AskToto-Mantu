import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * G97 (S-01): wiring CAP-24 later cannot bypass the owner's confirmation. Only the confirm path mints a plan approval,
 * only the production runtime runs the loop (with the shared store), and only the loop and the supervisor's
 * once-only replay of an already-dispatched act build an act envelope.
 */
const MAIN = join(__dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : []
  })
}

const files = sources(MAIN).map((f) => ({
  rel: relative(MAIN, f).replaceAll('\\', '/').replace(/\.ts$/, ''),
  text: readFileSync(f, 'utf8')
}))
const callers = (pattern: RegExp): string[] =>
  files
    .filter((f) => pattern.test(f.text))
    .map((f) => f.rel)
    .sort()

describe('computer-control plans run only with the owner confirmation (G97, S-01)', () => {
  it('only plan-confirm mints a plan approval', () => {
    expect(
      callers(/\bcomputerPlanApprovals\(\)\)?\.mint\(|approvals \?\? computerPlanApprovals\(\)\)\.mint\(/)
    ).toEqual(['computer-control/plan-confirm'])
    expect(callers(/\.mint\(\{\s*proposalId[\s\S]{0,80}planDigest/)).toEqual(['computer-control/plan-confirm'])
  })

  it('only the production runtime runs the loop, and it passes the shared approval store', () => {
    expect(callers(/\brunActionLoop\(/).filter((rel) => rel !== 'computer-control/action-loop')).toEqual([
      'computer-control/computer-control-runtime'
    ])
    const runtime = files.find((f) => f.rel === 'computer-control/computer-control-runtime')?.text ?? ''
    expect(runtime).toMatch(/approvals: computerPlanApprovals\(\)/)
  })

  it('only the loop and the supervisor replay build an act envelope', () => {
    expect(callers(/\bcomputerActEnvelope\(/).filter((rel) => rel !== 'computer-control/computer-control')).toEqual([
      'computer-control/action-loop',
      'computer-control/helper-supervisor'
    ])
  })
})
