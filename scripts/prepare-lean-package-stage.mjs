import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  inventoryCoreFiles,
  packageInventoryIdentity,
  signedPayloadPaths,
  validatePackageInventory
} from './lib/package-inventory.mjs'
import { prebuiltRelative, stageOcrAddon } from './lib/ocr-core-targets.mjs'
import { stageTinyAsrAddon, tinyAsrPrebuiltRelative } from './lib/tinyasr-core-targets.mjs'
import { copyContainedTree } from './lib/contained-tree-copy.mjs'
import { removeKnownLeanPackagePlaceholders } from './lib/lean-package-stage.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = process.env.METIS_PACKAGE_PROFILE ?? 'full'
const args = process.argv.slice(2)
const [platform, arch] = args
const PLATFORM_ARCHES = { darwin: ['arm64', 'x64'], win32: ['x64'] }

function fail(message) {
  throw new Error(`[prepare-lean-package-stage] ${message}`)
}

if (PROFILE !== 'lean') fail('this staging command only accepts METIS_PACKAGE_PROFILE=lean')
if (!platform || !Object.hasOwn(PLATFORM_ARCHES, platform))
  fail('usage: METIS_PACKAGE_PROFILE=lean node scripts/prepare-lean-package-stage.mjs <darwin|win32> <arm64|x64>')
if (!PLATFORM_ARCHES[platform].includes(arch)) fail(`unsupported architecture ${arch} for ${platform}`)

const packageJson = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
const lock = JSON.parse(await readFile(join(ROOT, 'package-lock.json'), 'utf8'))
const electronVersion = lock.packages?.['node_modules/electron']?.version
if (!electronVersion || electronVersion !== packageJson.devDependencies?.electron) {
  fail('locked Electron version is missing or differs from the package manifest')
}
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
if (!/^[a-f0-9]{40}$/.test(sourceCommit)) fail('git did not return a full source commit')
const sourceChanges = execFileSync(
  'git',
  [
    'status',
    '--porcelain',
    '--untracked-files=normal',
    '--',
    '.',
    ':(exclude)native/ocr-core/prebuilt',
    ':(exclude)native/tinyasr-core/prebuilt'
  ],
  {
    cwd: ROOT,
    encoding: 'utf8'
  }
).trim()
if (sourceChanges)
  fail('candidate inventory requires a clean source checkout so sourceCommit identifies the built source')

const stageRoot = join(ROOT, 'build', 'lean-stage')
const resourcesRoot = join(stageRoot, 'resources')
await rm(stageRoot, { recursive: true, force: true })
await mkdir(resourcesRoot, { recursive: true })

const SCRAP_BASENAME_RE = /^(?:\.DS_Store|Thumbs\.db|__tests__|__fixtures__|__mocks__)$|\.(?:test|spec)\.[^.]+$/i

async function copyTree(sourceRelative, destinationRelative = sourceRelative) {
  const source = join(ROOT, sourceRelative)
  const destination = join(resourcesRoot, destinationRelative)
  let stat
  try {
    stat = await lstat(source)
  } catch (error) {
    fail(`required core resource is missing: ${sourceRelative} (${error.code ?? error.message})`)
  }
  if (stat.isSymbolicLink()) fail(`symbolic links are not accepted in staged core resources: ${sourceRelative}`)
  if (stat.isDirectory()) {
    await mkdir(destination, { recursive: true })
    for (const name of await readdir(source)) {
      if (SCRAP_BASENAME_RE.test(name)) continue
      if (sourceRelative === 'resources/vcredist' && name.toLowerCase() === 'readme.md') continue
      await copyTree(join(sourceRelative, name), join(destinationRelative, name))
    }
    return
  }
  if (!stat.isFile()) fail(`core resource is not a regular file: ${sourceRelative}`)
  await mkdir(dirname(destination), { recursive: true })
  await cp(source, destination, { errorOnExist: true, force: false, preserveTimestamps: true })
}

const targetFolder = `${platform}-${arch}`
const managedNodeFolder = platform === 'win32' ? 'win-x64' : targetFolder
await copyTree('intelligence/dist', 'intelligence')
await copyTree('build/managed-config.example.json', 'managed-config.example.json')
await copyTree('build/managed-config.enterprise.example.json', 'managed-config.enterprise.example.json')
await copyTree('build/icon.png', 'icon.png')
await copyTree('build/teams-notice-logo.png', 'teams-notice-logo.png')
await copyTree('build/tray', 'tray')
await copyTree('resources/graphify_runner.py', 'graphify_runner.py')
// G24: the Windows dictation helper (UI Automation focus snapshot + SendInput insert) and the hold-to-talk key script
// (metis-keywatch.ps1, the second way on Windows), both launched by powershell.exe -File.
await copyTree('resources/win-ax', 'win-ax')
// The Windows screen OCR helper (the OCR engine built into Windows; no model), launched by powershell.exe -File.
await copyTree('resources/win-ocr', 'win-ocr')
// The native addons for this OS and arch: on-device OCR and TinyASR speech. Each lives beside its crate
// (native/*/prebuilt). A missing, empty, or wrong-arch file fails the stage.
const addonTarget = `${platform}-${arch}`
async function stageAddon(folder, relativeSource, stage) {
  const source = join(ROOT, relativeSource)
  const probe = { isFile: false, isSymbolicLink: false, size: 0, bytes: null }
  try {
    const stat = await lstat(source)
    probe.isFile = stat.isFile()
    probe.isSymbolicLink = stat.isSymbolicLink()
    probe.size = stat.size
    if (probe.isFile && !probe.isSymbolicLink && probe.size > 0) probe.bytes = await readFile(source)
  } catch {
    // Missing is a failed stage for every Rust target. The decision names the build command.
  }
  const decision = stage(addonTarget, probe)
  if (decision.action === 'fail') fail(decision.message)
  await copyTree(relativeSource, join(folder, basename(relativeSource)))
}
await stageAddon('ocr-core', prebuiltRelative(addonTarget), stageOcrAddon)
await stageAddon('tinyasr-core', tinyAsrPrebuiltRelative(addonTarget), stageTinyAsrAddon)
await copyTree('resources/speech-pack-fixtures/en.wav', 'speech-pack-fixtures/en.wav')
await copyTree('resources/runtime-catalog.json', 'runtime-catalog.json')
await copyTree('resources/runtime-trust/sigstore-trusted-root.json', 'runtime-trust/sigstore-trusted-root.json')
await copyTree('resources/runtime-trust/acquisition-receipt.json', 'runtime-trust/acquisition-receipt.json')
await copyTree('THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md')
await copyTree('skills', 'skills')
// The build-embedded Operator enrolment blob (scripts/embed-operator-enroll-token.mjs). Empty (a .gitkeep that
// is removed below) on a build with no token, which then enrols through SSO only; otherwise the AES-GCM
// blob enroll.json, inventoried like every other staged core file and checked by
// scripts/check-embedded-operator-enroll.mjs against the packaged copy.
await copyTree('build/operator-embed', 'operator-embed')
await copyTree('resources/operator', 'operator')
await copyTree('resources/license-lease', 'license-lease')
const stagedManagedNodeDir = join(resourcesRoot, 'managed-node', managedNodeFolder)
await copyContainedTree(join(ROOT, 'resources', 'managed-node', managedNodeFolder), stagedManagedNodeDir, {
  allowSymlinkTargetsWithin: join(ROOT, 'resources', 'managed-node', managedNodeFolder)
})
// Prune build-time C++ headers and docs from the staged portable Node runtime (~65 MB unpacked on macOS).
// Keep LICENSE, .node-version, bin/, and lib/ so runtime execution and legal notices remain intact.
for (const unusedNodeEntry of ['include', 'share', 'CHANGELOG.md', 'README.md']) {
  await rm(join(stagedManagedNodeDir, unusedNodeEntry), { recursive: true, force: true })
}
if (platform === 'darwin') {
  await copyTree('resources/mac-helper', 'mac-helper')
} else {
  await copyTree('resources/vcredist', 'vcredist')
  // The small Windows program (scripts/build-win-helper.mjs). A missing file fails the stage.
  await copyTree('resources/win-helper', 'win-helper')
}
await removeKnownLeanPackagePlaceholders(resourcesRoot)

const packageProfilePath = join(resourcesRoot, 'speech-pack-profile.json')
await writeFile(packageProfilePath, '{"schema":1,"profile":"lean"}\n', { flag: 'wx', mode: 0o644 })

// Installer signing rewrites executable files. Their presence and platform shape are checked against
// the existing signed-sidecar gates; the immutable core inventory records stable staged resources.
const signedPayloads = new Set(signedPayloadPaths(platform, arch))
const allCoreFiles = await inventoryCoreFiles(resourcesRoot)
const coreFiles = allCoreFiles.filter((file) => !signedPayloads.has(file.path))
const inventory = {
  schema: 1,
  profile: 'lean',
  platform,
  arch,
  appVersion: packageJson.version,
  electronVersion,
  sourceCommit,
  coreFiles
}
inventory.identity = packageInventoryIdentity(inventory)
validatePackageInventory(inventory)
await writeFile(join(resourcesRoot, 'package-inventory.json'), `${JSON.stringify(inventory)}\n`, {
  flag: 'wx',
  mode: 0o644
})

// Build-time self-check: every inventory path is inside the dedicated stage and matches its claimed bytes.
for (const file of coreFiles) {
  const path = join(resourcesRoot, ...file.path.split('/'))
  const bytes = await readFile(path)
  if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    fail(`staged core resource changed while inventory was being written: ${file.path}`)
  }
}

const relStageRoot = relative(ROOT, stageRoot).split(sep).join('/')
console.log(
  `[prepare-lean-package-stage] profile=lean platform=${platform} arch=${arch} coreFiles=${coreFiles.length} inventory=${inventory.identity}`
)
console.log(`[prepare-lean-package-stage] staged resources at ${relStageRoot}/resources`)
