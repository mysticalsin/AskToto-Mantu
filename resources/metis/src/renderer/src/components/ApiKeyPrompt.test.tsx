import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { ApiKeyPrompt } from './ApiKeyPrompt'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

describe('ApiKeyPrompt (P5): a quiet inline action, not a banner', () => {
  const html = renderToStaticMarkup(<ApiKeyPrompt label="Add your Cloudflare · AI Gateway API key" onOpen={() => {}} />)

  it('is a real button carrying the label, discoverable by keyboard and screen reader', () => {
    expect(html).toMatch(/^<button type="button"/)
    expect(html).toContain('Add your Cloudflare · AI Gateway API key')
    expect(html).toContain('focus-ring')
    expect(html).toContain('data-api-key-prompt')
  })

  it('is not a full-width, primary-coloured strip', () => {
    expect(html).not.toMatch(/\bw-full\b|\bflex-1\b|\bjustify-center\b/)
    expect(html).not.toMatch(/bg-\[var\(--color-accent\)\]|text-white|hover:brightness/)
    expect(html).toMatch(/\bw-fit\b/)
    // A neutral glass surface so it stays legible over any desktop, not the accent fill.
    expect(html).toContain('bg-[var(--glass-fill-strong)]')
  })

  it('opens Settings through the handler it is given', () => {
    const onOpen = vi.fn()
    const el = ApiKeyPrompt({ label: 'Add your key', onOpen }) as ReactElement<{ onClick: () => void }>
    el.props.onClick()
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('App renders the component and no longer styles the prompt as a filled primary button', () => {
    const app = readAppSurface()
    expect(app).toMatch(/<ApiKeyPrompt\b/)
    expect(app).not.toContain('bg-[var(--color-accent)] px-3 py-1.5 text-[11px] font-medium text-white')
  })
})
