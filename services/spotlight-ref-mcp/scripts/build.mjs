import * as esbuild from 'esbuild'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
mkdirSync(path.join(root, 'dist'), { recursive: true })

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/server.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/server.mjs',
  sourcemap: false,
  legalComments: 'none',
  charset: 'utf8',
  minify: false,
  treeShaking: true,
  logLevel: 'warning'
})
