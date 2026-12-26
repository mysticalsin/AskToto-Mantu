/**
 * manifest.ts — the on-device speech packs, pinned per file (M2-0475).
 *
 * The per-file bytes and sha256 below are the ones in resources/runtime-assets-manifest.json; manifest.test.ts
 * fails on any difference, so the downloadable pack and the packaged floor can never drift apart silently.
 *
 * SOURCES ARE IMMUTABLE. A source URL is pinned to a commit (per-file hosts) or to an archive whose own byte
 * count and sha256 are pinned, never to a branch. An upstream pin that has not been recorded yet is `null`:
 * the engine then refuses to fetch (error kind 'http') instead of guessing a URL. Recording the value is the
 * only change needed to enable that pack. A different first source (for example an R2 route) can replace the
 * URL without touching a single file pin, because every extracted or downloaded file is checked against its
 * own pin regardless of where it came from.
 */

export type SpeechPackComponentId = 'asr.whisper-base-q8' | 'asr.parakeet-tdt-0.6b-v3-int8'

export interface SpeechPackFile {
  /** Installed path relative to the pack directory, forward slashes. */
  readonly path: string
  /** Immutable upstream path when the installed model layout differs from the source repository layout. */
  readonly sourcePath?: string
  readonly bytes: number
  readonly sha256: string
}

export interface SpeechPackArchivePin {
  readonly url: string
  readonly bytes: number
  readonly sha256: string
}

export type SpeechPackSource =
  | {
      readonly kind: 'files'
      /** Immutable prefix (commit-pinned); each file is fetched from `${baseUrl}/${file.path}`. Null = not recorded yet. */
      readonly baseUrl: string | null
    }
  | {
      readonly kind: 'archive'
      /** The upstream archive pinned by its own length and digest. Null = not recorded yet. */
      readonly archive: SpeechPackArchivePin | null
      /** Directory inside the archive that holds the pinned files. */
      readonly entryPrefix: string
      /** Upper bound on the total size of everything extracted. */
      readonly extractCapBytes: number
    }

export interface SpeechPackComponent {
  readonly id: SpeechPackComponentId
  /** Pack-layout revision directory under userData/speech-packs/<id>/, not the upstream model version. */
  readonly version: string
  readonly files: readonly SpeechPackFile[]
  readonly source: SpeechPackSource
}

/** The fixture the self-test decodes before a pack may be activated. */
export const SELF_TEST_FIXTURE = {
  name: 'en.wav',
  bytes: 184_608,
  sha256: '148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6'
} as const

/** Commit of Xenova/whisper-base whose files all match the pins below (every file sha256-checked, not only the LFS oids:
 *  the 2023-09-01 commit d33af214 serves older merges.txt, tokenizer and special-token files). */
export const WHISPER_BASE_REVISION = 'd865b4279cba88974479089df9b3a325c5ecba52'

/** Commit of csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8, rebuilt with the int8 accuracy fix. */
export const PARAKEET_REVISION = '47ae16ffe8296c615b38407145d645adf5f9e8c0'

/** Reserved for an archive-sourced Parakeet mirror; current upstream is commit-pinned per file. */
export const PARAKEET_ARCHIVE_PIN: SpeechPackArchivePin | null = null

const PARAKEET_SOURCE_DIR = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'

export const WHISPER_BASE_Q8: SpeechPackComponent = {
  id: 'asr.whisper-base-q8',
  // Revision 2 stores the immutable model under transformers.js' expected Xenova/whisper-base path.
  // The prior flat revision and its marker remain intact until an explicit verified repair succeeds.
  version: '2',
  source: {
    kind: 'files',
    baseUrl: `https://huggingface.co/Xenova/whisper-base/resolve/${WHISPER_BASE_REVISION}`
  },
  files: [
    {
      path: 'Xenova/whisper-base/config.json',
      sourcePath: 'config.json',
      bytes: 2248,
      sha256: 'd1d347fdb422e6347c2f843a90d375aa67ea3f4b3e20d2c3075f9a9f6243685b'
    },
    {
      path: 'Xenova/whisper-base/generation_config.json',
      sourcePath: 'generation_config.json',
      bytes: 3776,
      sha256: '3bba359e33fdd6dc1c10f71846a477d339b0242f462f70ea1dd73274caa38d05'
    },
    {
      path: 'Xenova/whisper-base/merges.txt',
      sourcePath: 'merges.txt',
      bytes: 493869,
      sha256: '2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6'
    },
    {
      path: 'Xenova/whisper-base/normalizer.json',
      sourcePath: 'normalizer.json',
      bytes: 52666,
      sha256: 'bf1c507dc8724ca9cf9903640dacfb69dae2f00edee4f21ceba106a7392f26dd'
    },
    {
      path: 'Xenova/whisper-base/onnx/decoder_model_merged_quantized.onnx',
      sourcePath: 'onnx/decoder_model_merged_quantized.onnx',
      bytes: 53707539,
      sha256: 'a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861'
    },
    {
      path: 'Xenova/whisper-base/onnx/encoder_model_quantized.onnx',
      sourcePath: 'onnx/encoder_model_quantized.onnx',
      bytes: 23200850,
      sha256: '3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9'
    },
    {
      path: 'Xenova/whisper-base/preprocessor_config.json',
      sourcePath: 'preprocessor_config.json',
      bytes: 339,
      sha256: 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'
    },
    {
      path: 'Xenova/whisper-base/special_tokens_map.json',
      sourcePath: 'special_tokens_map.json',
      bytes: 2194,
      sha256: 'e67ae3a0aaa99abcd9f187138e12db1f65c16a14761c50ef10eef2c174a7a691'
    },
    {
      path: 'Xenova/whisper-base/tokenizer.json',
      sourcePath: 'tokenizer.json',
      bytes: 2480466,
      sha256: '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'
    },
    {
      path: 'Xenova/whisper-base/tokenizer_config.json',
      sourcePath: 'tokenizer_config.json',
      bytes: 282683,
      sha256: '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce'
    },
    {
      path: 'Xenova/whisper-base/vocab.json',
      sourcePath: 'vocab.json',
      bytes: 1036584,
      sha256: '50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a'
    }
  ]
}

export const PARAKEET_TDT_V3_INT8: SpeechPackComponent = {
  id: 'asr.parakeet-tdt-0.6b-v3-int8',
  // Revision 3 is the rebuilt TDT v3; revision 2 was Parakeet Ultra.
  version: '3',
  source: {
    kind: 'files',
    baseUrl: `https://huggingface.co/csukuangfj/${PARAKEET_SOURCE_DIR}/resolve/${PARAKEET_REVISION}`
  },
  files: [
    {
      path: 'decoder.int8.onnx',
      bytes: 11845274,
      sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'
    },
    {
      path: 'encoder.int8.onnx',
      bytes: 653312901,
      sha256: '269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8'
    },
    {
      path: 'joiner.int8.onnx',
      bytes: 6355277,
      sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'
    },
    { path: 'tokens.txt', bytes: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' }
  ]
}

/** The build shipped before (Moondream Parakeet Ultra int8). A PC that has it keeps using it until the person
 *  updates: the descriptor must stay exactly as it was, its identity is what the installed marker records. */
export const PARAKEET_ULTRA_INT8: SpeechPackComponent = {
  id: 'asr.parakeet-tdt-0.6b-v3-int8',
  version: '2',
  source: {
    kind: 'files',
    baseUrl: `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8/resolve/402e1190ce85b9793118ee223db21fb0d12f52db`
  },
  files: [
    {
      path: 'decoder.int8.onnx',
      bytes: 11845274,
      sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922'
    },
    {
      path: 'encoder.int8.onnx',
      bytes: 652282345,
      sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3'
    },
    {
      path: 'joiner.int8.onnx',
      bytes: 6355277,
      sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2'
    },
    { path: 'tokens.txt', bytes: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' }
  ]
}

export const SPEECH_PACK_COMPONENTS: readonly SpeechPackComponent[] = [WHISPER_BASE_Q8, PARAKEET_TDT_V3_INT8]

export function componentBytes(component: SpeechPackComponent): number {
  return component.files.reduce((n, f) => n + f.bytes, 0)
}

/** Actual network bytes for the manifest source; archive packs report archive bytes, not extracted size. */
export function componentDownloadBytes(component: SpeechPackComponent): number {
  return component.source.kind === 'archive'
    ? (component.source.archive?.bytes ?? componentBytes(component))
    : componentBytes(component)
}

/** A URL that names a branch can serve different bytes tomorrow; refuse it before the network is touched. */
export function isImmutableUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (/\/refs\/heads\//i.test(parsed.pathname)) return false
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parsed.hostname === 'raw.githubusercontent.com') {
    return parts.length >= 4 && /^[0-9a-f]{40}$/i.test(parts[2])
  }
  const repositoryToken = parts.findIndex((part) => /^(resolve|blob|raw|tree)$/i.test(part))
  return repositoryToken >= 0 ? /^[0-9a-f]{40}$/i.test(parts[repositoryToken + 1] ?? '') : true
}

/** Where one pinned file is fetched from, or null when the source pin has not been recorded. */
export function speechPackFileUrl(component: SpeechPackComponent, file: SpeechPackFile): string | null {
  const source = component.source
  if (source.kind !== 'files' || source.baseUrl === null) return null
  return `${source.baseUrl}/${file.sourcePath ?? file.path}`
}
