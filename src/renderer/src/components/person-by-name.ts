import type { PersonEntity } from '@shared/brain'

/** The person a promise names as its owner. Promises made before a rename still name the person as before. */
export function personIdByName(people: readonly PersonEntity[], name: string): string | undefined {
  const said = name.trim().toLowerCase()
  const is = (known: string): boolean => known.trim().toLowerCase() === said
  return (people.find((p) => is(p.name)) ?? people.find((p) => p.aliases.some(is)))?.id
}
