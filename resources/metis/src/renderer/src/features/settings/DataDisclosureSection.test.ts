import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DATA_DISCLOSURES, LEAVES_DEVICE_LABEL } from '@shared/data-disclosure'
import { DataDisclosureSection } from './DataDisclosureSection'

const html = renderToStaticMarkup(createElement(DataDisclosureSection))
const decoded = html
  .replace(/&quot;/g, '"')
  .replace(/&#x27;/g, "'")
  .replace(/&amp;/g, '&')

describe('Settings › Privacy › Your data (G83)', () => {
  it('renders one disclosure per DATA_DISCLOSURES row with title, stored, leaves device, kept, delete', () => {
    expect(html.match(/<details/g)?.length).toBe(DATA_DISCLOSURES.length)
    for (const row of DATA_DISCLOSURES) {
      expect(decoded).toContain(row.title)
      expect(decoded).toContain(row.storedAt)
      expect(decoded).toContain(LEAVES_DEVICE_LABEL[row.leavesDevice])
      expect(decoded).toContain(row.retention)
      expect(decoded).toContain(row.howToDelete)
    }
    for (const label of ['Reads', 'Stored', 'Leaves this device', 'Kept', 'Delete'])
      expect(html).toContain(`>${label}</dt>`)
  })

  it('each row is a native summary, so it is keyboard reachable with its title as the accessible name', () => {
    expect(html.match(/<summary/g)?.length).toBe(DATA_DISCLOSURES.length)
    expect(html).not.toMatch(/tabindex="-1"/)
  })

  it('custom-mcp row says the redacted question goes to opted-in tools, stdio runs locally and the guard is blind to it', () => {
    const row = DATA_DISCLOSURES.find((r) => r.id === 'custom-mcp')
    const text = `${row?.reads} ${row?.leavesDeviceDetail}`
    expect(text).toMatch(/question \(secrets removed\)/i)
    expect(text).toMatch(/never meeting content/i)
    expect(text).toMatch(/Use for Ask/)
    expect(text).toMatch(/stdio/i)
    expect(text).toMatch(/local process/i)
    expect(text).toMatch(/network guard does not see/i)
  })

  it('m365-research row names the scopes, the Graph host and how to disconnect, never a broad scope', () => {
    const row = DATA_DISCLOSURES.find((r) => r.id === 'm365-research')
    const text = `${row?.reads} ${row?.leavesDeviceDetail} ${row?.howToDelete}`
    for (const scope of ['Mail.Read', 'Calendars.Read', 'Files.Read']) expect(text).toContain(scope)
    expect(text).toContain('graph.microsoft.com')
    expect(text).toMatch(/Ask does not use Microsoft 365 in this version/)
    expect(text).toMatch(/not sent to graph\.microsoft\.com/)
    expect(text).toMatch(/Disconnect/)
    expect(text).not.toMatch(/\.All|ReadWrite|Sites\./)
  })

  it('shows no absolute path, home directory or store file name', () => {
    expect(decoded).not.toMatch(/(\/Users\/|C:\\|~\/)/)
    // Single plain words ('graph', 'logs') are ordinary copy; file-like names (a dot or a hyphen) must never show.
    const fileNames = DATA_DISCLOSURES.flatMap((row) => row.userDataEntries).filter((e) => /[.-]/.test(e))
    for (const name of fileNames) expect(decoded).not.toContain(name)
  })
})
