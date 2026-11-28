import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'
import { METRIC_DEFINITIONS, RESPONSIVENESS_IPC } from '@shared/responsiveness-metrics'
import { validSettingsKeysOnly } from '../fresh-lean-speech-defaults'

/**
 * Provider hedging and the classifier intervention channel are removed.
 * An ask has one provider attempt chain (failover, park, and health stay).
 * Quiet deferral, auto-answer, and instant suggestions stay; they do not race a second model
 * and they do not report metrics:intervention-shadow.
 */

const repo = join(__dirname, '..', '..', '..')
const tsExt = '.' + 'ts'
const tsxExt = '.' + 'tsx'
const selfName = 'hedging-intervention-removal.contract.test' + tsExt

const NEEDLES = [
  'resilience.hedge',
  's.resilience?.hedge',
  'HedgeRace',
  'HEDGE_DELAY_MS',
  'HEDGE_DELAY_SUGGEST_MS',
  'hedgeEligible',
  'startHedgeLeg',
  'canHedgePrimary',
  'hedge: z.boolean',
  'hedge: true',
  'hedge: false',
  'metrics:intervention-shadow',
  'reportInterventionShadow',
  'InterventionPolicy',
  'noClassifier',
  'Race a backup provider',
  'race a backup provider',
  "from './llm/hedge'",
  'hedgeTimer',
  'markHedgeStarted',
  'setHedgeStarter',
  'The hedged race',
  'hedge + local-cloud boundary',
  'real hedge ownership'
]

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'out') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      walk(path, out)
      continue
    }
    if (name === selfName || /\.(test|spec)\./.test(name)) continue
    if (name.endsWith(tsExt) || name.endsWith(tsxExt) || name.endsWith('.md')) out.push(path)
  }
}

function productFiles(): string[] {
  const files: string[] = []
  walk(join(repo, 'src'), files)
  walk(join(repo, 'specs'), files)
  files.push(join(repo, 'docs', 'PROVIDER-ROUTING-POLICY.md'))
  files.push(join(repo, 'docs', 'NETWORK-EGRESS.md'))
  files.push(join(repo, 'docs', 'RELEASE-NOTES-2.12.md'))
  files.push(join(repo, 'README.md'))
  files.push(join(repo, 'electron-builder.yml'))
  return files
}

describe('hedging and the intervention classifier channel are gone', () => {
  it('does not load a hedge module or the classifier policy', () => {
    expect(existsSync(join(__dirname, 'hedge' + tsExt))).toBe(false)
    expect(existsSync(join(__dirname, '..', '..', 'shared', 'kernel', 'intervention-policy' + tsExt))).toBe(false)
  })

  it('keeps quiet-mode deferral, which is not the classifier', async () => {
    const deferral = await import('../../shared/intervention-deferral')
    expect(typeof deferral.initialDeferral).toBe('function')
    expect(typeof deferral.stepDeferral).toBe('function')
  })

  it('drops a stored hedge key and keeps the other resilience settings', () => {
    expect(DEFAULT_SETTINGS.resilience).toEqual({
      preferFreeOnExhaustion: true,
      budgetPreempt: true
    })
    const cases: unknown[] = [true, false, 'yes', null, 0, 1, {}, [], '', undefined]
    for (const hedge of cases) {
      const parsed = SettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        provider: 'anthropic',
        resilience: { preferFreeOnExhaustion: false, budgetPreempt: true, hedge }
      })
      expect(parsed.success, JSON.stringify(hedge)).toBe(true)
      if (!parsed.success) continue
      expect(parsed.data.provider).toBe('anthropic')
      expect(parsed.data.resilience).toEqual({ preferFreeOnExhaustion: false, budgetPreempt: true })
      expect(Object.keys(parsed.data.resilience)).toEqual(['preferFreeOnExhaustion', 'budgetPreempt'])
    }
  })

  it('drops hedge when resilience is otherwise empty or missing', () => {
    const empty = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, resilience: { hedge: true } })
    expect(empty.success).toBe(true)
    if (empty.success) {
      expect(empty.data.resilience).toEqual({ preferFreeOnExhaustion: true, budgetPreempt: true })
    }
    const missing = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, resilience: undefined })
    expect(missing.success).toBe(true)
    if (missing.success) expect(missing.data.resilience).not.toHaveProperty('hedge')
  })

  it('parse and the per-key repair path drop hedge and keep every other stored flag', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      provider: 'anthropic',
      redactSensitive: false,
      resilience: { preferFreeOnExhaustion: false, budgetPreempt: false, hedge: false }
    })
    expect(parsed.provider).toBe('anthropic')
    expect(parsed.redactSensitive).toBe(false)
    expect(parsed.resilience).toEqual({ preferFreeOnExhaustion: false, budgetPreempt: false })

    const repaired = validSettingsKeysOnly({
      provider: 'anthropic',
      redactSensitive: false,
      notASetting: { hedge: true },
      resilience: { hedge: true }
    })
    expect(repaired.provider).toBe('anthropic')
    expect(repaired.redactSensitive).toBe(false)
    expect(repaired).not.toHaveProperty('notASetting')
    expect(repaired.resilience).toEqual({ preferFreeOnExhaustion: true, budgetPreempt: true })

    for (const resilience of [null, 'yes', 0, [], { hedge: { nested: true } }, { hedge: true, leftover: 1 }]) {
      expect(() => SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, provider: 'anthropic', resilience })).not.toThrow()
    }
    const siblings = SettingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      provider: 'anthropic',
      resilience: { preferFreeOnExhaustion: false, budgetPreempt: false, hedge: {}, leftover: 'x' }
    })
    expect(siblings.success).toBe(true)
    if (!siblings.success) return
    expect(siblings.data.provider).toBe('anthropic')
    expect(siblings.data.resilience).toEqual({ preferFreeOnExhaustion: false, budgetPreempt: false })
  })

  it('asks through one chain: failover and budget preempt stay, the hedge timer does not', () => {
    const index = readFileSync(join(__dirname, '..', 'index' + tsExt), 'utf8')
    expect(index).toContain('const pickFailover = (tried: ProviderId[]')
    expect(index).toContain('preferFreeOnExhaustion')
    expect(index).toContain('budgetPreempt')
    expect(index).not.toContain('new HedgeRace')
    expect(index).not.toContain('startHedgeLeg')
    expect(index).not.toContain("from './llm/hedge'")
    expect(index).not.toMatch(/setTimeout\([\s\S]{0,180}hedge/i)
    expect(index).not.toMatch(/setInterval\([\s\S]{0,180}hedge/i)
    expect(index.match(/attempt\(skipDeadPrimary \?\? primary/g)).toHaveLength(1)
    expect(index).toContain('toastAppUserModelId(QA_IDENTITY_BUILD)')
    expect(index).toContain('portableToastShortcut')
    expect(index).not.toContain("setAppUserModelId('com.mantu.asktoto')")
  })

  it('drops junk hedge values and does not default a missing hedge flag back on', () => {
    const junk: unknown[] = [
      'false',
      ' true ',
      '  ',
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      [true]
    ]
    for (const hedge of junk) {
      const parsed = SettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        provider: 'anthropic',
        resilience: { budgetPreempt: false, hedge }
      })
      expect(parsed.success, String(hedge)).toBe(true)
      if (!parsed.success) continue
      expect(parsed.data.resilience).toEqual({ preferFreeOnExhaustion: true, budgetPreempt: false })
    }
    const empty = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, provider: 'anthropic', resilience: {} })
    expect(empty.success).toBe(true)
    if (empty.success) {
      expect(empty.data.resilience).toEqual({ preferFreeOnExhaustion: true, budgetPreempt: true })
    }
    expect(validSettingsKeysOnly({ resilience: {} }).resilience).toEqual({
      preferFreeOnExhaustion: true,
      budgetPreempt: true
    })
  })

  it('records the shortened ask files and leaves the split listen module out of the cap', () => {
    const baselineText = readFileSync(join(repo, 'scripts', 'architecture-baseline.json'), 'utf8')
    expect(baselineText).not.toMatch(/^<{7}/m)
    expect(baselineText).not.toMatch(/^={7}$/m)
    expect(baselineText).not.toMatch(/^>{7}/m)
    const baseline = JSON.parse(baselineText) as {
      'FF-04': Record<string, number>
      'FF-07': Record<string, number>
    }
    const lines = (rel: string): number => {
      const text = readFileSync(join(repo, rel), 'utf8')
      return text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    }
    const caps: Array<[string, number]> = [
      ['src/main/index' + tsExt, 9590],
      ['src/shared/ipc' + tsExt, 2082],
      ['src/renderer/src/features/settings/AiSection' + tsxExt, 1313]
    ]
    for (const [rel, cap] of caps) {
      expect(lines(rel), rel).toBe(cap)
      expect(baseline['FF-04'][rel], rel).toBe(cap)
    }
    const listen = 'src/renderer/src/lib/listen' + tsExt
    const hedgeTest = 'src/main/llm/hedge.test' + tsExt
    const stream = 'src/main/stream-conflict-markers.contract.test' + tsExt
    expect(baseline['FF-04']).not.toHaveProperty(listen)
    expect(baseline['FF-07']).not.toHaveProperty(hedgeTest)
    expect(baseline['FF-07'][stream]).toBe(1)
  })

  it('does not publish the intervention shadow channel or wire its counters', () => {
    expect(RESPONSIVENESS_IPC).not.toHaveProperty('interventionShadow')
    expect(JSON.stringify(RESPONSIVENESS_IPC)).not.toContain('metrics:intervention-shadow')
    for (const id of ['intervention_eligible', 'intervention_generated', 'intervention_superseded'] as const) {
      expect(METRIC_DEFINITIONS[id].wiring, id).toBe('slot')
    }
  })

  it('leaves no hedge-race or classifier-channel identifier in product source', () => {
    const hits: string[] = []
    for (const file of productFiles()) {
      const text = readFileSync(file, 'utf8')
      for (const needle of NEEDLES) {
        if (text.includes(needle)) hits.push(`${file.split(repo).pop()} :: ${needle}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('does not describe a current provider race in the ask seam', () => {
    const files = [
      join(repo, 'src', 'main', 'ask-route' + tsExt),
      join(repo, 'src', 'main', 'llm', 'enterprise-client' + tsExt),
      join(repo, 'src', 'main', 'import-recap.contract.test' + tsExt)
    ]
    const stale = ['The hedged race', 'hedge + local-cloud boundary', 'real hedge ownership']
    const hits: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const phrase of stale) {
        if (text.includes(phrase)) hits.push(`${file.split(repo).pop()} :: ${phrase}`)
      }
    }
    expect(hits).toEqual([])
  })
})
