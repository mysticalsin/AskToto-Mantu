import { describe, expect, it } from 'vitest'
import type { PersonEntity } from '@shared/brain'
import { personIdByName } from './person-by-name'

const person = (id: string, name: string, aliases: string[] = []): PersonEntity =>
  ({ id, name, aliases }) as PersonEntity

describe('personIdByName', () => {
  it('finds a renamed person by the name an older promise gives', () => {
    const people = [person('ada-able', 'Ada Able'), person('quentin-vale', 'Quentin Vale-Reed', ['Quentin Vale'])]
    expect(personIdByName(people, 'Quentin Vale')).toBe('quentin-vale')
    expect(personIdByName(people, ' quentin vale-reed ')).toBe('quentin-vale')
  })

  it('prefers the person who carries the name today', () => {
    const people = [person('sam-one', 'Sam North', ['Sam Hill']), person('sam-two', 'Sam Hill')]
    expect(personIdByName(people, 'Sam Hill')).toBe('sam-two')
  })

  it('names nobody for "you", "them" or a stranger', () => {
    const people = [person('ada-able', 'Ada Able')]
    for (const by of ['you', 'them', 'Ada', '']) expect(personIdByName(people, by)).toBeUndefined()
  })
})
