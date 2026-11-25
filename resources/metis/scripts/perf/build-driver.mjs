// Bundles the benchmark driver with esbuild (electron stubbed, @shared aliased) into a single node file.
import { build } from 'esbuild'
import { resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../..')
await build({
  entryPoints: [resolve(root, 'scripts/perf/cli-latency-driver.ts')],
  outfile: process.argv[2],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  alias: { electron: resolve(root, 'scripts/perf/electron-stub.mjs'), '@shared': resolve(root, 'src/shared') },
  logLevel: 'error'
})
