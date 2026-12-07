import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'

describe('Dust card copy', () => {
  it('shows names only: no raw ids, workspace id or reference to numbered steps', () => {
    const { text } = readModuleSource(__dirname, './DustSetup')
    for (const banned of [
      '?? spotlightAgent)',
      '|| agent}',
      '|| thinkAgent',
      '`Workspace ${',
      'finish steps',
      'Spotlight Ref agent'
    ]) {
      expect(text, banned).not.toContain(banned)
    }
  })
})
