import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import * as prompts from './ApiKeyPrompt'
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

type Removed = (
  settings: {
    companyAiRemovedNotice?: boolean
    allowedProviders?: string[] | null
    provider?: string
    hasKeys?: Record<string, boolean>
  } | null,
  hidden: boolean,
  open: (tab: 'ai', notice: string) => void,
  patch: (p: object) => void
) => ReactElement<{ label: string; onOpen: () => void }> | null

describe('what the prompt says when there is no AI to use', () => {
  it('says the organization allows none, ahead of "Connect an AI"', () => {
    const connections = { hasKeys: {}, cliConnected: {}, allowedProviders: [] }
    const html = renderToStaticMarkup(<ApiKeyPrompt label="x" connections={connections} onOpen={() => {}} />)
    expect(html).toContain('Your organization allows no AI. Ask IT')
  })

  it('announces the Company AI removal once, with one click to the AI settings', () => {
    const removed = (prompts as unknown as { removedAiPrompt: Removed }).removedAiPrompt
    const open = vi.fn()
    const patch = vi.fn()
    expect(removed({ companyAiRemovedNotice: false }, false, open, patch)).toBeNull()
    const el = removed({ companyAiRemovedNotice: true }, false, open, patch)!
    expect(el.props.label).toBe('Company AI was removed. Connect an AI')
    el.props.onOpen()
    expect(open).toHaveBeenCalledWith('ai', expect.stringMatching(/^Connect an AI/))
    expect(patch).toHaveBeenCalledWith({ companyAiRemovedNotice: false })
  })

  it('names the provider that is selected now, so meeting text never moves without a word', () => {
    const removed = (prompts as unknown as { removedAiPrompt: Removed }).removedAiPrompt
    const open = vi.fn()
    const settings = { companyAiRemovedNotice: true, provider: 'openai', hasKeys: { openai: true } }
    const el = removed(settings, false, open, vi.fn())!
    expect(el.props.label).toBe('Company AI was removed. GPT · OpenAI is selected now')
    el.props.onOpen()
    expect(open).toHaveBeenCalledWith('ai', expect.stringContaining('GPT · OpenAI is selected now'))
  })
})
