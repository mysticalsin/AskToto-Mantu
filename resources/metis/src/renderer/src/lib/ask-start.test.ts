import { describe, expect, it } from 'vitest'
import { buildAskStart } from './ask-start'

describe('buildAskStart', () => {
  it('forwards routeOn, including the empty string that marks a fixed coach action', () => {
    expect(buildAskStart('1', { mode: 'answer', routeOn: '' }).routeOn).toBe('')
    expect(buildAskStart('1', { mode: 'answer', routeOn: 'why?' }).routeOn).toBe('why?')
  })

  it('leaves routeOn unset when the request has none', () => {
    expect(buildAskStart('1', { mode: 'answer' }).routeOn).toBeUndefined()
  })
})
