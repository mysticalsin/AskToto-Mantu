import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Per-user NSIS install directory (W4).
 *
 * Refuse list, as installer instructions. A comment that only names these roots does not pass:
 * - Program Files, Program Files (x86), PROGRA~1, PROGRA~2
 * - shell roots $PROGRAMFILES, $PROGRAMFILES32, $PROGRAMFILES64
 * - UNC and device paths: \\, \\?\, \\?\UNC\, \\.\
 * - OneDrive, "OneDrive - <tenant>", and env roots OneDrive, OneDriveCommercial, OneDriveConsumer
 * - cloud placeholders: FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS 0x00400000 and
 *   FILE_ATTRIBUTE_RECALL_ON_OPEN 0x00040000 on the folder or an existing ancestor.
 *   INVALID_FILE_ATTRIBUTES (-1) is a missing folder, not a placeholder.
 *
 * perMachine stays false and executableName stays Metis, so the default exe is
 * %LOCALAPPDATA%\Programs\Metis\Metis.exe. shortcutName stays the accented brand.
 * The directory page stays available for any other local folder.
 */

const root = join(__dirname, '..')
const INCLUDE_NAME = 'nsis-per-user-install-dir.nsh'
const DEFAULT_DIR = 'C:\\Users\\me\\AppData\\Local\\Programs\\Metis'
const RECALL_DATA = 0x00400000
const RECALL_OPEN = 0x00040000
const CLOUD_WALK_LIMIT = 47

type Refusal = 'program-files' | 'unc' | 'onedrive' | 'cloud-placeholder'
type Verdict = Refusal | 'allow'

const PROGRAM_FILES_SEGMENTS = ['Program Files (x86)', 'Program Files', 'PROGRA~1', 'PROGRA~2'] as const

function read(name: string): string {
  return readFileSync(join(root, name), 'utf8').replace(/\r\n/g, '\n')
}

function yamlScalar(raw: string): string {
  const trimmed = raw.trim().replace(/\s+#.*$/, '')
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function block(yml: string, name: string): Map<string, string> {
  const lines = yml.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex(line => line === `${name}:`)
  const values = new Map<string, string>()
  if (start < 0) return values
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '' || /^\s+#/.test(line)) continue
    if (/^\S/.test(line)) break
    const match = /^ {2}([A-Za-z0-9]+):\s*(.*)$/.exec(line)
    if (!match) continue
    values.set(match[1], yamlScalar(match[2]))
  }
  return values
}

function topValue(yml: string, key: string): string | null {
  const match = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(yml.replace(/\r\n/g, '\n'))
  return match ? yamlScalar(match[1]) : null
}

function flag(values: Map<string, string>, key: string): boolean | null {
  const value = values.get(key)
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

function merged(parent: Map<string, string>, child: Map<string, string>): Map<string, string> {
  const out = new Map(parent)
  for (const [key, value] of child) out.set(key, value)
  return out
}

function stripNsisComments(source: string): string {
  return source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => {
      let quoted = false
      let kept = ''
      for (let i = 0; i < line.length; i += 1) {
        const char = line[i]
        if (char === '"') {
          quoted = !quoted
          kept += char
          continue
        }
        if (!quoted && (char === '#' || char === ';')) break
        kept += char
      }
      return kept.trimEnd()
    })
    .join('\n')
}

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`Function ${name}`)
  if (start < 0) return ''
  const end = source.indexOf('FunctionEnd', start)
  return end < 0 ? '' : source.slice(start, end)
}

function macroBody(source: string, name: string): string {
  const start = source.indexOf(`!macro ${name}`)
  if (start < 0) return ''
  const end = source.indexOf('!macroend', start)
  return end < 0 ? '' : source.slice(start, end)
}

function hasLine(source: string, text: string): boolean {
  return new RegExp(`^\\s*${text}\\s*$`, 'm').test(source)
}

function instructionNeedles(): readonly string[] {
  return [
    'StrCmp $R7 "/"',
    'StrCmp $R7 "\\\\?\\UNC\\"',
    'StrCmp $R7 "\\\\?\\"',
    'StrCmp $R7 "\\\\"',
    'StrCmp $R7 "Program Files (x86)"',
    'StrCmp $R7 "Program Files"',
    'StrCmp $R7 "PROGRA~1"',
    'StrCmp $R7 "PROGRA~2"',
    'StrCmp $R7 "OneDrive"',
    'StrCmp $R9 "OneDrive -"',
    'StrCmp $R8 "."',
    'StrCmp $R8 " "',
    'GetFileAttributesW',
    '0x00400000',
    '0x00040000',
    'IntCmp $R5 -1 metis_cloud_parent',
    'StrCpy $R5 -1',
    'IntCmp $R8 4',
    'IntCmp $R3 48 metis_cloud_done',
    'StrCpy $MetisDirRefusal "program-files"',
    'StrCpy $MetisDirRefusal "unc"',
    'StrCpy $MetisDirRefusal "onedrive"',
    'StrCpy $MetisDirRefusal "cloud-placeholder"',
    '!define MUI_DIRECTORYPAGE_TEXT_TOP'
  ]
}

/** Empty string means the include actually refuses the list. */
function missingProof(source: string | null): string {
  if (source == null || source.trim() === '') return 'include missing'
  for (const needle of instructionNeedles()) {
    if (!source.includes(needle)) return `missing instruction: ${needle}`
  }
  if (!hasLine(source, 'ReadEnvStr \\$MetisDirRoot OneDriveCommercial')) return 'missing OneDriveCommercial'
  if (!hasLine(source, 'ReadEnvStr \\$MetisDirRoot OneDrive')) return 'missing OneDrive env'
  if (!hasLine(source, 'ReadEnvStr \\$MetisDirRoot OneDriveConsumer')) return 'missing OneDriveConsumer'
  if (!hasLine(source, 'StrCpy \\$MetisDirRoot \\$PROGRAMFILES64')) return 'missing PROGRAMFILES64'
  if (!hasLine(source, 'StrCpy \\$MetisDirRoot \\$PROGRAMFILES32')) return 'missing PROGRAMFILES32'
  if (!hasLine(source, 'StrCpy \\$MetisDirRoot \\$PROGRAMFILES')) return 'missing PROGRAMFILES'
  const calls = source.split('Call MetisPathIsUnderRoot').length - 1
  if (calls < 6) return `under-root calls ${calls}`
  const refuse = functionBody(source, 'MetisRefusePerUserInstallDir')
  const clearAt = refuse.indexOf('StrCpy $MetisDirRefusal ""')
  const uncAt = refuse.indexOf('StrCpy $MetisDirRefusal "unc"')
  if (clearAt < 0 || uncAt < 0 || clearAt > uncAt) return 'refusal is not cleared on each check'
  if (!refuse.includes('Call MetisNormalizeInstallDir')) return 'path is not normalized'
  const tails = functionBody(source, 'MetisStripSegmentTails')
  if (!tails.includes('StrCmp $R8 "."') || !tails.includes('StrCmp $R8 " "')) {
    return 'segment tails are not stripped'
  }
  if (!tails.includes('StrCpy $R7 ""')) return 'a one-character tail would not shrink'
  if (!functionBody(source, 'MetisNormalizeInstallDir').includes('Call MetisStripSegmentTails')) {
    return 'normalize does not strip segment tails'
  }
  if (!functionBody(source, 'MetisPathIsUnderRoot').includes('Call MetisNormalizeInstallDir')) {
    return 'shell roots are not normalized'
  }
  const verify = functionBody(source, '.onVerifyInstDir')
  if (!verify.includes('Call MetisRefusePerUserInstallDir')) return 'directory page does not check'
  if (!verify.includes('Abort')) return 'directory page does not Abort'
  if (verify.includes('Quit')) return 'directory page Quit would close the installer'
  if (verify.includes('MessageBox')) return 'directory page must not dialog on each keystroke'
  const init = macroBody(source, 'customInit')
  if (!init.includes('Call MetisRefusePerUserInstallDir')) return 'silent install does not check'
  if (!init.includes('${IfNot} ${Silent}')) return 'silent install would show a dialog'
  if (!init.includes('MessageBox')) return 'a blocked prefilled folder does not explain itself'
  if (!init.includes('${Silent}')) return 'silent bypass'
  if (!init.includes('${isUpdated}')) return 'update bypass'
  if (!init.includes('SetErrorLevel 2')) return 'blocked install would exit 0'
  if (!init.includes('Quit')) return 'silent or update install does not stop'
  const stopAt = init.indexOf('${If} ${Silent}')
  const boxAt = init.indexOf('MessageBox')
  const quitAt = init.indexOf('Quit')
  if (stopAt < 0 || boxAt < stopAt || quitAt < boxAt) return 'dialog runs before a silent or update stop'
  if (init.includes('Abort')) return 'customInit Abort would quit the interactive installer'
  const mode = macroBody(source, 'customInstallMode')
  if (!mode.includes('StrCpy $isForceCurrentInstall "1"')) return 'install is not forced per-user'
  if (mode.includes('isForceMachineInstall')) return 'install mode forces per-machine'
  const guarded = source.indexOf('!ifndef BUILD_UNINSTALLER')
  const modeAt = source.indexOf('!macro customInstallMode')
  const endifAt = source.lastIndexOf('!endif')
  if (guarded < 0 || modeAt < guarded || endifAt < modeAt) return 'uninstall would force per-user'
  if (!source.includes('Program Files')) return 'page text omits Program Files'
  if (!source.includes('network paths')) return 'page text omits network paths'
  if (!source.includes('OneDrive')) return 'page text omits OneDrive'
  return ''
}

function includeFile(): string | null {
  const parent = read('electron-builder.yml')
  const child = read('electron-builder.win.yml')
  const nsis = merged(block(parent, 'nsis'), block(child, 'nsis'))
  const include = nsis.get('include')
  if (!include) return null
  const relative = include.includes('/') || include.includes('\\') ? include : join('build', include)
  const absolute = join(root, relative)
  return existsSync(absolute) ? absolute : null
}

function strippedInclude(): string | null {
  const file = includeFile()
  if (!file) return null
  return stripNsisComments(readFileSync(file, 'utf8'))
}

function trimEdges(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && (value[start] === ' ' || value[start] === '\t')) start += 1
  while (end > start && (value[end - 1] === ' ' || value[end - 1] === '\t')) end -= 1
  return value.slice(start, end)
}

function normalize(raw: string): string {
  let path = trimEdges(raw).replaceAll('/', '\\')
  if (path.length >= 8 && path.slice(0, 8).toLowerCase() === '\\\\?\\unc\\') {
    path = `\\\\${path.slice(8)}`
  } else if (
    path.length >= 6 &&
    path.slice(0, 4).toLowerCase() === '\\\\?\\' &&
    path[4] !== '\\' &&
    path[5] === ':'
  ) {
    path = path.slice(4)
  }
  while (path.endsWith('\\') && path.length > 3) path = path.slice(0, -1)
  return path
    .split('\\')
    .map(segment => {
      let end = segment.length
      while (end > 0 && (segment[end - 1] === '.' || segment[end - 1] === ' ')) end -= 1
      return segment.slice(0, end)
    })
    .join('\\')
}

function underRoot(path: string, rootPath: string): boolean {
  const normalizedRoot = normalize(rootPath)
  if (normalizedRoot.length < 4) return false
  if (path.length < normalizedRoot.length) return false
  if (path.slice(0, normalizedRoot.length).toLowerCase() !== normalizedRoot.toLowerCase()) return false
  if (path.length === normalizedRoot.length) return true
  return path[normalizedRoot.length] === '\\'
}

function foldSegment(segment: string): string {
  let end = segment.length
  while (end > 0 && (segment[end - 1] === '.' || segment[end - 1] === ' ')) end -= 1
  return segment.slice(0, end).toLowerCase()
}

function segmentRefusal(path: string): Refusal | null {
  for (const segment of path.split('\\')) {
    const folded = foldSegment(segment)
    if (folded === '') continue
    if (PROGRAM_FILES_SEGMENTS.some(item => item.toLowerCase() === folded)) return 'program-files'
    if (folded === 'onedrive' || folded.startsWith('onedrive -')) return 'onedrive'
  }
  return null
}

function parentPath(path: string): string | null {
  if (path.length <= 3) return null
  const slash = path.lastIndexOf('\\')
  if (slash <= 0) return null
  if (slash === 2 && path[1] === ':') return path.slice(0, 3)
  return path.slice(0, slash)
}

function attributeOf(attributes: Readonly<Record<string, number>>, path: string): number {
  const want = path.toLowerCase()
  for (const [key, value] of Object.entries(attributes)) {
    if (normalize(key).toLowerCase() === want) return value
  }
  return -1
}

function recalls(value: number): boolean {
  const bits = value | 0
  if (bits === -1) return false
  return (bits & RECALL_DATA) !== 0 || (bits & RECALL_OPEN) !== 0
}

function cloudRefusal(path: string, attributes: Readonly<Record<string, number>>): Refusal | null {
  let current = path
  for (let i = 0; i < CLOUD_WALK_LIMIT; i += 1) {
    if (recalls(attributeOf(attributes, current))) return 'cloud-placeholder'
    const parent = parentPath(current)
    if (parent == null || parent.toLowerCase() === current.toLowerCase()) break
    current = parent
  }
  return null
}

interface DirEnv {
  programFiles: readonly string[]
  oneDrive: readonly string[]
  attributes: Readonly<Record<string, number>>
}

function baseEnv(over: Partial<DirEnv> = {}): DirEnv {
  return {
    programFiles: ['C:\\Program Files', 'C:\\Program Files (x86)'],
    oneDrive: [],
    attributes: {},
    ...over
  }
}

function decide(dir: string, dirEnv: DirEnv): Refusal | null {
  const path = normalize(dir)
  if (path === '') return null
  if (path.startsWith('\\\\')) return 'unc'
  return (
    segmentRefusal(path) ??
    (dirEnv.programFiles.some(item => underRoot(path, item)) ? 'program-files' : null) ??
    (dirEnv.oneDrive.some(item => underRoot(path, item)) ? 'onedrive' : null) ??
    cloudRefusal(path, dirEnv.attributes)
  )
}

function classify(dir: string, dirEnv: DirEnv, source: string | null = strippedInclude()): Refusal | 'missing' | null {
  if (missingProof(source) !== '') return 'missing'
  return decide(dir, dirEnv)
}

function asResult(kind: Verdict): Refusal | null {
  return kind === 'allow' ? null : kind
}

function deepPath(levels: number): string {
  const parts = ['C:']
  for (let i = 0; i < levels; i += 1) parts.push(`d${i}`)
  parts.push('Metis')
  return parts.join('\\')
}

const PATHS: ReadonlyArray<readonly [string, Verdict]> = [
  ['C:\\Program Files\\Metis', 'program-files'],
  ['C:\\Program Files', 'program-files'],
  ['C:\\Program Files\\', 'program-files'],
  ['C:\\Program Files\\\\Metis', 'program-files'],
  ['C:\\Program Files (x86)\\Metis', 'program-files'],
  ['C:\\Program Files (x86)\\', 'program-files'],
  ['c:\\program files\\metis', 'program-files'],
  ['C:/Program Files/Metis', 'program-files'],
  ['C://Program Files/Metis', 'program-files'],
  ['D:\\Program Files\\Metis', 'program-files'],
  ['C:\\PROGRA~1\\Metis', 'program-files'],
  ['C:\\PROGRA~2\\Metis', 'program-files'],
  ['c:\\progra~1\\Metis', 'program-files'],
  ['\\\\?\\C:\\Program Files\\Metis', 'program-files'],
  ['//?/C:/Program Files/Metis', 'program-files'],
  ['  C:\\Program Files\\Metis  ', 'program-files'],
  ['\tC:\\Program Files\\Metis\t', 'program-files'],
  ['C:\\Program Files\\..\\Users\\me\\AppData\\Local\\Programs\\Metis', 'program-files'],
  ['Program Files\\Metis', 'program-files'],
  ['C:\\Program Files\\OneDrive', 'program-files'],
  ['C:\\Program Files.\\Metis', 'program-files'],
  ['C:\\Program Files .\\Metis', 'program-files'],
  ['C:\\Program Files (x86).\\Metis', 'program-files'],
  ['C:\\PROGRA~1.\\Metis', 'program-files'],
  ['C:\\Users\\me\\OneDrive.\\Metis', 'onedrive'],
  ['C:\\Users\\me\\OneDrive - Contoso.\\Metis', 'onedrive'],
  ['C:\\Users\\me\\AppData\\Local\\Programs.\\Metis', 'allow'],
  ['C:\\Users\\me\\OneDriveBackup.\\Metis', 'allow'],
  ['C:\\Program Files Extra\\Metis', 'allow'],
  ['C:\\Program Files (x86) Extra\\Metis', 'allow'],
  ['\\\\server\\share', 'unc'],
  ['\\\\server\\share\\Metis', 'unc'],
  ['\\\\server\\share\\OneDrive', 'unc'],
  ['//server/share/Metis', 'unc'],
  ['\\\\?\\UNC\\server\\share\\Metis', 'unc'],
  ['\\\\?\\unc\\Server\\Share\\Metis', 'unc'],
  ['//?/UNC/server/share', 'unc'],
  ['\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\Metis', 'unc'],
  ['\\\\.\\pipe\\metis', 'unc'],
  ['\\\\', 'unc'],
  ['//', 'unc'],
  ['\\\\?\\UNC', 'unc'],
  ['C:\\Users\\me\\OneDrive\\Metis', 'onedrive'],
  ['C:\\Users\\me\\OneDrive', 'onedrive'],
  ['C:\\Users\\me\\OneDrive\\', 'onedrive'],
  ['C:/Users/me/OneDrive/Metis', 'onedrive'],
  ['C:\\Users\\me\\OneDrive - Contoso\\Metis', 'onedrive'],
  ['C:\\Users\\me\\OneDrive - Contoso (1)\\App\\Metis', 'onedrive'],
  ['c:\\users\\me\\onedrive - contoso\\metis', 'onedrive'],
  ['C:\\Users\\me\\OneDrive - Société\\Metis', 'onedrive'],
  ['C:\\Users\\me\\OneDriveBackup\\Metis', 'allow'],
  ['C:\\Users\\me\\NotOneDrive\\Metis', 'allow'],
  [DEFAULT_DIR, 'allow'],
  [`${DEFAULT_DIR}\\`, 'allow'],
  ['C:\\Users\\me\\AppData\\Local\\Programs', 'allow'],
  ['\\\\?\\C:\\Users\\me\\AppData\\Local\\Programs\\Metis', 'allow'],
  ['C:\\Users\\me\\AppData\\Local\\Programs\\Metis\\', 'allow'],
  ['c:\\users\\me\\appdata\\local\\programs\\metis', 'allow'],
  ['', 'allow'],
  ['   ', 'allow'],
  ['\t', 'allow'],
  ['C:', 'allow'],
  ['C:\\', 'allow'],
  ['Metis', 'allow'],
  ['\\server\\share', 'allow'],
  [`D:\\${'a'.repeat(180)}\\Metis`, 'allow']
]

describe('per-user NSIS install directory', () => {
  it('keeps perMachine false, Metis.exe under Programs, and a real refuse list', () => {
    const parent = read('electron-builder.yml')
    const child = read('electron-builder.win.yml')
    const nsis = merged(block(parent, 'nsis'), block(child, 'nsis'))
    const win = merged(block(parent, 'win'), block(child, 'win'))
    expect(topValue(child, 'extends')).toBe('./electron-builder.yml')
    expect(flag(nsis, 'perMachine'), 'perMachine').toBe(false)
    expect(flag(nsis, 'oneClick'), 'oneClick').toBe(false)
    expect(flag(nsis, 'allowToChangeInstallationDirectory'), 'directory page').toBe(true)
    expect(win.get('executableName'), 'executableName').toBe('Metis')
    expect(win.get('executableName')).toMatch(/^[-_+0-9a-zA-Z .]+$/)
    expect(nsis.get('shortcutName'), 'shortcutName').toBe('Métis')
    expect(win.get('artifactName'), 'setup artifact').toBe('Metis-Setup-${version}.${ext}')
    expect(nsis.get('artifactName'), 'nsis setup artifact').toBe('Metis-Setup-${version}.${ext}')
    expect(block(parent, 'portable').get('artifactName'), 'portable artifact').toBe(
      'Metis-Portable-${version}.${ext}'
    )
    expect(topValue(parent, 'productName'), 'mac productName').toBe('Metis')
    expect(topValue(child, 'productName'), 'windows display name').toBe('Métis')
    expect(parent).not.toMatch(/^productFilename:/m)
    expect(child).not.toMatch(/^productFilename:/m)
    const multiUser = read('node_modules/app-builder-lib/templates/nsis/multiUser.nsh')
    const targetUtil = read('node_modules/app-builder-lib/out/targets/targetUtil.js')
    const nsisTarget = read('node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js')
    const appInfo = read('node_modules/app-builder-lib/out/appInfo.js')
    const common = read('node_modules/app-builder-lib/templates/nsis/common.nsh')
    expect(multiUser).toContain('StrCpy $0 "$LocalAppData\\Programs"')
    expect(multiUser).toContain('StrCpy $INSTDIR "$0\\${APP_FILENAME}"')
    expect(targetUtil).toContain('function getWindowsInstallationDirName')
    expect(targetUtil).toContain('/^[-_+0-9a-zA-Z .]+$/')
    expect(nsisTarget).toContain('getWindowsInstallationDirName)(appInfo, !oneClick || isPerMachine)')
    expect(appInfo).toContain('sanitizeFileName)(executableName')
    expect(common).toContain('!define APP_EXECUTABLE_FILENAME "${PRODUCT_FILENAME}.exe"')
    const exe = win.get('executableName')
    expect(`\\Programs\\${exe}\\${exe}.exe`).toBe('\\Programs\\Metis\\Metis.exe')
    expect(nsis.get('include'), 'refuse include').toBe(INCLUDE_NAME)
    const source = strippedInclude()
    expect(missingProof(source), 'refuse list').toBe('')
    const file = includeFile()
    expect(file).not.toBeNull()
    const raw = readFileSync(file as string, 'utf8')
    const lines = raw.replace(/\r\n/g, '\n').split('\n')
    expect(lines.length).toBeLessThanOrEqual(800)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(120)
    expect(source).not.toMatch(/StrCpy \$INSTDIR[^\n]*PROGRAMFILES/)
  })

  it('does not treat a comment-only refuse list as a check', () => {
    const file = includeFile()
    expect(file, 'include').not.toBeNull()
    const raw = readFileSync(file as string, 'utf8')
    const commented = raw
      .split('\n')
      .map(line => (line.trim() === '' ? line : `# ${line}`))
      .join('\n')
    expect(classify('C:\\Program Files\\Metis', baseEnv(), stripNsisComments(commented))).toBe('missing')
    expect(classify('\\\\server\\share\\Metis', baseEnv(), stripNsisComments(commented))).toBe('missing')
    expect(classify('C:\\Users\\me\\OneDrive\\Metis', baseEnv(), stripNsisComments(commented))).toBe('missing')
  })

  it.each(PATHS)('%s -> %s', (dir, verdict) => {
    expect(classify(dir, baseEnv())).toBe(asResult(verdict))
  })

  it('refuses Program Files by segment when the shell roots are empty', () => {
    expect(classify('C:\\Program Files\\Metis', baseEnv({ programFiles: [] }))).toBe('program-files')
    expect(classify('C:\\Program Files (x86)\\Metis', baseEnv({ programFiles: [] }))).toBe('program-files')
  })

  it('refuses a localized Program Files root and not a longer folder name', () => {
    const localized = baseEnv({ programFiles: ['D:\\Programme', 'D:\\Programme (x86)'] })
    expect(classify('D:\\Programme\\Metis', localized)).toBe('program-files')
    expect(classify('D:/Programme/Metis', localized)).toBe('program-files')
    expect(classify('D:\\Programme\\', localized)).toBe('program-files')
    expect(classify('D:\\Programme.\\Metis', localized)).toBe('program-files')
    expect(classify('D:\\Programme Extra\\Metis', baseEnv({ programFiles: ['D:\\Programme'] }))).toBeNull()
    expect(classify(DEFAULT_DIR, localized)).toBeNull()
  })

  it('refuses OneDrive env roots and ignores an empty or drive-root value', () => {
    expect(classify('D:\\Cloud\\Co\\Metis', baseEnv({ oneDrive: ['D:\\Cloud\\Co'] }))).toBe('onedrive')
    expect(classify('D:/Cloud/Co/App', baseEnv({ oneDrive: ['D:/Cloud/Co/'] }))).toBe('onedrive')
    expect(classify('D:\\Cloud\\Co', baseEnv({ oneDrive: ['D:\\Cloud\\Co'] }))).toBe('onedrive')
    expect(classify('D:\\Cloud\\Co.\\Metis', baseEnv({ oneDrive: ['D:\\Cloud\\Co'] }))).toBe('onedrive')
    expect(classify('D:\\Cloud\\CoBackup\\Metis', baseEnv({ oneDrive: ['D:\\Cloud\\Co'] }))).toBeNull()
    expect(classify(DEFAULT_DIR, baseEnv({ oneDrive: [''] }))).toBeNull()
    expect(classify(DEFAULT_DIR, baseEnv({ oneDrive: ['C:\\'] }))).toBeNull()
    expect(classify(DEFAULT_DIR, baseEnv({ oneDrive: ['C:'] }))).toBeNull()
    expect(
      classify('D:\\OnlyConsumer\\Metis', baseEnv({ oneDrive: ['', 'C:\\', 'D:\\OnlyConsumer'] }))
    ).toBe('onedrive')
  })

  it('refuses cloud placeholders on the folder or an ancestor and ignores missing and offline bits', () => {
    const dir = 0x10
    expect(
      classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work': RECALL_DATA | dir, 'D:\\': dir } }))
    ).toBe('cloud-placeholder')
    expect(classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work': RECALL_OPEN } }))).toBe(
      'cloud-placeholder'
    )
    expect(classify('D:\\Work.\\Metis', baseEnv({ attributes: { 'D:\\Work': RECALL_DATA } }))).toBe(
      'cloud-placeholder'
    )
    expect(
      classify('D:\\Work\\Metis', baseEnv({ attributes: { 'd:/work': RECALL_DATA | RECALL_OPEN } }))
    ).toBe('cloud-placeholder')
    expect(
      classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work\\Metis': -1, 'D:\\Work': RECALL_DATA } }))
    ).toBe('cloud-placeholder')
    expect(classify('G:\\Metis', baseEnv({ attributes: { 'G:\\': RECALL_DATA | dir } }))).toBe('cloud-placeholder')
    expect(
      classify('C:\\Users\\me\\Desktop\\Metis', baseEnv({ attributes: { 'C:\\Users\\me\\Desktop': RECALL_OPEN } }))
    ).toBe('cloud-placeholder')
    expect(classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work': dir } }))).toBeNull()
    expect(classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work': 0x1000 } }))).toBeNull()
    expect(classify('D:\\Work\\Metis', baseEnv({ attributes: { 'D:\\Work': 0x00080000 } }))).toBeNull()
    expect(classify('D:\\New\\Metis', baseEnv({ attributes: { 'D:\\New\\Metis': -1, 'D:\\New': -1 } }))).toBeNull()
    expect(
      classify('D:\\New\\Metis', baseEnv({ attributes: { 'D:\\New\\Metis': 0xffffffff, 'D:\\': dir } }))
    ).toBeNull()
    expect(
      classify(DEFAULT_DIR, baseEnv({ attributes: { 'C:\\Users\\me\\OneDrive': RECALL_DATA | dir } }))
    ).toBeNull()
    expect(classify(DEFAULT_DIR, baseEnv({ attributes: { [DEFAULT_DIR]: -1, 'C:\\': dir } }))).toBeNull()
  })

  it('stops the cloud walk before a huge path can hang, and still reaches a normal drive root', () => {
    expect(classify(deepPath(46), baseEnv({ attributes: { 'C:\\': RECALL_DATA } }))).toBeNull()
    expect(classify(deepPath(45), baseEnv({ attributes: { 'C:\\': RECALL_DATA } }))).toBe('cloud-placeholder')
    expect(classify(deepPath(30), baseEnv())).toBeNull()
  })

  it('does not let a refused path stick to the next directory check', () => {
    const env = baseEnv()
    expect(classify('C:\\Program Files\\Metis', env)).toBe('program-files')
    expect(classify(DEFAULT_DIR, env)).toBeNull()
    expect(classify('\\\\server\\share', env)).toBe('unc')
    expect(classify('C:\\Users\\me\\OneDrive\\Metis', env)).toBe('onedrive')
    expect(classify(DEFAULT_DIR, env)).toBeNull()
  })
})
