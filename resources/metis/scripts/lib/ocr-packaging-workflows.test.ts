import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')

const MAC_COMMANDS = [
  /(?:^|[^A-Za-z0-9_])npm run dist(?![:\w])/,
  /(?:^|[^A-Za-z0-9_])npm run dist:qa-identity(?![:\w])/,
  /(?:^|[^A-Za-z0-9_])npm run release:build:mac(?![:\w])/,
  /lean-release\.mjs mac(?![\w-])/
]
const WIN_COMMANDS = [
  /(?:^|[^A-Za-z0-9_])npm run dist:win(?![:\w])/,
  /(?:^|[^A-Za-z0-9_])npm run dist:win:appx(?![:\w])/,
  /(?:^|[^A-Za-z0-9_])npm run release:build:win(?![:\w])/,
  /lean-release\.mjs win(?![\w-])/
]
const FORMAT_ARCH = /format\(['"]darwin-\{0\}['"],\s*matrix\.arch\)/
const EXPLICIT_TARGET = /build-ocr-core-target\.sh\s+['"]?(darwin-arm64|darwin-x64|win32-x64)['"]?/
const BARE_SCRIPT = /build-ocr-core-target\.sh\s*$/

type PackageKind = 'mac' | 'win'

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text))
}

function packageKind(command: string): PackageKind | null {
  if (matchesAny(command, MAC_COMMANDS)) return 'mac'
  if (matchesAny(command, WIN_COMMANDS)) return 'win'
  return null
}

function workflowShell(workflow: string): string | null {
  const head = workflow.split(/^jobs:/m)[0] ?? ''
  let inDefaults = false
  let inRun = false
  for (const line of head.split('\n')) {
    if (line === 'defaults:') {
      inDefaults = true
      inRun = false
      continue
    }
    if (!inDefaults) continue
    if (line.length > 0 && !line.startsWith(' ')) break
    if (line === '  run:') {
      inRun = true
      continue
    }
    if (!inRun) continue
    const match = line.match(/^ {4}shell:\s*(\S+)\s*$/)
    if (match) return match[1] ?? null
  }
  return null
}

function jobShell(job: string): string | null {
  const lines = job.split('\n')
  const stepsAt = lines.findIndex((line) => line === '    steps:')
  const head = stepsAt >= 0 ? lines.slice(0, stepsAt) : []
  let inDefaults = false
  let inRun = false
  for (const line of head) {
    if (line === '    defaults:') {
      inDefaults = true
      inRun = false
      continue
    }
    if (!inDefaults) continue
    if (/^ {4}[A-Za-z]/.test(line)) {
      inDefaults = false
      inRun = false
      continue
    }
    if (line === '      run:') {
      inRun = true
      continue
    }
    if (!inRun) continue
    const match = line.match(/^ {8}shell:\s*(\S+)\s*$/)
    if (match) return match[1] ?? null
  }
  return null
}

function stepShell(step: string): string | null {
  const dashed = step.match(/^ {6}- shell:\s*(\S+)\s*$/m)
  if (dashed?.[1]) return dashed[1]
  const nested = step.match(/^ {8}shell:\s*(\S+)\s*$/m)
  return nested?.[1] ?? null
}

function runsOnWindows(job: string): boolean {
  return /^ {4}runs-on:\s*(windows-latest|windows-11-arm)\s*$/m.test(job)
}

function macMatrixArchs(job: string): Set<string> {
  const archs = new Set<string>()
  for (const item of job.split(/\n\s+-\s+/)) {
    if (!/^\s*target:\s*mac\b/.test(item)) continue
    const arch = item.match(/\barch:\s*(arm64|x64)\b/)
    if (arch?.[1]) archs.add(arch[1])
  }
  return archs
}

function matrixScripts(job: string): string[] {
  return [...job.matchAll(/^\s+(?:-\s+)?script:\s*([A-Za-z0-9:_-]+)\s*$/gm)].map((match) => match[1] ?? '')
}

function splitJobs(workflow: string): { name: string; body: string }[] {
  const jobsAt = workflow.search(/^jobs:[ \t]*$/m)
  if (jobsAt < 0) return []
  const chunks = workflow.slice(jobsAt).split(/^(?=  [A-Za-z][A-Za-z0-9_-]*:[ \t]*$)/m)
  const jobs: { name: string; body: string }[] = []
  for (const chunk of chunks) {
    const match = /^  ([A-Za-z][A-Za-z0-9_-]*):[ \t]*$/m.exec(chunk)
    if (!match?.[1] || !chunk.startsWith(`  ${match[1]}:`)) continue
    jobs.push({ name: match[1], body: chunk })
  }
  return jobs
}

function splitSteps(job: string): string[] {
  const lines = job.split('\n')
  const start = lines.findIndex((line) => line === '    steps:')
  if (start < 0) return []
  const steps: string[] = []
  let current: string[] | null = null
  for (const line of lines.slice(start + 1)) {
    if (/^ {4}[A-Za-z]/.test(line)) break
    if (line.startsWith('      - ')) {
      if (current) steps.push(current.join('\n'))
      current = [line]
      continue
    }
    if (current) current.push(line)
  }
  if (current) steps.push(current.join('\n'))
  return steps
}

function runText(step: string): string {
  const lines = step.split('\n')
  const start = lines.findIndex((line) => /^ {6}- run:/.test(line) || /^ {8}run:/.test(line))
  if (start < 0) return ''
  const inline = lines[start].replace(/^ {6}- run:\s?/, '').replace(/^ {8}run:\s?/, '')
  if (!['|', '|-', '|+', '>', '>-', '>+'].includes(inline)) return inline
  const block: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^ {8}[A-Za-z0-9_-]+:/.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

function splitCommands(line: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  for (let i = 0; i < line.length; i++) {
    const pair = line.slice(i, i + 2)
    if (pair === '${') {
      depth += 1
      current += pair
      i += 1
      continue
    }
    if (line[i] === '}' && depth > 0) {
      depth -= 1
      current += '}'
      continue
    }
    if (depth === 0 && (pair === '&&' || pair === '||' || line[i] === ';')) {
      parts.push(current)
      current = ''
      if (pair === '&&' || pair === '||') i += 1
      continue
    }
    current += line[i]
  }
  if (current.trim()) parts.push(current)
  return parts
}

function ocrPackagingProblems(file: string, source: string): string[] {
  const workflow = source.replace(/\r\n/g, '\n')
  const inherited = workflowShell(workflow)
  const problems: string[] = []
  for (const job of splitJobs(workflow)) {
    const covered = new Set<string>()
    const macArchs = macMatrixArchs(job.body)
    const scripts = matrixScripts(job.body).filter((script) => script.length > 0)
    const shellDefault =
      jobShell(job.body) ?? inherited ?? (runsOnWindows(job.body) ? 'pwsh' : null)
    const steps = splitSteps(job.body)
    steps.forEach((step, index) => {
      const where = `${file} ${job.name} step ${index + 1}`
      const noted = new Set<string>()
      const note = (message: string) => {
        noted.add(message)
      }
      const shell = stepShell(step) ?? shellDefault
      const run = runText(step)
      const shellRunsBash = shell !== 'pwsh' && shell !== 'powershell'
      if (run.includes('build-ocr-core-target.sh') && !shellRunsBash) {
        note(`${where}: build-ocr-core-target.sh runs under ${shell}; set shell: bash`)
      }
      let pending = false
      const requireKind = (kind: PackageKind) => {
        if (kind === 'mac') {
          for (const target of ['darwin-arm64', 'darwin-x64']) {
            if (!covered.has(target)) note(`${where}: packages mac before ${target} is built`)
          }
          return
        }
        if (!covered.has('win32-x64')) note(`${where}: packages windows before win32-x64 is built`)
      }
      const creditArgument = (text: string) => {
        for (const match of text.matchAll(/\b(darwin-arm64|darwin-x64|win32-x64)\b/g)) {
          if (match[1]) covered.add(match[1])
        }
        if (!FORMAT_ARCH.test(text)) return
        if (macArchs.size === 0) note(`${where}: format(darwin-{0}) has no mac matrix arch`)
        for (const arch of macArchs) covered.add(`darwin-${arch}`)
      }
      const requireCommand = (command: string) => {
        if (/npm run \$\{\{\s*matrix\.script\s*\}\}/.test(command)) {
          if (scripts.length === 0) note(`${where}: matrix.script names no package script`)
          for (const script of scripts) {
            const kind = packageKind(`npm run ${script}`)
            if (kind) requireKind(kind)
          }
        }
        const kind = packageKind(command)
        if (kind) requireKind(kind)
      }
      for (const line of run.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        if (pending) {
          if (shellRunsBash) creditArgument(trimmed)
          pending = false
          continue
        }
        for (const part of splitCommands(trimmed)) {
          const command = part.trim()
          if (!command) continue
          const explicit = EXPLICIT_TARGET.exec(command)
          if (explicit?.[1]) {
            if (shellRunsBash) covered.add(explicit[1])
            continue
          }
          if (BARE_SCRIPT.test(command)) {
            pending = true
            continue
          }
          requireCommand(command)
        }
      }
      if (pending && shellRunsBash) note(`${where}: build-ocr-core-target.sh has no target`)
      problems.push(...noted)
    })
  }
  return problems
}

function workflowProblems(root: string): string[] {
  const dir = join(root, '.github', 'workflows')
  return readdirSync(dir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()
    .flatMap((name) => ocrPackagingProblems(name, readFileSync(join(dir, name), 'utf8')))
}

const BOTH_MAC = `name: sample
jobs:
  mac:
    runs-on: macos-latest
    steps:
      - name: Build on-device OCR addons for both Mac architectures
        run: |
          bash scripts/ci/build-ocr-core-target.sh darwin-arm64
          bash scripts/ci/build-ocr-core-target.sh darwin-x64
      - run: npm run dist
`
const LATE_MAC = `name: sample
jobs:
  mac:
    runs-on: macos-latest
    steps:
      - run: npm run dist
      - run: |
          bash scripts/ci/build-ocr-core-target.sh darwin-arm64
          bash scripts/ci/build-ocr-core-target.sh darwin-x64
`

describe('installer jobs build the OCR addon before packaging', () => {
  it('requires the addon earlier in the same job for every Mac or Windows package command', () => {
    expect(workflowProblems(ROOT)).toEqual([])
  })

  it('accepts both Mac targets before a universal dist and rejects a build that comes after it', () => {
    expect(ocrPackagingProblems('built.yml', BOTH_MAC)).toEqual([])
    expect(ocrPackagingProblems('late.yml', LATE_MAC)).toEqual([
      'late.yml mac step 1: packages mac before darwin-arm64 is built',
      'late.yml mac step 1: packages mac before darwin-x64 is built'
    ])
  })

  it('does not treat dist:win as a Mac dist, a comment, or an artifact download as a build', () => {
    const win = `jobs:
  win:
    runs-on: windows-latest
    steps:
      - shell: bash
        run: bash scripts/ci/build-ocr-core-target.sh win32-x64
      - run: npm run dist:win
      - run: npm run dist:win:appx
`
    expect(ocrPackagingProblems('win.yml', win)).toEqual([])
    const commented = `jobs:
  mac:
    runs-on: macos-latest
    steps:
      - run: |
          # bash scripts/ci/build-ocr-core-target.sh darwin-arm64
          # bash scripts/ci/build-ocr-core-target.sh darwin-x64
          npm run dist
`
    expect(ocrPackagingProblems('comment.yml', commented)).toEqual([
      'comment.yml mac step 1: packages mac before darwin-arm64 is built',
      'comment.yml mac step 1: packages mac before darwin-x64 is built'
    ])
    const downloaded = `jobs:
  mac:
    runs-on: macos-latest
    steps:
      - uses: actions/download-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
        with:
          name: ocr-core
      - run: npm run dist
`
    expect(ocrPackagingProblems('download.yml', downloaded)).toEqual([
      'download.yml mac step 2: packages mac before darwin-arm64 is built',
      'download.yml mac step 2: packages mac before darwin-x64 is built'
    ])
  })

  it('counts format(darwin-{0}) for the mac archs that job packages, and still requires the other arch', () => {
    const matrix = `jobs:
  candidate:
    runs-on: \${{ matrix.runner }}
    strategy:
      matrix:
        include:
          - target: mac
            arch: arm64
          - target: mac
            arch: x64
          - target: win
            arch: x64
    steps:
      - shell: bash
        run: >-
          bash scripts/ci/build-ocr-core-target.sh
          \${{ matrix.target == 'win' && 'win32-x64' || format('darwin-{0}', matrix.arch) }}
      - run: node scripts/lean-release.mjs mac arm64
      - run: node scripts/lean-release.mjs win x64
`
    expect(ocrPackagingProblems('matrix.yml', matrix)).toEqual([])
    const armOnly = matrix.replace('          - target: mac\n            arch: x64\n', '')
    expect(ocrPackagingProblems('arm.yml', armOnly)).toEqual([
      'arm.yml candidate step 2: packages mac before darwin-x64 is built'
    ])
  })

  it('expands matrix.script and requires shell bash when the default shell is pwsh', () => {
    const missing = `jobs:
  build-mac:
    runs-on: macos-latest
    strategy:
      matrix:
        include:
          - script: dist
          - script: dist:qa-identity
    steps:
      - run: |
          node scripts/lean-release.mjs mac "$arch"
      - run: npm run \${{ matrix.script }}
`
    expect(ocrPackagingProblems('qa.yml', missing)).toEqual([
      'qa.yml build-mac step 1: packages mac before darwin-arm64 is built',
      'qa.yml build-mac step 1: packages mac before darwin-x64 is built',
      'qa.yml build-mac step 2: packages mac before darwin-arm64 is built',
      'qa.yml build-mac step 2: packages mac before darwin-x64 is built'
    ])
    const pwsh = `defaults:
  run:
    shell: pwsh
jobs:
  acceptance:
    runs-on: windows-latest
    steps:
      - run: bash scripts/ci/build-ocr-core-target.sh win32-x64
      - run: npm run dist:win
`
    expect(ocrPackagingProblems('pwsh.yml', pwsh)).toEqual([
      'pwsh.yml acceptance step 1: build-ocr-core-target.sh runs under pwsh; set shell: bash',
      'pwsh.yml acceptance step 2: packages windows before win32-x64 is built'
    ])
    const bash = pwsh.replace(
      '      - run: bash scripts/ci/build-ocr-core-target.sh win32-x64\n',
      '      - shell: bash\n        run: bash scripts/ci/build-ocr-core-target.sh win32-x64\n'
    )
    expect(ocrPackagingProblems('bash.yml', bash)).toEqual([])
  })
})
