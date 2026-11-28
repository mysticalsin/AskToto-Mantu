import { describe, expect, it } from 'vitest'
import {
  cloudflareConnectMessage,
  openClaudeFolderMessage,
  openGraphMessage
} from './open-outcome-copy'

describe('open-outcome-copy: a refused open says so instead of doing nothing', () => {
  it('Claude folder: success is silent, a refusal names what to do', () => {
    expect(openClaudeFolderMessage({ ok: true, path: '/x/wiki' })).toBeNull()
    expect(openClaudeFolderMessage({ ok: false, path: '/x/wiki' })).toMatch(/not ready/i)
    expect(openClaudeFolderMessage({ ok: false, path: '/x/wiki', error: 'This could not be opened on this computer.' })).toBe(
      'This could not be opened on this computer.'
    )
    expect(openClaudeFolderMessage({ ok: false, path: '' })).toMatch(/sign in/i)
  })

  it('graph: an empty path means nothing opened', () => {
    expect(openGraphMessage('/x/graph.html')).toBeNull()
    expect(openGraphMessage('')).toMatch(/rebuild/i)
    expect(openGraphMessage('open-failed:This could not be opened on this computer.')).toBe(
      'This could not be opened on this computer.'
    )
  })

  it('Cloudflare: main error text wins, otherwise a plain retry line', () => {
    expect(cloudflareConnectMessage({ ok: true, href: 'https://x' })).toBeNull()
    expect(cloudflareConnectMessage({ ok: false, error: 'Operator URL is not set.' })).toBe('Operator URL is not set.')
    expect(cloudflareConnectMessage({ ok: false })).toMatch(/try again/i)
    expect(cloudflareConnectMessage(null)).toMatch(/try again/i)
  })

  it('no copy uses an em dash', () => {
    for (const s of [
      openClaudeFolderMessage({ ok: false, path: '' }),
      openClaudeFolderMessage({ ok: false, path: '/p' }),
      openGraphMessage(''),
      cloudflareConnectMessage(null)
    ])
      expect(s).not.toContain(String.fromCharCode(8212))
  })
})
