import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'path'
import { defineConfig, type UserConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { rendererInputs } from './scripts/design/renderer-inputs'
import {
  ELECTRON_VITE_5_RUN_AS_NODE,
  isStaleMainBytecodeName,
  mainProcessBytecodeEnabled
} from './scripts/lib/bytecode-snapshot-policy.mjs'

// MQA-207. A V8 code cache is per-architecture, and electron-builder's --universal package merges both
// slices into one app.asar, so a universal build cannot ship bytecode at all (ASKTOTO_MAC_UNIVERSAL=1).
//
// Electron 42+ (this repo pins 43.8.3) adds a second, worse failure on a single architecture too.
// electron-vite 5 compiles the cache with ELECTRON_RUN_AS_NODE and loads it via vm.Script after patching
// only the flag hash. The browser process boots from its own Node startup snapshot, whose checksum does
// not match that cache. Deserializing it wedges node::PrincipalRealm::snapshot_deserialize_main: the
// DevTools port stays in LISTEN, /json/version and /json/list write 0 bytes, and no window is ordered in.
// scripts/lib/bytecode-snapshot-policy.mjs is the decision. A readable main bundle boots; a wedged cache does not.
const MAC_UNIVERSAL = process.env.ASKTOTO_MAC_UNIVERSAL === '1'
const pinnedElectron = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).devDependencies
  .electron as string
const MAIN_BYTECODE = mainProcessBytecodeEnabled({
  electronVersion: pinnedElectron,
  universal: MAC_UNIVERSAL,
  compiler: ELECTRON_VITE_5_RUN_AS_NODE
})

/** Drop a previous build's .jsc / bytecode-loader before this one emits, so a dirty out/ cannot be packaged. */
function stripStaleMainBytecode(): { name: string; apply: 'build'; buildStart: () => void } {
  return {
    name: 'metis-strip-stale-main-bytecode',
    apply: 'build',
    buildStart() {
      const dir = resolve(__dirname, 'out/main')
      let names: string[] = []
      try {
        names = readdirSync(dir)
      } catch {
        return
      }
      for (const name of names) {
        if (!isStaleMainBytecodeName(name)) continue
        rmSync(resolve(dir, name), { force: true })
      }
    }
  }
}

// The QA-identity build and no other (package.json dist:qa-identity sets METIS_QA_IDENTITY=1). Compiled in as
// a literal, so every branch guarded by QA_IDENTITY_BUILD (src/main/qa-identity.ts) is dropped from shipping
// bytes; scripts/check-packaged-runtime.mjs verifies that on every package.
const QA_IDENTITY = process.env.METIS_QA_IDENTITY === '1'

/** Release bundles treat these modules as side-effect free so a dead import is dropped. QA builds do not. */
function qaHookModuleSideEffects(id: string): boolean {
  return !/[\\/](qa-hooks|qa-hk-m|qa-voice-hooks|qa-capture-source|act1-dom-probe)\.[cm]?[jt]s$/.test(id)
}
const FEEDBACK_EMAIL = process.env.METIS_FEEDBACK_EMAIL?.trim() || ''
// Build-time default Entra triple (src/main/auth-config.ts embeddedAzure). Values come from the build env only;
// they are never committed. Empty when unset, which leaves the packaged app walled until runtime config exists.
const EMBEDDED_AZURE = {
  clientId: process.env.METIS_SSO_CLIENT_ID?.trim() || '',
  tenantId: process.env.METIS_SSO_TENANT_ID?.trim() || '',
  allowedDomain: (process.env.METIS_SSO_ALLOWED_DOMAIN?.trim() || '').replace(/^@/, '')
}
// Build-time default Operator / ExCom dashboard URL (https://... only; values come from build env only).
const EMBEDDED_OPERATOR_URL = (() => {
  const raw = (process.env.METIS_OPERATOR_URL || process.env.METIS_OPERATOR_ENROLL_URL || '')
    .trim()
    .replace(/\/+$/, '')
  return /^https:\/\//i.test(raw) ? raw : ''
})()
const PACKAGE_PROFILE = process.env.METIS_PACKAGE_PROFILE ?? 'full'
if (PACKAGE_PROFILE !== 'full' && PACKAGE_PROFILE !== 'lean') {
  throw new Error(`METIS_PACKAGE_PROFILE must be exactly "full" or "lean"; received ${JSON.stringify(PACKAGE_PROFILE)}`)
}

const REQUESTED_LAYERS = new Set(
  (process.env.METIS_BUILD_LAYERS || 'main,preload,renderer')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
)

const fullConfig: UserConfig = {
  main: {
    define: {
      __METIS_QA_IDENTITY__: JSON.stringify(QA_IDENTITY),
      __METIS_PACKAGE_PROFILE__: JSON.stringify(PACKAGE_PROFILE),
      __METIS_EMBEDDED_AZURE__: JSON.stringify(EMBEDDED_AZURE),
      __METIS_EMBEDDED_OPERATOR_URL__: JSON.stringify(EMBEDDED_OPERATOR_URL)
    },
    plugins: [stripStaleMainBytecode()],
    // Renderer/preload stay minified JS (a sandboxed preload and a Chromium renderer can't load bytecode).
    // Main bytecode is on only when scripts/lib/bytecode-snapshot-policy.mjs says the cache matches this
    // Electron. Electron 43 does not: shipping it wedges startup inside snapshot_deserialize_main.
    build: {
      bytecode: MAIN_BYTECODE,
      reportCompressedSize: false,
      // A readable Windows CI diagnostic maps startup stacks to their original source without changing
      // packaged builds. The diagnostic workflow never packages or releases this output.
      sourcemap: process.env.METIS_QA_STARTUP_SOURCEMAP === '1',
      rollupOptions: {
        ...(QA_IDENTITY ? {} : { treeshake: { moduleSideEffects: qaHookModuleSideEffects } }),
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
          // Screen OCR decode, resize and region scan stay off the main and audio paths.
          'ocr-frame-host': resolve(__dirname, 'src/main/ocr-frame-host.ts'),
          // Large bounded meeting speech codec/AES work runs in this dedicated worker thread.
          'meeting-speech-worker': resolve(__dirname, 'src/main/meeting-speech-worker.ts')
        }
      }
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    }
  },
  preload: {
    // Compile-time QA identity literal, as in main: a shipping preload drops the QA-only bridges.
    define: { __METIS_QA_IDENTITY__: JSON.stringify(QA_IDENTITY) },
    // Bundle zod into the preload (a sandboxed preload cannot require() externalized deps).
    build: {
      externalizeDeps: { exclude: ['zod'] },
      minify: 'esbuild', // preload parses before first paint — same unminified-default fix as renderer
      reportCompressedSize: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // Minimal preload for the Mantu Intelligence dashboard window (see src/main/intelligence.ts).
          intelligence: resolve(__dirname, 'src/preload/intelligence.ts'),
          // Isolated Chromium audio decoder used by main-owned import jobs. It exposes no app APIs.
          'import-decoder': resolve(__dirname, 'src/preload/import-decoder.ts'),
          // C32 Part D: the guided grant helper window (src/main/windows/permission-helper-window.ts).
          'permission-helper': resolve(__dirname, 'src/preload/permission-helper.ts'),
          // G97: the connector confirm window's preload; it reaches the connector-confirm:* channels only.
          'confirm-window': resolve(__dirname, 'src/preload/confirm-window.ts'),
          // Standalone dictation: the HUD window's preload (src/main/windows/dictation-hud-window.ts); two fixed channels.
          'dictation-hud': resolve(__dirname, 'src/preload/dictation-hud.ts'),
          // The right-edge Coach window's preload (src/main/windows/coach-window.ts); the coach-edge channels only.
          coach: resolve(__dirname, 'src/preload/coach.ts')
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
      __METIS_EMBEDDED_OPERATOR_URL__: JSON.stringify(EMBEDDED_OPERATOR_URL)
    },
    assetsInclude: ['**/*.mp4'],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
        '@settings-tabs': resolve(__dirname, 'src/renderer/src/features/settings/settings-tabs-lazy.tsx')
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
      reportCompressedSize: false,
      rollupOptions: {
        output: {
          banner: `/*! metis-package-profile:${PACKAGE_PROFILE} */`,
          manualChunks(id: string) {
            // Never assign CSS files to JS vendor chunks (avoids dragging streamdown JS into index.html via styles.css).
            if (!id.includes('node_modules') || /\.css(?:$|\?)/.test(id)) return
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react'
            if (/[\\/]node_modules[\\/](@radix-ui|clsx|tailwind-merge|class-variance-authority)[\\/]/.test(id)) {
              return 'vendor-ui'
            }
            if (/[\\/]node_modules[\\/](lucide-react|simple-icons)[\\/]/.test(id)) return 'vendor-icons'
            if (/[\\/]node_modules[\\/]zod[\\/]/.test(id)) return 'vendor-zod'
            if (/[\\/]node_modules[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/.test(id)) {
              return 'vendor-motion'
            }
            // Keep Three.js (~400 KB, lazy-loaded only by starfield/jarvis-orb) strictly separate from tiny thinking-orbs
            // (~15 KB, used on the Bar) so cold boot never parses Three.js.
            if (/[\\/]node_modules[\\/]three[\\/]/.test(id)) return 'vendor-three'
            if (/[\\/]node_modules[\\/]thinking-orbs[\\/]/.test(id)) return 'vendor-orbs'
            if (
              /[\\/]node_modules[\\/](remark-|rehype-|unified|micromark|mdast-|hast-)/.test(id)
            ) {
              return 'vendor-markdown'
            }
            return undefined
          }
        },
        // The QA-only design-capture entry joins only when METIS_DESIGN_CAPTURE=1 (scripts/design/renderer-inputs.ts).
        input: rendererInputs(resolve(__dirname, 'src/renderer'), process.env)
      }
    },
    // transformers.js ships wasm + workers; don't pre-bundle it
    optimizeDeps: { exclude: ['@huggingface/transformers'] },
    worker: { format: 'es' }
  }
}

export default defineConfig({
  ...(REQUESTED_LAYERS.has('main') ? { main: fullConfig.main } : {}),
  ...(REQUESTED_LAYERS.has('preload') ? { preload: fullConfig.preload } : {}),
  ...(REQUESTED_LAYERS.has('renderer') ? { renderer: fullConfig.renderer } : {})
})
