import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProviderLogo, ProviderLogoOrb, type BrandLogoId } from './ProviderLogo'

const ALL_IDS: BrandLogoId[] = [
  'deepseek',
  'dust',
  'dust-cli',
  'anthropic',
  'claude-cli',
  'openai',
  'codex-cli',
  'gemini',
  'gemini-cli',
  'mistral',
  'grok',
  'grok-cli',
  'cursor-cli',
  'cloudflare',
  'nvidia',
  'groq',
  'openrouter',
  'kimi',
  'minimax',
  'custom',
  'local'
]

describe('ProviderLogo and ProviderLogoOrb', () => {
  it('renders a dedicated SVG brand mark with zero hex literals for every provider and CLI', () => {
    for (const id of ALL_IDS) {
      const svg = renderToStaticMarkup(createElement(ProviderLogo, { id }))
      expect(svg, id).toContain('<svg')
      expect(svg, id).toContain(`data-provider-logo="${id}"`)
      expect(svg, id).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

      const orb = renderToStaticMarkup(createElement(ProviderLogoOrb, { id }))
      expect(orb, id).toContain(`data-provider-orb="${id}"`)
      expect(orb, id).toContain('rounded-full')
      expect(orb, id).toContain('<svg')
    }
    const mistralSvg = renderToStaticMarkup(createElement(ProviderLogo, { id: 'mistral' }))
    expect(mistralSvg).toContain('fill-rule="evenodd"')
    expect(mistralSvg).not.toContain('clip-rule="evenodd"')
  })
})
