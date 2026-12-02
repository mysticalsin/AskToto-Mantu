import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function source(rel: string): string {
  return readFileSync(join(root, rel), 'utf8')
}

/**
 * Exports recomputed on 4d39ae09. Each name occurs once in the tree, on its
 * declaration, and no in-flight diff names it. Comment mentions do not count.
 */
describe('dead-code-4 removed exports', () => {
  it('drops operator helpers no caller imports', () => {
    const charts = source('operator/src/charts.ts')
    const motion = source('operator/client/motion.ts')
    const css = source('operator/src/spa/css.ts')
    expect(charts).not.toMatch(/export function sparklineArea\b/)
    expect(motion).not.toMatch(/export function setReducedMotionOverride\b/)
    expect(motion).not.toMatch(/export function press\b/)
    expect(motion).not.toMatch(/export function slideIn\b/)
    expect(motion).not.toMatch(/export function shimmer\b/)
    expect(motion).not.toMatch(/export function drawPath\b/)
    expect(motion).not.toMatch(/export function flip\b/)
    expect(motion).not.toMatch(/export function follow\b/)
    expect(motion).not.toMatch(/export function sequence\b/)
    expect(css).not.toContain('.is-shimmering')
    expect(css).not.toContain('metis-shimmer-sweep')
    expect(source('operator/src/render/detail-drawer.ts')).not.toContain('slideIn(')
    expect(source('operator/src/render/connectors-list.ts')).not.toContain('flip()')
  })

  it('keeps the operator helpers the client still calls', () => {
    const charts = source('operator/src/charts.ts')
    const motion = source('operator/client/motion.ts')
    expect(charts).toMatch(/export function sparklineLine\b/)
    expect(charts).toMatch(/export function bars\b/)
    expect(charts).toMatch(/export function choropleth\b/)
    expect(motion).toMatch(/export function reduceMotion\b/)
    expect(motion).toMatch(/export function countUp\b/)
    expect(motion).toMatch(/export function flash\b/)
    expect(motion).toMatch(/export function staggerIn\b/)
    expect(motion).toMatch(/export function beacon\b/)
    expect(motion).toMatch(/export function growBar\b/)
    expect(motion).toMatch(/export function pop\b/)
    expect(source('operator/src/spa/css.ts')).toContain('skeleton-pulse')
  })

  it('drops desktop exports nothing else names', () => {
    expect(source('src/renderer/src/lib/jarvis-orb.ts')).not.toContain('createJarvisObsidianOrb')
    expect(source('src/main/brain/second-pass-backfill.ts')).not.toMatch(/export function cancelSecondPassBackfill\b/)
    const runtime = source('src/main/llm/local-runtime.ts')
    expect(runtime).not.toMatch(/export function atCapacity\b/)
    expect(runtime).not.toMatch(/export const LOCAL_PARALLEL_SLOTS\b/)
    expect(source('src/main/logger.ts')).not.toContain('AUDIT_ARCHIVE_PATTERN')
    expect(source('scripts/qa/census/audit-counts.mjs')).not.toContain('AUDIT_ARCHIVE_PATTERN')
  })

  it('keeps the live neighbours of each removed desktop export', () => {
    expect(source('src/renderer/src/lib/jarvis-orb.ts')).toMatch(/export function createJarvisOrb\b/)
    expect(source('src/main/brain/second-pass-backfill.ts')).toMatch(/export function startSecondPassBackfill\b/)
    const runtime = source('src/main/llm/local-runtime.ts')
    expect(runtime).toMatch(/let activeStreamCount = 0/)
    expect(runtime).toMatch(/export function buildSpawnArgs\b/)
    const logger = source('src/main/logger.ts')
    expect(logger).toMatch(/export function auditChainTip\b/)
    expect(logger).toContain('/^audit-\\d+\\.log$/')
  })
})
