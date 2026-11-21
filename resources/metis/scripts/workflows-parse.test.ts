import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// js-yaml is a transitive dependency of the builder toolchain; no YAML library is declared directly.
const require = createRequire(import.meta.url)
const { load } = require('js-yaml') as { load: (text: string) => unknown }

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> }
type Job = { uses?: string; steps?: Step[] }
type Workflow = { jobs?: Record<string, Job> }

const dir = join(__dirname, '..', '.github', 'workflows')
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
const parse = (file: string): Workflow => load(readFileSync(join(dir, file), 'utf8')) as Workflow
const stepsOf = (file: string): Step[] => Object.values(parse(file).jobs ?? {}).flatMap((job) => job.steps ?? [])

describe('every workflow is well-formed YAML with its jobs and steps intact', () => {
  it.each(files)('%s parses and each job has steps or calls a reusable workflow', (file) => {
    const jobs = parse(file).jobs ?? {}
    expect(Object.keys(jobs).length).toBeGreaterThan(0)
    for (const [name, job] of Object.entries(jobs)) {
      const ok = Array.isArray(job.steps) ? job.steps.length > 0 : typeof job.uses === 'string'
      expect([name, ok]).toEqual([name, true])
    }
  })

  it.each(['build.yml', 'packaged-smoke.yml'])('%s still builds the mac and the Windows package', (file) => {
    const runs = stepsOf(file).map((step) => step.run?.trim())
    expect(runs).toContain('npm run dist')
    expect(runs).toContain('npm run dist:win')
  })

  it.each(files)('%s keeps every runtime-asset cache key on its own line, never swallowing the next step', (file) => {
    const caches = stepsOf(file).filter(
      (step) => typeof step.with?.key === 'string' && /^runtime-assets-/.test(step.with.key)
    )
    for (const step of caches) {
      expect(step.with?.key).not.toMatch(/npm run|- run|- name|\n/)
      expect(String(step.with?.path)).not.toMatch(/llama|local-llm/)
    }
  })
})
