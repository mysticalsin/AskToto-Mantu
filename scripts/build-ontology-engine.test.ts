import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeOntologyEngineInputHash } from './build-ontology-engine.mjs'

const dirs: string[] = []

function engineFixture(): { root: string; engine: string } {
  const root = mkdtempSync(join(tmpdir(), 'ontology-hash-'))
  dirs.push(root)
  const engine = join(root, 'native', 'ontology-engine')
  mkdirSync(join(engine, 'src'), { recursive: true })
  writeFileSync(join(engine, 'Cargo.toml'), '[package]\nname = "ontology-engine"\n')
  writeFileSync(join(engine, 'Cargo.lock'), '# lock\n')
  writeFileSync(join(engine, 'src', 'main.rs'), 'mod hindsight;\nfn main() {}\n')
  writeFileSync(join(engine, 'src', 'json.rs'), '// json\n')
  writeFileSync(join(engine, 'src', 'ontology.rs'), '// ontology\n')
  writeFileSync(join(engine, 'src', 'hindsight.rs'), 'pub fn recall() -> u32 { 1 }\n')
  return { root, engine }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('build-ontology-engine input hash', () => {
  it('004-US5-AS1: changes when hindsight.rs changes, so the cached binary is rebuilt', () => {
    const { root, engine } = engineFixture()
    const before = computeOntologyEngineInputHash(engine, root)
    writeFileSync(join(engine, 'src', 'hindsight.rs'), 'pub fn recall() -> u32 { 2 }\n')
    expect(computeOntologyEngineInputHash(engine, root)).not.toBe(before)
  })

  it('004-US5-AS1: changes when a new Rust module is added under src/', () => {
    const { root, engine } = engineFixture()
    const before = computeOntologyEngineInputHash(engine, root)
    writeFileSync(join(engine, 'src', 'extra.rs'), 'pub fn extra() {}\n')
    expect(computeOntologyEngineInputHash(engine, root)).not.toBe(before)
  })

  it('004-US5-AS1: changes when a Rust file in a nested module folder changes', () => {
    const { root, engine } = engineFixture()
    mkdirSync(join(engine, 'src', 'graph'), { recursive: true })
    writeFileSync(join(engine, 'src', 'graph', 'mod.rs'), 'pub fn walk() -> u32 { 1 }\n')
    const before = computeOntologyEngineInputHash(engine, root)
    writeFileSync(join(engine, 'src', 'graph', 'mod.rs'), 'pub fn walk() -> u32 { 2 }\n')
    expect(computeOntologyEngineInputHash(engine, root)).not.toBe(before)
  })

  it('is stable when nothing changes', () => {
    const { root, engine } = engineFixture()
    expect(computeOntologyEngineInputHash(engine, root)).toBe(computeOntologyEngineInputHash(engine, root))
  })
})
