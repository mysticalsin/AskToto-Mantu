import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkBrainHealth } from './health'

const roots: string[] = []
const page = (extra: string, body: string): string =>
  `---\ntype: "person"\ntitle: "Alex Morgan"\n${extra}---\n\n${body}\n`

async function vault(first: string, second: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'namesakes-'))
  roots.push(root)
  await mkdir(join(root, 'people'), { recursive: true })
  await writeFile(join(root, 'people/alex-morgan.md'), first)
  await writeFile(join(root, 'people/alex-morgan-2.md'), second)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('two people of one name', () => {
  it('stay two pages when their companies differ, and are still reported', async () => {
    const root = await vault(page('company: "Harbor"\n', 'First'), page('company: "Quarry"\n', 'Second'))
    const report = await checkBrainHealth(root, { fix: true })
    expect(await readFile(join(root, 'people/alex-morgan-2.md'), 'utf8')).toContain('Second')
    expect(await readFile(join(root, 'people/alex-morgan.md'), 'utf8')).not.toContain('Second')
    expect(report.items.some((item) => item.rule === 'duplicate')).toBe(true)
  })

  it('are joined with a line saying so when nothing tells them apart', async () => {
    const root = await vault(page('', 'First'), page('', 'Second'))
    await checkBrainHealth(root, { fix: true })
    const kept = await readFile(join(root, 'people/alex-morgan.md'), 'utf8')
    expect(kept).toContain('Second')
    expect(kept).toContain('Joined with another page of the same name')
    expect(kept).toContain('.metis/merged/people/alex-morgan-2.md')
  })
})
