/**
 * Settings > About and release metadata carry version 2.20.0 (MF-103, QA-063).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AboutTab } from './AboutTab'

vi.mock('./SupportBundleSection', () => ({ UpdatesSection: () => null }))
vi.mock('./DiagnosticsSection', () => ({ DiagnosticsSection: () => null }))
vi.mock('./ProductReportSection', () => ({ ProductReportSection: () => null }))

const RELEASE = '2.20.0'
const root = join(__dirname, '../../../../../')

type Lock = { version: string; packages: { '': { version: string } } }

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as Lock
const nativeProject = readFileSync(join(root, 'native-app', 'project.yml'), 'utf8')

describe('Settings and release metadata report 2.20.0 (MF-103)', () => {
  it('sets package.json version to 2.20.0 with trailing zero', () => {
    expect(pkg.version).toBe(RELEASE)
    expect(pkg.version).not.toBe('2.12.1')
    expect(pkg.version).not.toBe('2.20')
    expect(pkg.version).not.toBe('2.2')
  })

  it('keeps both package-lock.json release fields in lockstep', () => {
    expect(lock.version).toBe(RELEASE)
    expect(lock.packages[''].version).toBe(RELEASE)
  })

  it('keeps native-app/project.yml MARKETING_VERSION in lockstep for macOS CI', () => {
    expect(nativeProject).toContain(`MARKETING_VERSION: "${RELEASE}"`)
  })

  it('renders Métis 2.20.0 in the About footer', () => {
    const html = renderToStaticMarkup(createElement(AboutTab))
    expect(html).toContain(`Métis ${RELEASE} · Mantu`)
    expect(html).not.toContain('Métis 2.12.1')
  })
})
