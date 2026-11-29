import { describe, expect, it } from 'vitest'
import * as modes from './ModePicker'
import * as screen from './ScreenPermissionRow'
import * as ui from './ui'

/**
 * Unused overlay exports removed on a457be31. The settings Repair action stays in
 * ScreenPermissionRow. These checks live here so the node tests project does not parse JSX.
 */
describe('dead-code-3 unused overlay exports', () => {
  it('drops exports nothing renders', () => {
    expect(ui).not.toHaveProperty('IconButton')
    expect(modes).not.toHaveProperty('ModeIndicator')
    expect(screen).not.toHaveProperty('ScreenRepairButton')
  })

  it('keeps the live export next to each removed one', () => {
    expect(ui).toHaveProperty('Chip')
    expect(modes).toHaveProperty('ModePicker')
    expect(screen).toHaveProperty('PermissionDot')
    expect(screen).toHaveProperty('ScreenPermissionRow')
  })
})
