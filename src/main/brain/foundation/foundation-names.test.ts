import { describe, it, expect } from 'vitest'
import { slugifyConcept } from './slug'

describe('page names', () => {
  it('keeps two names apart when their letters are not Latin', () => {
    const names = ['王伟', '李娜', 'Анна Ли', 'Anna 王', 'Anna 李']
    const slugs = names.map(slugifyConcept)
    expect(new Set(slugs).size).toBe(names.length)
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })

  it('leaves a Latin name on the page it already has', () => {
    expect(slugifyConcept('Adèle Roy')).toBe('adele-roy')
    expect(slugifyConcept('Søren Li')).toBe('s-ren-li')
    // A curly apostrophe typed as a letter is not another script.
    expect(slugifyConcept('Liam O\u02BCBrien')).toBe('liam-o-brien')
  })
})
