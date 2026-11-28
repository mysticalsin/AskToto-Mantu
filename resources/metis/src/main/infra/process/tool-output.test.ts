import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFile: execFileMock }
})

import { childEnv } from '../../child-env'
import { readToolOutput } from './tool-output'

interface ExecOptions {
  timeout?: number
  windowsHide?: boolean
  shell?: boolean
  env?: NodeJS.ProcessEnv
}

const FIXTURE_INGEST = 'fixture-ingest-secret'
const FIXTURE_OPENAI = 'fixture-openai-key'
const FIXTURE_GEMINI = 'fixture-gemini-key'
const FIXTURE_VALUES = [FIXTURE_INGEST, FIXTURE_OPENAI, FIXTURE_GEMINI, 'fixture-hf-token']

function stubParentSecrets(): void {
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubEnv('HOME', '/home/fixture')
  vi.stubEnv('METIS_OPERATOR_INGEST_SECRET', FIXTURE_INGEST)
  vi.stubEnv('OPENAI_API_KEY', FIXTURE_OPENAI)
  vi.stubEnv('openai_api_key', FIXTURE_OPENAI)
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key')
  vi.stubEnv('GEMINI_API_KEY', FIXTURE_GEMINI)
  vi.stubEnv('HF_TOKEN', 'fixture-hf-token')
}

function expectNoFixtureSecret(env: NodeJS.ProcessEnv | undefined): void {
  expect(env).toBeTruthy()
  expect(env).not.toBe(process.env)
  expect(env?.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
  expect(env?.OPENAI_API_KEY).toBeUndefined()
  expect(env?.openai_api_key).toBeUndefined()
  expect(env?.GEMINI_API_KEY).toBeUndefined()
  expect(env?.HF_TOKEN).toBeUndefined()
  for (const value of Object.values(env ?? {})) {
    for (const secret of FIXTURE_VALUES) expect(value).not.toBe(secret)
  }
}

type ExecCallback = (err: Error | null, stdout?: string) => void

function lastOptions(): ExecOptions {
  const call = execFileMock.mock.calls.at(-1)
  expect(call).toBeTruthy()
  return call?.[2] as ExecOptions
}

function onExec(run: (options: ExecOptions) => string): void {
  execFileMock.mockImplementation((_file: string, _args: readonly string[], options: ExecOptions, cb: ExecCallback) => {
    cb(null, run(options))
  })
}

describe('readToolOutput env option', () => {
  beforeEach(() => {
    execFileMock.mockReset()
    stubParentSecrets()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('passes env as a fourth argument and keeps timeout as the third', async () => {
    onExec(() => '41')
    const env = childEnv()
    const text = await readToolOutput('/usr/bin/pmset', ['-g', 'batt'], 1_234, { env })
    expect(text).toBe('41')
    const [file, args, options] = execFileMock.mock.calls[0]
    expect(file).toBe('/usr/bin/pmset')
    expect(args).toEqual(['-g', 'batt'])
    expect(options.timeout).toBe(1_234)
    expect(typeof options.timeout).toBe('number')
    expect(options.shell).toBe(false)
    expect(options.windowsHide).toBe(true)
    expect(options.env).toBe(env)
    expectNoFixtureSecret(options.env)
  })

  it('keeps the 5s default timeout when the third argument is undefined and env is fourth', async () => {
    onExec(() => '')
    const env = { PATH: '/usr/bin:/bin' }
    await readToolOutput('tool', ['-g'], undefined, { env })
    const options = lastOptions()
    expect(options.timeout).toBe(5_000)
    expect(typeof options.timeout).toBe('number')
    expect(options.shell).toBe(false)
    expect(options.env).toBe(env)
    expectNoFixtureSecret(options.env)
  })

  it('returns empty when the tool fails and still does not inherit the parent env', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        cb(new Error(FIXTURE_INGEST))
      }
    )
    const env = childEnv()
    const text = await readToolOutput('/usr/bin/pmset', ['-g'], 50, { env })
    expect(text).toBe('')
    expect(text).not.toContain(FIXTURE_INGEST)
    const options = lastOptions()
    expect(options.timeout).toBe(50)
    expect(options.shell).toBe(false)
    expect(options.env).toBe(env)
    expectNoFixtureSecret(options.env)
  })

  it('returns empty when execFile throws and the supplied env was the child env', async () => {
    execFileMock.mockImplementation(() => {
      throw new Error('spawn refused')
    })
    const env = childEnv()
    expect(await readToolOutput('/usr/bin/pmset', ['-g', 'batt'], 80, { env })).toBe('')
    const options = lastOptions()
    expect(options.timeout).toBe(80)
    expect(options.shell).toBe(false)
    expect(options.env).toEqual(env)
    expectNoFixtureSecret(options.env)
  })

  it('forwards an empty env instead of inheriting the parent', async () => {
    onExec(() => 'ok')
    const env = {}
    expect(await readToolOutput('/usr/bin/pmset', ['-g'], 10, { env })).toBe('ok')
    const options = lastOptions()
    expect(options.timeout).toBe(10)
    expect(typeof options.timeout).toBe('number')
    expect(options.shell).toBe(false)
    expect(options.windowsHide).toBe(true)
    expect(options.env).toBe(env)
    expect(options.env).not.toBe(process.env)
    expect(options.env?.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
    expect(options.env?.OPENAI_API_KEY).toBeUndefined()
  })

  it('returns empty on a timeout error and still passes the child env', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        const error = Object.assign(new Error('timed out'), { killed: true, code: 'ETIMEDOUT' })
        cb(error)
      }
    )
    const env = childEnv()
    expect(await readToolOutput('/usr/bin/pmset', ['-g', 'batt'], 25, { env })).toBe('')
    const options = lastOptions()
    expect(options.timeout).toBe(25)
    expect(typeof options.timeout).toBe('number')
    expect(options.shell).toBe(false)
    expect(options.env).toBe(env)
    expectNoFixtureSecret(options.env)
  })

  it('keeps each caller env when two reads overlap', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        setTimeout(() => cb(null, '1'), 0)
      }
    )
    const first = childEnv()
    const second = { PATH: '/usr/bin' }
    const [left, right] = await Promise.all([
      readToolOutput('/usr/bin/pmset', ['-g'], 40, { env: first }),
      readToolOutput('/usr/bin/pmset', ['-g', 'batt'], 41, { env: second })
    ])
    expect(left).toBe('1')
    expect(right).toBe('1')
    const specs = execFileMock.mock.calls.map((call) => call[2] as ExecOptions)
    expect(specs.map((options) => options.env)).toEqual([first, second])
    expect(specs[0].timeout).toBe(40)
    expect(specs[1].timeout).toBe(41)
    for (const options of specs) {
      expect(options.shell).toBe(false)
      expect(typeof options.timeout).toBe('number')
      expect(options.env).not.toBe(process.env)
      expect(options.env?.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
      expect(options.env?.OPENAI_API_KEY).toBeUndefined()
    }
  })
})
