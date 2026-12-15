/** Load the product decoder through esbuild so a plain node process can call it. */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { benchFrenchHint } from './french-hint.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../..')

let ready = null

async function loadHost() {
  if (ready) return ready
  ready = (async () => {
    const outdir = mkdtempSync(join(tmpdir(), 'asr-bench-host-'))
    const outfile = join(outdir, 'host.mjs')
    // The bundle lives in the sandbox temp dir. require() must start at the repo
    // package so sherpa-onnx-node resolves from this checkout, not from /tmp.
    const requireFrom = JSON.stringify(pathToFileURL(join(repoRoot, 'package.json')).href)
    const runtimeDir = JSON.stringify(join(repoRoot, 'out', 'main'))
    await esbuild.build({
      absWorkingDir: repoRoot,
      entryPoints: [join(here, 'host-entry.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile,
      alias: { '@shared': join(repoRoot, 'src/shared') },
      external: ['electron', 'sherpa-onnx-node', 'onnxruntime-node'],
      banner: {
        js:
          'import { createRequire as __createRequire } from "node:module";\n' +
          `const require = __createRequire(${requireFrom});\n` +
          `const __dirname = ${runtimeDir};`
      },
      logLevel: 'silent'
    })
    return import(pathToFileURL(outfile).href)
  })()
  return ready
}

export async function createEngine(modelDir) {
  const host = await loadHost()
  await host.warmup(modelDir)
  return {
    model: modelDir,
    transcribe: (samples, clip) => host.transcribePcm(samples, modelDir, benchFrenchHint(clip && clip.id))
  }
}
