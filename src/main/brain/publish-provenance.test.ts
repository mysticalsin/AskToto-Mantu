import { describe, expect, it } from 'vitest'
import type { ProvenanceState } from '@shared/brain'
import { factRow, renderNonNumeric } from './publish-provenance'

const row = (state: ProvenanceState): string =>
  factRow(
    'Role',
    renderNonNumeric(
      { value: 'CTO', source_file: '', date: '2026-11-14', confidence: 'EXTRACTED', state, superseded: [] },
      new Set()
    ),
    String
  )

describe('a published fact without a recorded meeting', () => {
  it('reads "edited by you" only when a person typed it', () => {
    expect(row('edited')).toBe('| Role | CTO | edited by you (2026-11-14) |')
    expect(row('pinned')).toBe('| Role | CTO | edited by you (2026-11-14) |')
    expect(row('extracted')).toBe('| Role | CTO | source not recorded (2026-11-14) |')
  })
})
