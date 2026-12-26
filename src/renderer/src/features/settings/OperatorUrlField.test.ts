import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { OperatorUrlField } from './OperatorUrlField'

// An unset address calls no Operator. The cleared-by-IT copy appears only when notConfigured is set.
describe('Operator address field and the not-configured state', () => {
  const field = (value: string, notConfigured?: boolean): string =>
    renderToStaticMarkup(
      createElement(OperatorUrlField, {
        value,
        disabled: false,
        notConfigured,
        patch: (_p: Partial<PublicSettings>) => undefined
      })
    )

  it('shows the not-configured copy when the address is cleared', () => {
    const html = field('', true)
    expect(html).toContain('Not configured: no Operator is connected, so nothing is reported.')
    expect(html).toContain('Cleared by IT: no Operator is used.')
    expect(html).not.toContain('Leave empty to use')
    expect(html).toContain('Changing this address disconnects your licence')
  })

  it('explains that an unset address calls no Operator', () => {
    const html = field('')
    expect(html).not.toContain('Not configured')
    expect(html).not.toMatch(/workers\.dev/i)
    expect(html).toContain('Empty until an administrator sets an https:// Operator address.')
    expect(html).not.toContain('Cleared by IT')
    expect(html).toContain('Changing this address disconnects your licence')
  })

  it('names the Operator field and describes it without a compiled-in host', () => {
    const html = field('')
    expect(html).toContain('Operator URL')
    expect(html).toMatch(/<label[^>]*for="[^"]+"/)
    expect(html).toMatch(/aria-describedby="[^"]+"/)
    expect(html).not.toMatch(/workers\.dev/i)
    expect(html).toContain('Empty until an administrator sets an https:// Operator address.')
    expect(html).not.toContain('Leave empty to use')
  })

  it('describes a saved address with the licence sentence, not as empty or cleared', () => {
    for (const html of [field('https://operator.example.test'), field('https://operator.example.test', false)]) {
      expect(html).toContain('https://operator.example.test')
      expect(html).toContain('Changing this address disconnects your licence')
      expect(html).not.toContain('Empty until an administrator')
      expect(html).not.toContain('Cleared by IT')
      expect(html).not.toContain('Leave empty to use')
      expect(describedHelp(html)).toContain('Changing this address disconnects your licence')
      expect(describedHelp(html)).not.toContain('Empty until an administrator')
    }
  })

  it('trims a saved address before choosing the help sentence', () => {
    const html = field('  https://operator.example.test  ')
    expect(html).toContain('https://operator.example.test')
    expect(html).not.toContain('Empty until an administrator')
    expect(html).not.toContain('Cleared by IT')
    expect(html).toContain('Changing this address disconnects your licence')
  })

  it('does not call a non-empty address empty when the clear flag is also set', () => {
    const html = field('https://operator.example.test', true)
    expect(html).toContain('https://operator.example.test')
    expect(html).toContain('Changing this address disconnects your licence')
    expect(html).not.toContain('Empty until an administrator')
    expect(html).not.toContain('Cleared by IT: no Operator is used.')
    expect(html).not.toContain('nothing is reported')
  })

  it('does not call a non-https value empty while it still holds text', () => {
    const html = field('http://operator.example.test')
    expect(html).toContain('http://operator.example.test')
    expect(html).not.toContain('Empty until an administrator')
    expect(html).not.toContain('Cleared by IT')
  })

  it('still explains a whitespace-only value as empty, and as cleared only when the flag is set', () => {
    const blank = field('   ')
    expect(blank).toContain('Empty until an administrator sets an https:// Operator address.')
    expect(blank).not.toContain('Cleared by IT')
    const cleared = field('   ', true)
    expect(cleared).toContain('Cleared by IT: no Operator is used.')
    expect(cleared).not.toContain('Empty until an administrator')
  })
})

/** The span `aria-describedby` points at while the field is valid. */
function describedHelp(html: string): string {
  const described = html.match(/aria-describedby="([^"]+)"/)
  if (!described) return ''
  const id = described[1]
  const at = html.indexOf(`id="${id}"`)
  if (at < 0) return ''
  const open = html.lastIndexOf('<', at)
  const close = html.indexOf('</span>', at)
  if (open < 0 || close < 0) return ''
  return html.slice(html.indexOf('>', open) + 1, close)
}
