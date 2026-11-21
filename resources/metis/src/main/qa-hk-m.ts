/**
 * qa-hk-m.ts — the app side of scripts/qa/hk-m.mjs, the packaged sidecar-supervision proof.
 *
 * The harness launches the installed app against a throwaway ASKTOTO_USERDATA profile with
 * METIS_HK_M_SCENARIO=<row>, waits for the row's content-free marker, then SIGKILLs main. This module holds
 * each row's owned work open (a blocked ffmpeg decode, a registry write loop) and stamps the marker once the
 * work is genuinely in flight. It reads no user data: the decode source is generated silence inside the
 * throwaway profile.
 *
 * Inert unless the app is packaged AND running on an isolated QA profile AND the env names a known row.
 */
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuditEvent } from './logger'
import type { bundledFfmpegPath, startFfmpegDecode } from './ffmpeg-decoder'
import type { recordSidecarIntent } from './infra/process/registry'

export const HK_M_SCENARIOS = ['idle', 'ffmpeg-import', 'registry-write'] as const
export type HkMScenario = (typeof HK_M_SCENARIOS)[number]

export type HkMMarker = Extract<AuditEvent, 'hk-m.ffmpeg-import' | 'hk-m.registry-write'>

export function hkMScenarioFromEnv(env: NodeJS.ProcessEnv, packaged: boolean): HkMScenario | null {
  if (!packaged || !env.ASKTOTO_USERDATA?.trim()) return null
  const value = env.METIS_HK_M_SCENARIO
  return HK_M_SCENARIOS.find((scenario) => scenario === value) ?? null
}

/** Content-free detail for hk-m.setup-failed: the row and the error's class name, never its message. */
export function hkMSetupFailedDetail(row: HkMScenario, error: unknown): { row: HkMScenario; error: string } {
  if (!(error instanceof Error)) return { row, error: 'NonError' }
  return { row, error: /^[A-Za-z_$][\w$]{0,63}$/.test(error.name) ? error.name : 'Error' }
}

export interface HkMDeps {
  readonly audit: (event: HkMMarker) => void
  /** Start a real ffmpeg decode that stays blocked mid-decode; resolves once the decoder is producing. */
  readonly holdFfmpegDecode: () => Promise<void>
  /** Append sidecar-registry records continuously until the process dies. */
  readonly writeRegistryUntilKilled: () => void
  readonly onError: (scenario: HkMScenario, error: unknown) => void
}

export async function runHkMScenario(scenario: HkMScenario, deps: HkMDeps): Promise<void> {
  try {
    switch (scenario) {
      case 'idle':
        return
      case 'ffmpeg-import':
        await deps.holdFfmpegDecode()
        deps.audit('hk-m.ffmpeg-import')
        return
      case 'registry-write':
        deps.audit('hk-m.registry-write')
        deps.writeRegistryUntilKilled()
        return
    }
  } catch (error) {
    deps.onError(scenario, error)
  }
}

const HK_M_DECODE_SECONDS = 600
const REGISTRY_WRITE_INTERVAL_MS = 2

/**
 * The runtime pieces the production rows drive. index.ts passes its own static imports: the bytecode-compiled main
 * cannot load modules lazily, and importing them here would drag the Electron-bound modules into this file's unit test.
 */
export interface HkMModules {
  readonly bundledFfmpegPath: typeof bundledFfmpegPath
  readonly startFfmpegDecode: typeof startFfmpegDecode
  readonly recordSidecarIntent: typeof recordSidecarIntent
}

export function productionHkMDeps(
  modules: HkMModules,
  audit: HkMDeps['audit'],
  onError: HkMDeps['onError'],
  profileDir: string,
  resourcesDir: string
): HkMDeps {
  return {
    audit,
    onError,
    holdFfmpegDecode: async () => {
      const executable = modules.bundledFfmpegPath(resourcesDir)
      if (!executable) throw new Error('bundled ffmpeg missing')
      await mkdir(profileDir, { recursive: true })
      const source = join(profileDir, 'hk-m-silence.wav')
      await access(source).catch(() => writeFile(source, silentWav(HK_M_DECODE_SECONDS)))
      await new Promise<void>((resolve, reject) => {
        let running = false
        const started = modules.startFfmpegDecode(executable, source, 0, {
          // The first decoded window proves ffmpeg is producing; never resolving the chunk stops the reader,
          // so ffmpeg blocks on its full output pipe and stays alive until main dies.
          onChunk: () => {
            if (!running) {
              running = true
              resolve()
            }
            return new Promise<void>(() => {})
          },
          onComplete: async () => {
            if (!running) reject(new Error('ffmpeg decode finished before it could be held open'))
          },
          onError: async (error) => reject(error)
        })
        void started.completed
      })
    },
    writeRegistryUntilKilled: () => {
      void (async () => {
        for (;;) {
          modules.recordSidecarIntent('llama-server', ['hk-m-registry-write'])
          await new Promise((resolve) => setTimeout(resolve, REGISTRY_WRITE_INTERVAL_MS))
        }
      })()
    }
  }
}

/** 16 kHz mono 16-bit PCM silence with a valid RIFF header. */
function silentWav(seconds: number): Buffer {
  const dataBytes = seconds * 16_000 * 2
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16_000, 24)
  header.writeUInt32LE(32_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataBytes, 40)
  return Buffer.concat([header, Buffer.alloc(dataBytes)])
}
