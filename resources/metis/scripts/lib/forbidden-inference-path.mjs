import { LEAN_SHERPA_GENERIC_PACKAGE, leanSherpaPlatformPackage } from './lean-sherpa-runtime.mjs'

const FORBIDDEN_PATTERNS = [
  /(?:^|\/)node_modules\/(?:@huggingface\/transformers|@xenova\/transformers|onnxruntime-(?:common|node|web)|sherpa-onnx-[^/]+|sharp|@img)(?:\/|$)/i,
  /(?:^|\/)out\/main\/(?:whisper-asr-host|parakeet-asr-host|parakeet-extract-host|speaker-embedding-host)\.(?:js|jsc)$/i,
  /(?:^|\/)out\/renderer\/assets\/(?:whisper\.worker-|ort-wasm-|[^/]*onnxruntime)/i,
  /(?:^|\/)out\/renderer\/.*whisper\.worker/i,
  /\.(?:onnx|gguf|ggml|safetensors|tflite|pt|pth|npy|npz)$/i,
  /(?:^|\/)(?:pytorch_model|model|weights|encoder|decoder|joiner)\.(?:bin|pt|pth)$/i
]

/**
 * `allowance` ({ platform, arch }) admits only the lean on-device speech runtime of that target (LS-2): the generic
 * sherpa-onnx-node loader, the target's own sherpa-onnx-<platform>-<arch> package and the Parakeet host entry. The
 * allowed segment is masked rather than the whole pattern skipped, so a nested forbidden package or a weight file
 * inside an allowed directory is still rejected.
 */
export function isForbiddenInferencePath(path, allowance) {
  let normalized = String(path).replace(/\\/g, '/').replace(/^\/+/, '')
  if (allowance) {
    const nativePackage = leanSherpaPlatformPackage(allowance.platform, allowance.arch)
    normalized = normalized
      .replace(
        new RegExp(`(^|/)node_modules/(?:${LEAN_SHERPA_GENERIC_PACKAGE}|${nativePackage})(?=/|$)`, 'gi'),
        '$1node_modules/lean-speech-runtime'
      )
      .replace(/(^|\/)out\/main\/parakeet-asr-host\.(?:js|jsc)$/i, '$1out/main/lean-speech-host')
  }
  return FORBIDDEN_PATTERNS.some((pattern) => pattern.test(normalized))
}
