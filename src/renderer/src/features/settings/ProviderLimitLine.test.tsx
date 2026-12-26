import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerLimitLabel } from './ai-section-labels'
import { AiConnectCard } from '../../components/AiConnectCard'
import { limitRowFor, ProviderLimitLine } from './ProviderLimitLine'

const until = Date.now() + 5 * 60 * 60 * 1000
const found = [
  {
    key: 'claude-cli',
    label: 'Claude Code',
    installed: true,
    signedIn: true,
    askProvider: 'claude-cli',
    installHow: ''
  }
] as never
const cardSettings = {
  lastClickedCli: 'claude-cli',
  cliConnected: { 'claude-cli': true },
  allowedProviders: null,
  managedKeys: []
} as never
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

  it('the AI card shows the limit on the selected tool and keeps the AiSection wiring', () => {
    expect(readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')).toMatch(
      /const limited = settings\.unhealthyProviders/
    )
    const html = renderToStaticMarkup(
      <AiConnectCard
        settings={{ ...cardSettings, unhealthyProviders: rows }}
        patch={async () => ({}) as never}
        initialFound={found}
      />
    )
    expect(html).toContain('Limit reached')
    expect(html).toContain('data-provider-limit')
    expect(html).not.toContain('>Ready<')
  })
})

describe('Check again on a parked card', () => {
  it('shows a Check again control only when a re-check is offered', () => {
    const row = limitRowFor(rows, 'claude-cli')!
    expect(renderToStaticMarkup(<ProviderLimitLine row={row} onCheckAgain={async () => {}} />)).toContain('Check again')
    expect(renderToStaticMarkup(<ProviderLimitLine row={row} />)).not.toContain('Check again')
  })
  it('the AI card offers Check again on the parked tool, and says Connected when nothing is parked', () => {
    const parked = renderToStaticMarkup(
      <AiConnectCard
        settings={{ ...cardSettings, unhealthyProviders: rows }}
        patch={async () => ({}) as never}
        initialFound={found}
      />
    )
    expect(parked).toContain('Check again')
    const healthy = renderToStaticMarkup(
      <AiConnectCard settings={cardSettings} patch={async () => ({}) as never} initialFound={found} />
    )
    expect(healthy).toContain('Connected')
    expect(healthy).not.toContain('Check again')
    expect(healthy).not.toContain('Limit reached')
  })
})
