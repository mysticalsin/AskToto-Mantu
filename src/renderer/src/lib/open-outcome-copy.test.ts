import { describe, expect, it } from 'vitest'
import { openClaudeFolderMessage, openGraphMessage } from './open-outcome-copy'

describe('open-outcome-copy: a refused open says so instead of doing nothing', () => {
  it('Claude folder: success is silent, a refusal names what to do', () => {
    expect(openClaudeFolderMessage({ ok: true, path: '/x/wiki' })).toBeNull()
    expect(openClaudeFolderMessage({ ok: false, path: '/x/wiki' })).toMatch(/not ready/i)
    expect(openClaudeFolderMessage({ ok: false, path: '' })).toMatch(/sign in/i)
  })

  it('graph: an empty path means nothing opened', () => {
    expect(openGraphMessage('/x/graph.html')).toBeNull()
    expect(openGraphMessage('')).toMatch(/rebuild/i)
  })

  it('no copy uses an em dash', () => {
    for (const s of [
      openClaudeFolderMessage({ ok: false, path: '' }),
      openClaudeFolderMessage({ ok: false, path: '/p' }),
      openGraphMessage('')
    ])
      expect(s).not.toContain(String.fromCharCode(8212))
  })
})
