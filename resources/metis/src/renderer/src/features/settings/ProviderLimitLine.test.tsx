import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerLimitLabel } from './ai-section-labels'
import { limitRowFor, ProviderLimitLine } from './ProviderLimitLine'

const until = Date.now() + 5 * 60 * 60 * 1000
const rows = [{ provider: 'claude-cli', reason: 'usage-cap', until, error: '', since: 0 }] as never

describe('provider card limit line: one source of truth with Backups & limits', () => {
  it('finds the row for the card provider only', () => {
    expect(limitRowFor(rows, 'claude-cli')?.until).toBe(until)
    expect(limitRowFor(rows, 'codex-cli')).toBeNull()
    expect(limitRowFor(undefined, 'claude-cli')).toBeNull()
  })

  it('shows the same phrase Backups & limits shows, including the reset time', () => {
    const row = limitRowFor(rows, 'claude-cli')!
    const html = renderToStaticMarkup(<ProviderLimitLine row={row} />)
    expect(html).toContain(providerLimitLabel(row))
    expect(html).toMatch(/resets/)
    expect(html).toContain('data-provider-limit')
  })

  it('renders nothing for a healthy provider', () => {
    expect(renderToStaticMarkup(<ProviderLimitLine row={null} />)).toBe('')
  })

  it('AiSection wires the line on the CLI cards from settings.unhealthyProviders', () => {
    const src = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    expect(src).toMatch(/limitRowFor\(settings\.unhealthyProviders, id\)/)
    expect(src).toMatch(/const limited = settings\.unhealthyProviders/)
  })
})

describe('Check again on a parked card', () => {
  it('shows a Check again control only when a re-check is offered', () => {
    const row = limitRowFor(rows, 'claude-cli')!
    expect(renderToStaticMarkup(<ProviderLimitLine row={row} onCheckAgain={async () => {}} />)).toContain('Check again')
    expect(renderToStaticMarkup(<ProviderLimitLine row={row} />)).not.toContain('Check again')
  })
  it('AiSection wires it to the zero-token session check, and the Active pill follows the limit', () => {
    const src = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    expect(src).toMatch(/onCheckAgain=\{\(\) => window\.toto\.cliTest\(id\)/)
    expect(src).toMatch(/limitRow \? 'Limit reached' : 'Active'/)
  })
})
