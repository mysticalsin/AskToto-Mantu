/**
 * Settings → About shows the release recorded in package.json.
 * The owner asked for 2.20.0, including the trailing zero (not 2.2 and not 2.20).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AboutTab } from './AboutTab'

vi.mock('./SupportBundleSection', () => ({ UpdatesSection: () => null }))
vi.mock('./DiagnosticsSection', () => ({ DiagnosticsSection: () => null }))

const RELEASE = '2.20.0'
const root = join(import.meta.dirname, '../../../../../')

type Lock = { version: string; packages: { '': { version: string } } }

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as Lock

describe('Settings shows release 2.20.0', () => {
  it('keeps the trailing zero in package.json', () => {
    expect(pkg.version).toBe(RELEASE)
    expect(pkg.version).not.toBe('2.2')
    expect(pkg.version).not.toBe('2.20')
    expect(pkg.version).not.toBe('2.12.1')
  })

  it('keeps both lockfile release fields on 2.20.0', () => {
    expect(lock.version).toBe(RELEASE)
    expect(lock.packages[''].version).toBe(RELEASE)
    expect(lock.version).toBe(pkg.version)
  })

  it('prints Métis 2.20.0 in the About footer', () => {
    const html = renderToStaticMarkup(createElement(AboutTab))
    expect(html).toContain(`Métis ${RELEASE} · Mantu`)
    expect(html).not.toContain('Métis 2.12.1')
    expect(html).not.toContain('Métis 2.2 ·')
    expect(html).not.toContain('aria-hidden="true">Métis')
  })

  it('names the mac and windows update artifacts for 2.20.0', () => {
    const meta = readFileSync(join(root, 'scripts/check-update-metadata.mjs'), 'utf8')
    expect(meta).toContain('top.version !== expectedVersion')
    expect(meta).toContain("JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version")
    expect(`Metis-${pkg.version}.zip`).toBe(`Metis-${RELEASE}.zip`)
    expect(`Metis-Setup-${pkg.version}.exe`).toBe(`Metis-Setup-${RELEASE}.exe`)
  })
})
