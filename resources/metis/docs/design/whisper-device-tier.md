# Offline Whisper by Device Specs (Sherpa ONNX)

Status: Implemented

## Problem

In lean release builds (`Metis QA.app` and lean production installers), `transformers.js`, `whisper.worker`, and `whisper-asr-host` are intentionally stripped to keep installer size small. Meanwhile, every `lean` and `full` build on macOS (`arm64` and `x64`) and Windows (`x64`) already ships `sherpa-onnx-node` and the isolated `out/main/parakeet-asr-host.js` utility process.

Because `sherpa-onnx-node`'s `OfflineRecognizer` natively supports C++ `OfflineWhisperModelConfig`, routing Whisper through the existing sherpa utility process gives offline 99-language Whisper transcription across macOS and Windows, lean and full builds, and both live meetings and audio imports without shipping a second ONNX runtime.

## 3-Tier Hardware Model Selection

Three official `sherpa-onnx` int8 multilingual Whisper models are pinned by 40-character HuggingFace commit SHA, exact byte length, and SHA-256 digest in `src/shared/whisper-device-tier.ts`:

| Tier ID | Model | Approx Size | Device Criteria |
| --- | --- | --- | --- |
| `whisper-turbo` | Whisper Large v3 Turbo (`csukuangfj/sherpa-onnx-whisper-turbo`) | 1.04 GB | `>= 16 GB` RAM, `>= 6` CPU cores, `>= 4 GB` available RAM, `>= 2.0 GB` free disk |
| `whisper-small` | Whisper Small (`csukuangfj/sherpa-onnx-whisper-small`) | 375.5 MB | `> 8 GB` RAM, `>= 2.5 GB` available RAM, `>= 1.0 GB` free disk |
| `whisper-base` | Whisper Base (`csukuangfj/sherpa-onnx-whisper-base`) | 160.6 MB | Floor tier for `<= 8 GB` RAM or tighter available RAM/disk |

On macOS unified memory devices, available RAM is sampled through `vm_stat` (`availableMemoryGB()`) rather than `os.freemem()`.

## Storage, Integrity, and Policy

- Models are stored under `<userData>/whisper-sherpa/<tier-id>/`.
- Disk headroom (`totalBytes + 512 MiB`) is checked before any network transfer begins.
- Every file downloads via Electron `net.fetch` to a `.partial` path, is verified against exact byte size and SHA-256 digest, and is atomically renamed into place.
- Auto-provisioning runs at boot (`bootWork`) and when switching `asrEngine` to `whisper` in Settings, gated by packaged sherpa runtime availability, cloud-only enterprise policy, and egress allowlist (`huggingface.co`).
- Runtime memory fallback selects a smaller installed tier if `whisper-turbo` is installed but available RAM drops below `3 GB` and a smaller verified tier is already on disk.

## Integration Boundaries

- **Utility process**: `src/main/parakeet-asr-host.ts` accepts both legacy Parakeet transducer files and `{ kind: 'whisper', encoder, decoder, tokens, language? }`, preserving Silero VAD v5 gating, noise front, faint hallucination filtering, and term correction.
- **IPC**: `src/main/ipc/whisper-tier-ipc.ts` registers `whisper-tier:state`, `whisper-tier:install`, `whisper-tier:remove`, and `whisper-sherpa:feed` behind `assertMainWindow`, `requireAuth`, and `takeHotPath('asr-feed')` (no `denyIfLimited` on capture).
- **Preload**: `src/preload/speech-pack.ts` exposes `whisperTierState`, `whisperTierInstall`, `whisperTierRemove`, and `whisperSherpaFeed` without increasing `src/preload/index.ts`.
- **Imports**: `src/main/whisper-import.ts` uses a verified Sherpa Whisper tier when installed or on lean builds (auto-provisioning if needed), preserving the legacy host path for development tests.
- **Live Listen**: `src/renderer/src/lib/listen-whisper-sherpa.ts` integrates with `listen-worker-host.ts` and `listen-decode-pump.ts` whenever `window.toto.whisperSherpaFeed` is available.
- **Settings UI**: `src/renderer/src/features/settings/WhisperDeviceModelCard.tsx` displays the recommended tier, detected hardware specs, live download progress, and install/remove controls using semantic CSS tokens (`var(--cl-*)`) and MF-48 typography sizes (`11px`, `12px`, `13px`).
