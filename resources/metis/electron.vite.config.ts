import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { rendererInputs } from './scripts/design/renderer-inputs'

// MQA-207. A V8 code cache is per-ARCHITECTURE: V8 only accepts cached data produced by a matching
// V8 build. electron-vite emits exactly ONE out/main/index.jsc, compiled by spawning the build host's
// own Electron — so on an Apple Silicon host that blob is arm64 bytecode. electron-builder's
// --universal package merges the two sub-builds into a SINGLE app.asar, so the x86_64 slice is handed
// bytecode it cannot load and dies on launch, before any of our code runs, with:
//
//   Error: Invalid or incompatible cached data (cachedDataRejected)
//     at Module._extensions..jsc (out/main/bytecode-loader.cjs:50:11)
//
// Reported from a real launch of the 1.6.0 universal DMG, and reproducible with the exact command
// scripts/check-packaged-launch.mjs prints for a maintainer:
//   arch -x86_64 release/mac-universal/Metis.app/Contents/MacOS/Metis
// No single blob satisfies both slices, so a universal package cannot use bytecode at all.
//
// Bytecode therefore stays ON wherever the package is single-architecture (Windows, and the
// arm64-only installers:mac / release:mas chains) and is turned OFF only for the mac UNIVERSAL
// chains, which set ASKTOTO_MAC_UNIVERSAL=1 on their `npm run build` step (package.json: dist,
// dist:local, release:build:mac). The flag is used rather than process.platform because the SAME
// macOS host builds both kinds, so the platform cannot tell them apart.
//
// The trade-off is deliberate: the mac universal artifact ships a readable main-process bundle
// instead of bytecode. An app that starts beats an app that is obfuscated and does not.
const MAC_UNIVERSAL = process.env.ASKTOTO_MAC_UNIVERSAL === '1'

// The QA-identity build and no other (package.json dist:qa-identity sets METIS_QA_IDENTITY=1). Compiled in as
// a literal, so every branch guarded by QA_IDENTITY_BUILD (src/main/qa-identity.ts) is dropped from shipping
// bytes; scripts/check-packaged-runtime.mjs verifies that on every package.
const QA_IDENTITY = process.env.METIS_QA_IDENTITY === '1'
const FEEDBACK_EMAIL = process.env.METIS_FEEDBACK_EMAIL?.trim() || ''
const PACKAGE_PROFILE = process.env.METIS_PACKAGE_PROFILE ?? 'full'
if (PACKAGE_PROFILE !== 'full' && PACKAGE_PROFILE !== 'lean') {
  throw new Error(`METIS_PACKAGE_PROFILE must be exactly "full" or "lean"; received ${JSON.stringify(PACKAGE_PROFILE)}`)
}

export default defineConfig({
  main: {
    define: {
      __METIS_QA_IDENTITY__: JSON.stringify(QA_IDENTITY),
      __METIS_PACKAGE_PROFILE__: JSON.stringify(PACKAGE_PROFILE)
    },
    // electron-vite compiles the main-process bundle to V8 bytecode (.jsc): the shipped app carries
    // no readable main-process JS at all — prompts, brain/ingest logic, and LLM orchestration can't be
    // read out of the asar. Renderer/preload stay minified-only (a sandboxed preload and a Chromium
    // renderer can't load bytecode). This is a hardening bar, not absolute protection.
    build: {
      // bytecode: true everywhere EXCEPT the mac universal package — see the MQA-207 note above.
      bytecode: !MAC_UNIVERSAL,
      // A readable Windows CI diagnostic maps startup stacks to their original source without changing
      // packaged builds. The diagnostic workflow never packages or releases this output.
      sourcemap: process.env.METIS_QA_STARTUP_SOURCEMAP === '1',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // Parakeet's sherpa/ONNX runtime is isolated from both the main event loop and Whisper's
          // transformers/ONNX runtime. Keeping it as a distinct entry is required on Windows too,
          // where the two native runtimes ship colliding DLL names.
          'parakeet-asr-host': resolve(__dirname, 'src/main/parakeet-asr-host.ts'),
          // Speaker embeddings have their own sherpa/ONNX utility process so neither native constructor
          // nor compute can block Electron's main loop or share Whisper's native runtime on Windows.
          'speaker-embedding-host': resolve(__dirname, 'src/main/speaker-embedding-host.ts'),
          // Runtime recovery from a missing Windows Parakeet bundle must never shell out to tar.exe or
          // freeze the overlay while the safe in-process extractor is running.
          'parakeet-extract-host': resolve(__dirname, 'src/main/parakeet-extract-host.ts'),
          // MQA-234: the whisper utilityProcess child. Its own entry so it never shares a chunk with
          // main — the whole point is that transformers/onnxruntime-node load ONLY in the child.
          'whisper-asr-host': resolve(__dirname, 'src/main/whisper-asr-host.ts'),
          // Large bounded meeting speech codec/AES work runs in this dedicated worker thread.
          'meeting-speech-worker': resolve(__dirname, 'src/main/meeting-speech-worker.ts'),
          // Whole-recording import VAD. The main process only transfers 12s slabs.
          'vad-import-worker': resolve(__dirname, 'src/main/vad-import-worker.ts')
        }
      }
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    }
  },
  preload: {
    // Compile-time QA identity literal, as in main: a shipping preload drops the QA-only bridges (src/preload/screen-marks.ts).
    define: { __METIS_QA_IDENTITY__: JSON.stringify(QA_IDENTITY) },
    // Bundle zod into the preload (a sandboxed preload cannot require() externalized deps).
    build: {
      externalizeDeps: { exclude: ['zod'] },
      minify: 'esbuild', // preload parses before first paint — same unminified-default fix as renderer
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // Minimal preload for the Mantu Intelligence dashboard window (see src/main/intelligence.ts).
          intelligence: resolve(__dirname, 'src/preload/intelligence.ts'),
          // Isolated Chromium audio decoder used by main-owned import jobs. It exposes no app APIs.
          'import-decoder': resolve(__dirname, 'src/preload/import-decoder.ts'),
          // C32 Part D: the guided grant helper window (src/main/windows/permission-helper-window.ts).
          'permission-helper': resolve(__dirname, 'src/preload/permission-helper.ts'),
          // G43: the annotation window's receive-only preload (src/main/windows/annotation-window.ts).
          annotation: resolve(__dirname, 'src/preload/annotation.ts'),
          // G51: the Home window's preload; it reaches the home:* channels only (src/main/windows/home-window.ts).
          home: resolve(__dirname, 'src/preload/home.ts'),
          // G97: the connector confirm window's preload; it reaches the connector-confirm:* channels only.
          'confirm-window': resolve(__dirname, 'src/preload/confirm-window.ts')
        }
      }
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    }
  },
  renderer: {
    root: 'src/renderer',
    define: {
      __METIS_FEEDBACK_EMAIL__: JSON.stringify(FEEDBACK_EMAIL),
      __METIS_PACKAGE_PROFILE__: JSON.stringify(PACKAGE_PROFILE),
      __METIS_INTERNAL_PREVIEW__: JSON.stringify(/^(1|true|yes)$/i.test(process.env.METIS_INTERNAL_PREVIEW || ''))
    },
    assetsInclude: ['**/*.mp4'],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
        // Keep the 466 KB Oniguruma binary out of the renderer JS sum. CodeBlock still calls
        // createOnigurumaEngine(import('shiki/wasm')); this alias fetches the .wasm asset.
        'shiki/wasm': resolve(__dirname, 'src/renderer/src/shiki-onig-wasm.ts')
      }
    },
    plugins: [react(), tailwindcss()],
    // esbuild removes ordinary Rollup banner comments when minifying. Keep this profile banner as
    // an inline legal comment so the packaged artifact checker can verify the compiled build profile.
    esbuild: { legalComments: 'inline' },
    build: {
      // electron-vite defaults to minify:false — that shipped every bundle unminified (≈2x parse
      // bytes on the entry chunk and on every lazy view's first click). Main stays readable for
      // crash-log stack traces; the renderer is where the cold-start parse cost lives.
      minify: 'esbuild',
      rollupOptions: {
        output: { banner: `/*! metis-package-profile:${PACKAGE_PROFILE} */` },
        // The QA-only design-capture entry joins only when METIS_DESIGN_CAPTURE=1 (scripts/design/renderer-inputs.ts).
        input: rendererInputs(resolve(__dirname, 'src/renderer'), process.env)
      }
    },
    // transformers.js ships wasm + workers; don't pre-bundle it
    optimizeDeps: { exclude: ['@huggingface/transformers'] },
    worker: { format: 'es' }
  }
})
