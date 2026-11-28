import { describe, expect, it } from 'vitest'
import { odooConnectionDesc } from './ProductConnections'

describe('Odoo connection card', () => {
  it('does not say a server is already there before one is added', () => {
    expect(odooConnectionDesc(false)).toBe(
      'Nothing is sent until you add an Odoo server. Nothing sends itself.'
    )
    expect(odooConnectionDesc(false)).not.toContain('your Odoo MCP server')
  })

  it('names the server once it is connected', () => {
    expect(odooConnectionDesc(true)).toBe(
      'Sends through your Odoo MCP server. Nothing sends itself.'
    )
  })
})
