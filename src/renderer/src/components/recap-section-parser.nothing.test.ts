import { describe, expect, it } from 'vitest'
import { isEmptyRecapBody, parseActionItems } from './recap-section-parser'

describe('a task list that says it is empty', () => {
  it('shows no task card', () => {
    for (const body of ['- N/A', '- None.', '- Aucune', '- Néant', '- s/o', '- -', '- Rien à signaler']) {
      expect(isEmptyRecapBody(body)).toBe(true)
      expect(parseActionItems(body)).toEqual([])
    }
  })

  it('keeps a task that only contains such a word', () => {
    expect(parseActionItems('- Replace every N/A cell\n- None').map((item) => item.task)).toEqual([
      'Replace every N/A cell'
    ])
  })
})
