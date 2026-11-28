import { describe, expect, it } from 'vitest'
import { companyKnowledgeStatus, safeCompanyLine } from './company-knowledge-copy'

describe('company knowledge status line', () => {
  it('stays off until a connection is added, and never shows an address', () => {
    expect(companyKnowledgeStatus('Off')).toBe('Off until you add a company knowledge connection.')
    expect(companyKnowledgeStatus('')).toBe('Company knowledge is unavailable.')
    expect(safeCompanyLine('Connected. Company knowledge is read-only until you share a page.')).toBe(
      'Connected. Company knowledge is read-only until you share a page.'
    )
    expect(safeCompanyLine('see https://files.example/mcp')).toBe('Company knowledge is unavailable.')
    expect(safeCompanyLine(`x${'y'.repeat(240)}`)).toBe('Company knowledge is unavailable.')
    expect(companyKnowledgeStatus(undefined as unknown as string)).toBe('Company knowledge is unavailable.')
  })
})