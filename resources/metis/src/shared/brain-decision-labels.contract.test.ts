import { describe, expect, it } from 'vitest'
import { OBJECTION_CATEGORIES } from './brain-opportunity'
import { DECISION_CATEGORY_LABELS, localDay } from './brain-decision'
import * as labels from './brain-decision-labels'

/**
 * The Intelligence bundle imports the decision labels and localDay. brain-decision.ts pulls zod, which
 * intelligence/package.json does not list, so those two live in a module that imports nothing. That import
 * boundary is enforced by dependency-cruiser (`npm run check:layering`: ff01-decision-labels-import-nothing
 * and ff01-intelligence-imports-zod-decision-module), not by reading source here.
 */
describe('brain-decision-labels', () => {
  it('has a label for every objection category and nothing else', () => {
    expect(Object.keys(labels.DECISION_CATEGORY_LABELS).sort()).toEqual([...OBJECTION_CATEGORIES].sort())
  })

  it('has a non-empty plain label for each category', () => {
    for (const category of OBJECTION_CATEGORIES) expect(labels.DECISION_CATEGORY_LABELS[category].trim()).not.toBe('')
  })

  it('is what brain-decision re-exports', () => {
    expect(DECISION_CATEGORY_LABELS).toBe(labels.DECISION_CATEGORY_LABELS)
    expect(localDay).toBe(labels.localDay)
  })

  it('exports exactly the labels and the day helper', () => {
    expect(Object.keys(labels).sort()).toEqual(['DECISION_CATEGORY_LABELS', 'localDay'])
  })
})
