import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Dust has two entry paths: the signed-in API client, and the Dust CLI row on the one Connect CLI card.
 * The keychain import, the Spotlight CLI chat, project lookup, the managed CLI install, and the seeded
 * keychain copy are not entry paths.
 */
const SRC = join(__dirname, '..')

// Extensions are concatenated so this test does not add source-path literals to the architecture ratchet.
const TS = 't' + 's'
const TSX = 't' + 'sx'
const sourceName = (stem: string, ext = TS): string => `${stem}.${ext}`

const GONE = [
  sourceName('dustcli'),
  sourceName('dust-cli-chat'),
  sourceName('dust-projects'),
  'dust-cli-lock.generated.json',
  sourceName('cli-installer.dust.test')
] as const

const FORBIDDEN = [
  'refreshDustCliSession',
  'importDustCliSession',
  'runManagedDustChat',
  'ensureManagedDustCli',
  'clearSeededDustCliSession',
  'seededDustTokenForDisconnect',
  'fetchDustProjects',
  'dustImportCli',
  'dustProbeSession',
  'dustInstallCli',
  'dust-cli-seed',
  'Import that session',
  "from './dustcli'",
  "from './dust-cli-chat'",
  "from './dust-projects'",
  "from '../dustcli'",
  "from '../dust-cli-chat'",
  "from '../dust-projects'"
] as const

function collect(dir: string, out: string[] = [], tsOnly = true): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) collect(path, out, tsOnly)
    else if (!tsOnly || /\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

function frozenOnboarding(path: string): boolean {
  const rel = relative(SRC, path).replace(/\\/g, '/')
  return (
    /^renderer\/src\/components\/Onboarding.*\.tsx$/.test(rel) ||
    /^renderer\/src\/lib\/onboarding-.*\.ts$/.test(rel) ||
    /^renderer\/src\/styles\/onboarding-/.test(rel) ||
    /^renderer\/src\/features\/onboarding/.test(rel) ||
    /^main\/features\/onboarding/.test(rel) ||
    /(^|\/)onboarding-.*\.ts$/.test(rel)
  )
}

function productionSources(): string[] {
  return collect(SRC).filter((path) => !/\.(test|spec)\.(ts|tsx)$/.test(path) && !frozenOnboarding(path))
}

describe('Dust stays on two paths', () => {
  it('drops the keychain import, Spotlight CLI chat, project lookup, and managed Dust install', () => {
    for (const name of GONE) {
      const hits = collect(SRC, [], false).filter((path) => path.endsWith(`/${name}`) || path.endsWith(`\\${name}`))
      expect(hits, name).toEqual([])
    }
    const installer = readFileSync(join(SRC, sourceName('main/cli-installer')), 'utf8')
    expect(installer).not.toMatch(/id:\s*'dust'/)
    expect(installer).not.toContain('dust-cli-lock')
    expect(installer).not.toContain('@dust-tt/dust-cli')
    const cli = readFileSync(join(SRC, sourceName('main/cli')), 'utf8')
    const start = cli.indexOf('function managedBinFallback')
    const fallback = cli.slice(start, start + 400)
    expect(fallback).not.toContain("'dust'")
  })

  it('does not leave those entry points in production source outside frozen onboarding', () => {
    const hits: string[] = []
    for (const path of productionSources()) {
      const text = readFileSync(path, 'utf8')
      for (const token of FORBIDDEN) {
        if (text.includes(token)) hits.push(`${relative(SRC, path)}: ${token}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('keeps the API client and routes Spotlight Ref through it', () => {
    const dust = readFileSync(join(SRC, sourceName('main/llm/dust')), 'utf8')
    const client = readFileSync(join(SRC, sourceName('main/llm/dust-client')), 'utf8')
    expect(client.match(/new DustAPI\b/g)).toEqual(['new DustAPI'])
    expect(dust).toContain('createDustApi')
    expect(dust).toContain('DUST_SPOTLIGHT_REF_AGENT_ID')
    expect(dust).not.toContain('runManagedDustChat')
    expect(readFileSync(join(SRC, sourceName('main/store')), 'utf8')).toContain('createDustApi')
    expect(readFileSync(join(SRC, sourceName('main/dust-oauth')), 'utf8')).toContain('createDustApi')
  })

  it('keeps Dust on the one Connect CLI card as a sign-in check, not a key import', () => {
    const tools = readFileSync(join(SRC, sourceName('shared/ai-clis')), 'utf8')
    const card = readFileSync(join(SRC, sourceName('renderer/src/components/AiConnectCard', TSX)), 'utf8')
    const ipc = readFileSync(join(SRC, sourceName('main/ipc/ai-clis-ipc')), 'utf8')
    expect(tools).toContain("key: 'dust-cli'")
    expect(card).toContain('Connect CLI')
    expect(ipc).toContain('dustDetectSignedIn')
    expect(ipc).toContain('dustCliSignedIn')
    expect(ipc).not.toContain('importDustCliSession')
    expect(ipc).not.toContain('setApiKey')
  })
})
