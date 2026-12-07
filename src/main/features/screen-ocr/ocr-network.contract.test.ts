import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

const ROOT = join(__dirname, '..', '..', '..', '..')

const BANNED = [
  'image_url',
  'chat/completions',
  'node:http',
  'node:https',
  'node:net',
  'undici',
  'reqwest',
  'hyper::',
  'TcpStream',
  'createDust',
  'OperatorClient',
  'from \'openai\'',
  'from \'@anthropic'
]

function rustSources(): string[] {
  const dir = join(ROOT, 'native', 'ocr-core', 'src')
  return readdirSync(dir)
    .filter((name) => name.endsWith('.rs'))
    .map((name) => readFileSync(join(dir, name), 'utf8'))
}

describe('OCR never leaves the device', () => {
  it('the utility process is the only loader of the native addon', () => {
    const host = readModuleSource(__dirname, '../../ocr-frame-host').text
    const native = readModuleSource(__dirname, './ocr-native').text
    const reader = readModuleSource(__dirname, './ocr-read').text
    const index = readModuleSource(__dirname, '../../index').text
    const parent = readModuleSource(__dirname, '../../infra/process/ocr-frame-parent').text
    expect(host).toContain('loadOcrNative')
    expect(host).toContain('createOcrRead')
    expect(host).toContain('reportServedEngine')
    expect(host).toContain('enabled: RUST_READER_ENABLED')
    expect(host).not.toContain('enabled: RUST_READER_ENABLED && hasNativeImage')
    const router = readModuleSource(__dirname, './host').text
    expect(router).not.toContain('loadOcrNative')
    expect(router).not.toContain('ocrRead')
    expect(host).not.toContain('import(')
    expect(native).toContain('createRequire')
    expect(native).not.toContain('import(')
    expect(reader).not.toContain('ocr-core.')
    expect(index).not.toContain('loadOcrNative')
    expect(index).not.toContain('ocr-core.')
    expect(index).toContain('ocrCheckEngine')
    expect(parent).not.toContain('loadOcrNative')
    expect(parent).not.toContain('ocr-core.')
  })

  it('no OCR or image module reaches a network client, provider, Operator, or model request', () => {
    const modules = [
      '../../ocr-frame-host',
      '../../infra/process/ocr-frame-parent',
      './ocr-read',
      './ocr-native',
      './host',
      './screen-ask',
      './vision-fallback',
      './win-ocr',
      './mac-ocr-session',
      './engine',
      './constant-reader'
    ]
    const chunks = modules.map((specifier) => readModuleSource(__dirname, specifier).text)
    chunks.push(...rustSources())
    const cargo = readFileSync(join(ROOT, 'native', 'ocr-core', 'Cargo.toml'), 'utf8')
    chunks.push(cargo)
    for (const banned of BANNED) {
      for (const chunk of chunks) expect(chunk).not.toContain(banned)
    }
    expect(cargo).not.toContain('ort')
    const rust = chunks.join('\n')
    expect(rust).toContain('usesLanguageCorrection')
    expect(rust).toContain('en-US')
    expect(rust).toContain('fr-FR')
    expect(rust).toContain('setpriority')
    expect(rust).not.toContain('http://')
    expect(rust).not.toContain('https://')
  })

  it('the packager stages the prebuilt addon, which the factory diff keeps', () => {
    const stage = readFileSync(join(ROOT, 'scripts', 'prepare-lean-package-stage.mjs'), 'utf8')
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    const native = readModuleSource(__dirname, './ocr-native').text
    expect(stage).toContain('native/ocr-core/prebuilt')
    expect(stage).not.toContain("join(ROOT, 'resources', ocrAddon)")
    expect(builder).toContain('native/ocr-core/prebuilt')
    expect(native).toContain("'prebuilt'")
  })

  it('a screen read is fast and a pasted image read is accurate', () => {
    const parent = readModuleSource(__dirname, '../../infra/process/ocr-frame-parent').text
    expect(parent).toContain("mode: 'fast'")
    expect(parent).toContain("mode: 'accurate'")
    const host = readModuleSource(__dirname, './host').text
    expect(host).toContain('ocrCheckEngine')
    expect(host).toContain('ocrEngineLabel')
    const labels = readModuleSource(__dirname, '../../../shared/ocr-engine').text
    expect(labels).toContain('On-device OCR (system fallback, ${report.target})')
  })
})
