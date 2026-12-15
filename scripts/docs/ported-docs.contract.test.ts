/**
 * Public specs keep the allowed set, plus the overlay contract for the
 * top-center zone and Bar rest. Behaviour tests stay elsewhere.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const AREAS = [
  'overlay',
  'onboarding',
  'ask',
  'connectors',
  'listen',
  'meetings',
  'brain',
  'computer',
  'platform',
  'services'
]

const SPEC_ROOT_ENTRIES = [
  '001-dismiss-field-suggestion',
  '002-windows-intune-delivery',
  '003-friendly-app',
  'README.md',
  ...AREAS
]

const SKILLS = [
  'speckit-specify',
  'speckit-clarify',
  'speckit-plan',
  'speckit-tasks',
  'speckit-analyze',
  'speckit-implement',
  'speckit-converge',
  'speckit-checklist',
  'speckit-constitution'
]

describe('public specs keep the allowed set', () => {
  it('adopts the kit, area specs, and features 001 and 003', () => {
    expect(existsSync(join(root, 'specs/README.md'))).toBe(true)
    expect(existsSync(join(root, '.specify/memory/constitution.md'))).toBe(true)
    expect(existsSync(join(root, 'specs/001-dismiss-field-suggestion/spec.md'))).toBe(true)
    expect(existsSync(join(root, 'specs/001-dismiss-field-suggestion/plan.md'))).toBe(true)
    expect(existsSync(join(root, 'specs/001-dismiss-field-suggestion/tasks.md'))).toBe(true)
    expect(existsSync(join(root, 'specs/002-windows-intune-delivery/spec.md'))).toBe(true)
    expect(existsSync(join(root, 'specs/003-friendly-app/spec.md'))).toBe(true)
    for (const area of AREAS) {
      expect(existsSync(join(root, 'specs', area, 'spec.md')), area).toBe(true)
    }
    for (const skill of SKILLS) {
      expect(existsSync(join(root, '.specify/skills', skill, 'SKILL.md')), skill).toBe(true)
    }
    expect(
      readdirSync(join(root, 'specs'))
        .filter((name) => name !== '.DS_Store')
        .sort()
    ).toEqual([...SPEC_ROOT_ENTRIES].sort())
    const allowedDirs = new Set(SPEC_ROOT_ENTRIES.filter((name) => name !== 'README.md'))
    expect(dirNames(join(root, 'specs')).filter((name) => !allowedDirs.has(name))).toEqual([])
  })

  it('does not describe the four-step tour, settings sections, or blank endpoints', () => {
    const readme = read('specs/README.md')
    const feature = read('specs/003-friendly-app/spec.md')
    const onboarding = read('specs/onboarding/spec.md')
    const overlay = read('specs/overlay/spec.md')
    const ask = read('specs/ask/spec.md')
    const services = read('specs/services/spec.md')
    const platform = read('specs/platform/spec.md')
    for (const text of [readme, feature, onboarding, overlay, ask, services, platform]) {
      expect(text).not.toMatch(/Set up later/)
      expect(text).not.toMatch(/Account & AI/)
      expect(text).not.toMatch(/SHOW_BEYOND_MVP/)
      expect(text).not.toMatch(/Four-step/)
    }
    expect(onboarding).not.toMatch(/ONBOARDING-FR-24/)
    expect(onboarding).not.toMatch(/ONBOARDING-FR-25/)
    expect(onboarding).not.toMatch(/Skip setup/)
    expect(onboarding).toMatch(/No Skip/)
    expect(overlay).not.toMatch(/OVERLAY-FR-24/)
    expect(ask).not.toMatch(/ASK-FR-25/)
    expect(services).not.toMatch(/SERVICES-FR-24/)
    expect(services).not.toMatch(/SERVICES-FR-25/)
    expect(services).not.toMatch(/none ships, feature 002/)
    expect(platform).toMatch(/PLATFORM-FR-24/)
    expect(platform).not.toMatch(/ship no third-party endpoint/)
    expect(overlay).toMatch(/TOP_CENTER_HOVER_HALF_WIDTH_PX/)
    expect(overlay).toMatch(/150 px/)
    expect(overlay).toMatch(/never narrower than the physical notch/)
    expect(feature).toMatch(/top-center zone/)
    expect(feature).toMatch(/No Skip/)
  })

  it('has no email or tenant guid in the adopted specs', () => {
    const files = walk(join(root, 'specs')).concat(walk(join(root, '.specify')))
    expect(files.length).toBeGreaterThan(10)
    const bad: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      const rel = file.slice(root.length + 1)
      if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) bad.push(`${rel}:email`)
      if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) bad.push(`${rel}:uuid`)
    }
    expect(bad).toEqual([])
  })

  it('records decisions without an owner label', () => {
    const labelled: string[] = []
    for (const file of walk(join(root, 'specs'))) {
      if (!file.endsWith('.md')) continue
      const text = readFileSync(file, 'utf8')
      if (/Owner decision/i.test(text)) labelled.push(file.slice(root.length + 1))
    }
    expect(labelled).toEqual([])
    for (const area of AREAS) {
      expect(read(join('specs', area, 'spec.md'))).toMatch(
        /\| 2026-11-12 \| Decisions recorded; comment\/doc gaps fixed \|/
      )
    }
  })

  it('does not cite decision ids', () => {
    const prefix = 'D'
    const decisionId = new RegExp(`\\b${prefix}-[A-Z0-9]`)
    const labelled: string[] = []
    for (const file of walk(join(root, 'specs'))) {
      if (!file.endsWith('.md')) continue
      if (decisionId.test(readFileSync(file, 'utf8'))) labelled.push(file.slice(root.length + 1))
    }
    expect(labelled).toEqual([])
  })
})

describe('DESIGN.md matches the top-center zone, Bar rest, and live coach', () => {
  const design = read('DESIGN.md')

  it('reveals Hide and Island from the top-center zone, not the full top edge', () => {
    expect(design).toMatch(/TOP_CENTER_HOVER_HALF_WIDTH_PX/)
    expect(design).toMatch(/150 px/)
    expect(design).toMatch(/not the full top edge/)
    expect(design).toMatch(/never narrower than the physical notch/)
    expect(design).not.toMatch(/Width is the display `workArea\.width` \(full top edge/)
    expect(design).not.toMatch(/left, camera, or right/)
    expect(design).toMatch(/expands \*\*down\*\*/)
    expect(design).toMatch(/no fake notch/)
    expect(design).toMatch(/\*\*hide\*\* \(default\)/)
  })

  it('describes Bar rest as Circle by default or Sparkle, with no Full bar card', () => {
    expect(design).toMatch(/Circle \(`jakub`, thinking-orb, default\)/)
    expect(design).toMatch(/Sparkle \(`obsidian`, moving dots\)/)
    expect(design).toMatch(/No Full bar card/)
    expect(design).toMatch(/Never label it Obsidian/)
    expect(design).not.toMatch(/Full bar \(default\)/)
  })

  it('keeps live coach off until it is turned on, without the unported flows', () => {
    expect(design).toMatch(/## Live coach/)
    expect(design).toMatch(/with the switch off there is no window/)
    expect(design).toMatch(/No Skip/)
    expect(design).not.toMatch(/Skip setup/)
    const flow = read('docs/design/ONBOARDING-FLOW.md')
    expect(flow).toMatch(/No Skip/)
    expect(flow).not.toMatch(/Skip setup/)
    expect(design).not.toMatch(/SHOW_BEYOND_MVP/)
    expect(design).not.toMatch(/Account & AI/)
    expect(design).not.toMatch(/Set up later/)
    expect(design).not.toMatch(/Four-step/)
  })
})

function dirNames(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return []
    return [entry.name, ...dirNames(join(dir, entry.name))]
  })
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}
