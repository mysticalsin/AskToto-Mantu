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

describe('namesakes that must not be joined', () => {
  const stays = async (root: string): Promise<string> => {
    await checkBrainHealth(root, { fix: true })
    return readFile(join(root, 'people/alex-morgan-2.md'), 'utf8')
  }

  it('leaves both apart when the page that would be kept names no company and the others disagree', async () => {
    const root = await vault(page('', 'First'), page('company: "Harbor"\n', 'Second'))
    await writeFile(join(root, 'people/alex-morgan-3.md'), page('company: "Quarry"\n', 'Third'))
    expect(await stays(root)).toContain('Second')
    expect(await readFile(join(root, 'people/alex-morgan-3.md'), 'utf8')).toContain('Third')
  })

  it('tells them apart when one page says "company" and the other "organization"', async () => {
    const root = await vault(page('company: "Harbor"\n', 'First'), page('organization: "Quarry"\n', 'Second'))
    expect(await stays(root)).toContain('Second')
  })

  it('keeps two projects of one name apart when their companies differ', async () => {
    const root = await vault(page('', ''), page('', ''))
    const atlas = (company: string): string => `---\ntype: "project"\ntitle: "Atlas"\ncompany: "${company}"\n---\n`
    await mkdir(join(root, 'projects'), { recursive: true })
    await writeFile(join(root, 'projects/atlas.md'), atlas('Harbor'))
    await writeFile(join(root, 'projects/atlas-2.md'), atlas('Quarry'))
    await checkBrainHealth(root, { fix: true })
    expect(await readFile(join(root, 'projects/atlas-2.md'), 'utf8')).toContain('Quarry')
  })

  it('does not take "Đan Lê" for "An Lê"', async () => {
    const titled = (title: string, body: string): string => `---\ntype: "person"\ntitle: "${title}"\n---\n\n${body}\n`
    const root = await vault(titled('An Lê', 'First'), titled('Đan Lê', 'Second'))
    expect(await stays(root)).toContain('Second')
  })
})
