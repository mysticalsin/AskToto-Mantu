import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

export const REPO_ROOT = join(here, '..')
export const LOCAL_MODEL_ID = 'superwhisper-s1-mini'
export const LOCAL_MODEL_DIR = join(REPO_ROOT, 'resources', 'local-llm', 'models', LOCAL_MODEL_ID)
export const LOCAL_MODEL_LICENSE = Object.freeze({
  path: join(REPO_ROOT, 'resources', 'local-llm', 'LICENSE.APACHE-2.0.txt'),
  bytes: 11_344,
  sha256: '2410613f992aef11cab1ca584d5732068b6038da37bd140092f09f61dd1c31bd'
})

// Build-time supply-chain manifest. The upstream revision, byte length, and SHA-256 are all immutable
// supply-chain gates. Keep them identical to src/main/llm/local-models.ts. Build-input and packaged
// inventory verification both hash the compact model against these pins; runtime verifies the same
// packaged bytes before inference. Development/unbundled downloads retain these checks too.
export const LOCAL_MODEL_ASSETS = Object.freeze([
  Object.freeze({
    file: 'model.gguf',
    sourceFile: 's1-mini-q4_k_m.gguf',
    url: 'https://huggingface.co/superwhisper/s1-mini-GGUF/resolve/34add00a48a2e5d24e5a4ee5405a99620a3a240c/s1-mini-q4_k_m.gguf',
    bytes: 484_219_808,
    sha256: '3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634'
  })
])

/** Complete immutable local-llm inventory, relative to its resource root. No cache/extra models. */
export const LOCAL_MODEL_PAYLOAD = Object.freeze([
  Object.freeze({
    path: basename(LOCAL_MODEL_LICENSE.path),
    bytes: LOCAL_MODEL_LICENSE.bytes,
    sha256: LOCAL_MODEL_LICENSE.sha256
  }),
  ...LOCAL_MODEL_ASSETS.map((asset) => Object.freeze({
    path: `models/${LOCAL_MODEL_ID}/${asset.file}`,
    bytes: asset.bytes,
    sha256: asset.sha256
  }))
])
