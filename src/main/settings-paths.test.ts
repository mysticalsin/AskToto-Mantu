/** A message that sends someone to a Settings place must name one that exists. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DEAD =
  /(?<!System )Settings (?:→|->|>) (?:CLI Integration|AI & Connections|Calendar|Audio|Identity|Coach|Advanced|Connect Dust|Mantu Intelligence)/

const src = join(__dirname, '..')

describe('Settings directions in user-facing text', () => {
  it('name only places that exist', () => {
    const dead: string[] = []
    for (const root of ['main', 'renderer/src', 'shared']) {
      for (const file of readdirSync(join(src, root), { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(file) || /\.(test|spec)\./.test(file)) continue
        readFileSync(join(src, root, file), 'utf8')
          // A Windows checkout ends lines with CRLF, and a stray \r would stop the comment strip below from matching.
          .split(/\r?\n/)
          .forEach((line, i) => {
            // Comments are for developers; only strings and markup reach a person.
            const code = line.replace(/^\s*(?:\/\/|\*|\/\*|\{\/\*).*$/, '').replace(/\s\/\/ .*$/, '')
            if (DEAD.test(code)) dead.push(`${root}/${file}:${i + 1}`)
          })
      }
    }
    expect(dead).toEqual([])
  })
})
