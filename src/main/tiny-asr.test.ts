import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tinyAsrFilesFor } from '@shared/tinyasr-packs'

const paths = vi.hoisted(() => ({ userData: '', addon: '', locale: 'en-US' }))
const host = vi.hoisted(() => ({ fork: vi.fn() }))
const pace = vi.hoisted(() => ({ timedDecode: vi.fn((_p: string, _n: number, run: () => unknown) => run()) }))

vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, getLocale: () => paths.locale },
  utilityProcess: { fork: host.fork }
}))
vi.mock('./tiny-asr-host-engine', () => ({ tinyAsrAddonPaths: () => [paths.addon] }))
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('./asr-vocabulary-snapshot', () => ({
  currentAsrLanguagePin: () => null,
  peekAsrVocabulary: () => [],
  readAsrVocabularyForDecode: async () => []
}))
vi.mock('./speech-behind', () => pace)
vi.mock('./parakeet-hold', () => ({ parakeetHeld: () => false }))
vi.mock('./asr-bundled-ensure', () => ({ PARAKEET_MODEL_NAME: 'parakeet', ASR_ASSETS_MISSING: 'missing' }))
vi.mock('./features/components/speech-pack/package-runtime-state', () => ({
  assertPackagedParakeetRuntime: async () => undefined
}))
vi.mock('./end-helper', () => ({
  endHelper: (child: { kill(): void }, _name: string, done: (gone: boolean) => void) => {
    child.kill()
    queueMicrotask(() => done(true))
    return () => undefined
  }
}))

import { killParakeetHostForQuit, parakeetRelease } from './parakeet'
import {
  installedTinyAsr,
  onTinyAsrLoadFailure,
  removeTinyAsrModels,
  tinyAsrCanRun,
  tinyAsrModelTier,
  tinyAsrTranscribe
} from './tiny-asr'

class Child extends EventEmitter {
  readonly sent: Array<Record<string, any>> = []
  stderr = new EventEmitter()
  stdout = new EventEmitter()
  postMessage(message: Record<string, any>): void {
    this.sent.push(message)
  }
  kill = vi.fn(() => void queueMicrotask(() => this.emit('exit', 0)))
}

const modelDir = (): string => join(paths.userData, 'tinyasr', 'tinyasr-v1')

/** Sparse files of the pinned sizes: the engine reads only the size before the speech process does. */
function download(language: string): void {
  mkdirSync(modelDir(), { recursive: true })
  for (const file of tinyAsrFilesFor(language, paths.locale)) {
    writeFileSync(join(modelDir(), file.filename), '')
    truncateSync(join(modelDir(), file.filename), file.bytes)
  }
}

const speech = (): Float32Array => new Float32Array(16_000).fill(0.1)
let child: Child

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'metis-tiny-'))
  paths.addon = join(paths.userData, 'tinyasr-core.node')
  paths.locale = 'en-US'
  writeFileSync(paths.addon, '')
  child = new Child()
  host.fork.mockReset().mockReturnValue(child)
})

afterEach(async () => {
  await parakeetRelease().catch(() => undefined)
  rmSync(paths.userData, { recursive: true, force: true })
})

describe('TinyASR files', () => {
  it('takes two language files and the detector for an automatic language', async () => {
    download('auto')
    const installed = await installedTinyAsr('auto')
    expect(installed?.files.packs).toHaveLength(2)
    expect(installed?.files.detector).not.toBeNull()
    expect(installed?.speech).toEqual({ candidates: ['en', 'fr'], fallback: 'en' })
  })

  it('leads with the computer language until the detector answers', async () => {
    paths.locale = 'fr-CA'
    download('auto')
    expect((await installedTinyAsr('auto'))?.speech.fallback).toBe('fr')
  })

  it('asks for the file of a language chosen later', async () => {
    download('French')
    expect((await installedTinyAsr('French'))?.files.packs).toHaveLength(1)
    expect(await installedTinyAsr('auto')).toBeNull()
    expect(tinyAsrModelTier('auto').files).toEqual(tinyAsrFilesFor('auto', 'en-US'))
  })

  it('is not installed without the component, or for a language it does not know', async () => {
    download('auto')
    expect(await installedTinyAsr('Welsh')).toBeNull()
    rmSync(paths.addon)
    expect(await installedTinyAsr('auto')).toBeNull()
    await expect(tinyAsrTranscribe(speech())).rejects.toThrow('No installed speech model')
    expect(host.fork).not.toHaveBeenCalled()
  })
})

describe('a TinyASR request to the speech process', () => {
  it('names the files, the languages and the side of the call', async () => {
    download('auto')
    const text = tinyAsrTranscribe(speech(), { language: 'auto', side: 'you', partial: true })
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    expect(child.sent[0]).toMatchObject({
      type: 'transcribe',
      files: { kind: 'tinyasr' },
      speech: { candidates: ['en', 'fr'], fallback: 'en', side: 'you', partial: true }
    })
    child.emit('message', { type: 'result', id: child.sent[0].id, text: 'hello' })
    expect(await text).toBe('hello')
    // It is the lightest model: the notice that offers a lighter one must not come for it.
    expect(pace.timedDecode).not.toHaveBeenCalled()
  })

  it('counts a window that names no side as the person, not the other side', async () => {
    download('auto')
    const text = tinyAsrTranscribe(speech())
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    expect(child.sent[0]).toMatchObject({ speech: { side: 'you' } })
    child.emit('message', { type: 'result', id: child.sent[0].id, text: '' })
    await text
  })

  it('fails the window in flight when the model is removed, and every one after it', async () => {
    download('auto')
    const text = tinyAsrTranscribe(speech())
    const failed = expect(text).rejects.toThrow('cancelled')
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    await removeTinyAsrModels()
    await failed
    expect(child.kill).toHaveBeenCalled()
    expect(existsSync(modelDir())).toBe(false)
    expect(existsSync(join(paths.userData, 'tinyasr', '.user-removed'))).toBe(true)
    await expect(tinyAsrTranscribe(speech())).rejects.toThrow('No installed speech model')
  })

  it('ends the speech process on quit while it decodes', async () => {
    download('auto')
    const failed = expect(tinyAsrTranscribe(speech())).rejects.toThrow()
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    killParakeetHostForQuit()
    await failed
    expect(child.kill).toHaveBeenCalled()
  })
})

describe('a TinyASR component or file that does not load', () => {
  it.each([
    'The TinyASR component could not be loaded.',
    'A TinyASR model file is missing or damaged.'
  ])('counts as unable to run until the model is removed: %s', async (message) => {
    download('auto')
    const told = vi.fn()
    onTinyAsrLoadFailure(told)
    const failed = expect(tinyAsrTranscribe(speech())).rejects.toThrow(message)
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    child.emit('message', { type: 'error', id: child.sent[0].id, message })
    await failed
    expect(await tinyAsrCanRun('auto')).toBe(false)
    expect(await installedTinyAsr('auto')).toBeNull()
    expect(told).toHaveBeenCalledTimes(1)
    await removeTinyAsrModels()
    expect(await tinyAsrCanRun('auto')).toBe(true)
  })

  it('stays usable after any other failure', async () => {
    download('auto')
    const failed = expect(tinyAsrTranscribe(speech())).rejects.toThrow('busy')
    await vi.waitFor(() => expect(child.sent).toHaveLength(1))
    child.emit('message', { type: 'error', id: child.sent[0].id, message: 'busy' })
    await failed
    expect(await tinyAsrCanRun('auto')).toBe(true)
  })
})
