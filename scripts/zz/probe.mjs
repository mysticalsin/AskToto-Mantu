// node probe5.mjs <test file>… (started in the root of the tree): like probe4, with import.meta.url of the entry and
// STUBS as JSON {"module path": "module code"}. It takes esbuild from the tree, so no copy of it has to go there.
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.cwd()
const { build } = createRequire(root + '/package.json')('esbuild')
const stubs = JSON.parse(process.env.STUBS || '{}')
const plugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => {
      if (!a.importer) return
      const p = a.path.startsWith('.') ? resolve(dirname(a.importer), a.path).slice(root.length + 1) : a.path
      if (p in stubs) return { path: p, namespace: 'stub' }
    })
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js', resolveDir: root }))
  }
}
for (const f of process.argv.slice(2)) {
  const out = process.env.OUT + '/p5-' + f.replace(/\W/g, '_') + '.cjs'
  try {
    await build({
      entryPoints: [f], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent', plugins: [plugin],
      alias: { vitest: root + '/scripts/zz/vt.cjs', '@shared': root + '/src/shared' },
      define: { 'import.meta.url': JSON.stringify(pathToFileURL(resolve(f)).href), __METIS_QA_IDENTITY__: 'false', __METIS_FEEDBACK_EMAIL__: '""', __dirname: JSON.stringify(dirname(resolve(f))) }, external: ['sherpa-onnx-node', '*.node'], jsx: 'automatic'
    })
  } catch (e) { console.log('build', f, String(e.message).slice(0, 600)); continue }
  const r = spawnSync(process.execPath, [out], { cwd: root, encoding: 'utf8', timeout: 100000, env: { ...process.env, N: f, NODE_PATH: root + '/node_modules' } })
  console.log(r.stdout.slice(-2600) || r.stderr.slice(0, 1500))
}
