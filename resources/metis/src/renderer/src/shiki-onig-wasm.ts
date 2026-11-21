/**
 * Oniguruma for Shiki, as a real .wasm asset rather than a base64 blob inside a .js chunk.
 * `import('shiki/wasm')` is aliased here for the production renderer build. The default export
 * is what `createOnigurumaEngine` calls: it must return the wasm exports.
 */
import wasmUrl from 'shiki/dist/onig.wasm?url'

export default async function loadOniguruma(imports: WebAssembly.Imports): Promise<WebAssembly.Exports> {
  const response = await fetch(wasmUrl)
  const bytes = await response.arrayBuffer()
  const { instance } = await WebAssembly.instantiate(bytes, imports)
  return instance.exports
}
