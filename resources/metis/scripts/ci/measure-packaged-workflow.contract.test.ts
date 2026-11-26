import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')
const workflow = readFileSync(join(root, '.github', 'workflows', 'build.yml'), 'utf8').replace(/\r\n/g, '\n')
const lines = workflow.split('\n')

function job(name: string): string {
  const start = lines.findIndex((line) => line === `  ${name}:`)
  expect(start, `job not found: ${name}`).toBeGreaterThan(-1)
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.length - line.trimStart().length <= 2) break
    body.push(line)
  }
  return body.join('\n')
}

describe.each([
  ['build-macos', 'release/mac-universal/Metis.app', 'metis-macos-measurements', 'npm run dist\n'],
  ['build-windows', 'release/win-unpacked/Metis.exe', 'metis-windows-measurements', 'npm run dist:win:appx']
])('build.yml %s measurement step (G90)', (name, appPath, artifact, packageStep) => {
  const text = job(name)

  it('runs measure-packaged on the packaged app after packaging, bound to the artifact', () => {
    const measure = text.indexOf('node scripts/qa/measure-packaged.mjs')
    expect(measure).toBeGreaterThan(-1)
    expect(measure).toBeGreaterThan(text.indexOf(packageStep.trim()))
    const command = text.slice(measure, text.indexOf('\n', measure))
    expect(command).toContain(appPath)
    expect(command).toContain('--installer')
    expect(command).toContain('--out measure-report/packaged-measurements.json')
    expect(command).toContain('--require-binding')
  })

  it('uploads the report even when the measurement fails, from a pinned action, with short retention', () => {
    const upload = text.slice(text.indexOf(`name: ${artifact}`) - 200, text.indexOf(`name: ${artifact}`) + 300)
    expect(upload).toMatch(/actions\/upload-artifact@[0-9a-f]{40}/)
    expect(upload).toContain('if: ${{ !cancelled() }}')
    expect(upload).toContain('path: measure-report/packaged-measurements.json')
    expect(upload).toContain('retention-days: 3')
  })

  it('adds no secrets to the measurement step', () => {
    const measure = text.indexOf('name: Measure packaged budgets')
    const step = text.slice(measure, text.indexOf('- uses:', measure))
    expect(step).not.toMatch(/secrets\./)
  })
})

describe('build.yml permissions stay read-only', () => {
  it('keeps top-level contents: read and grants nothing new', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m)
    expect(workflow).not.toMatch(/contents: write|id-token|pull-requests: write/)
  })
})
