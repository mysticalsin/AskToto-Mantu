import { describe, expect, it } from 'vitest'
import { keepGainedOwners, withSavedOwners } from './recap-saved-owners'

const opened = '## Next steps\n- Send the contract | Due: Friday\n- Book the room'
const named = '## Next steps\n- Send the contract | Owner: Marie | Due: Friday\n- Book the room'

describe('an edit begun before the voices were named', () => {
  it('saves what was typed and keeps the owners gained since on the rows left alone', () => {
    const draft = `${opened}\n- Order lunch`
    expect(keepGainedOwners(draft, opened, named)).toBe(`${named}\n- Order lunch`)
  })

  it('leaves a row the person changed exactly as typed', () => {
    const draft = opened.replace('Due: Friday', 'Due: Monday')
    expect(keepGainedOwners(draft, opened, named)).toBe(draft)
  })

  it('does not put back an owner the person removed', () => {
    const draft = '## Next steps\n- Send the contract | Due: Friday\n- Book the room'
    expect(keepGainedOwners(draft, named, named)).toBe(draft)
  })
})

describe('two tasks with the same words', () => {
  it('never takes each other’s owner', () => {
    const rows = '- Send the report | Owner: Marie\n- Send the report | Owner: Paul'
    expect(withSavedOwners(rows, rows)).toBe(rows)
  })
})
