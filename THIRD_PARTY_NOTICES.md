# Third-Party Notices

Métis bundles the following third-party machine-learning models and runtime binaries directly
inside each packaged app. Release builds provision and verify those assets before packaging; the
installed app never downloads a model or inference runtime. This file lists the bundled components
and their licenses.

## Speech-to-text models

### Whisper base (Xenova/whisper-base)
- **Publisher**: OpenAI (original Whisper model), converted to ONNX by Xenova
- **License**: Apache License 2.0
- **Used for**: the default/fallback (WASM) transcription engine
- **Bundled at**: `resources/models/Xenova/whisper-base/`

### Whisper large-v3-turbo (onnx-community/whisper-large-v3-turbo)
- **Publisher**: OpenAI (original Whisper model), converted to ONNX by the onnx-community
- **License**: Apache License 2.0
- **Used for**: the higher-quality (WebGPU) transcription engine
- **Distribution**: optional benchmark asset; excluded from the standard installer to keep release
  artifacts within the deployment safety limit.

### Parakeet TDT 0.6B v3 (nvidia/parakeet-tdt-0.6b-v3)
- **Publisher**: NVIDIA
- **License**: Creative Commons Attribution 4.0 International (CC-BY-4.0)
- **Attribution**: This app includes the Parakeet TDT 0.6B v3 speech recognition model
  (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`), created by NVIDIA and licensed under
  [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), converted to ONNX/int8 format by the
  [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project. No modifications were made to
  the model weights beyond that upstream conversion.
- **Used for**: the optional Parakeet transcription engine (Settings → AI)
- **Bundled at**: `resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/`

## Runtime binaries

### ONNX Runtime Web (onnxruntime-web / @huggingface/transformers)
- **Publisher**: Microsoft (ONNX Runtime), Hugging Face (transformers.js bundling)
- **License**: MIT License
- **Used for**: running the Whisper models above on-device (WASM/WebGPU execution)
- **Bundled at**: `resources/ort/`

### ggml-org/llama.cpp `llama-server` b9957

- **Publisher**: ggml-org / the llama.cpp contributors.
- **License**: MIT License.
- **Used for**: serving the bundled S1-mini model to Métis over an authenticated loopback-only
  endpoint for on-device text and vision inference.
- **Bundled at**: `resources/llama/mac/` in the macOS arm64 app and
  `resources/llama/win/{vulkan,cpu}/` in the Windows x64 app. Windows includes a Vulkan build and a
  CPU fallback; macOS uses the Metal-capable arm64 build.
- **Pinned release**: llama.cpp `b9957`. The release archive is fetched and hash-verified during the
  build, never by the installed app.

MIT License

Copyright (c) 2023-2026 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### libvips (via sharp, in the `@img/sharp-libvips-*` packages)

- **Publisher**: the libvips contributors; prebuilt binaries packaged by the sharp project.
- **License**: GNU Lesser General Public License v3.0 or later (LGPL-3.0-or-later).
- **Used for**: image decoding and resizing by `sharp`, a native dependency of
  `@huggingface/transformers` (see the `asarUnpack` entries in `electron-builder.yml`).
- **Bundled at**: `node_modules/@img/sharp-libvips-<platform>/`, unpacked from the asar as a
  dynamically linked shared library loaded by the sharp native addon.
- **Source and licence text**: <https://github.com/libvips/libvips> and
  <https://github.com/lovell/sharp-libvips>.

## Packaged local text model

### "S1-mini" by "Superwhisper" (Q4_K_M GGUF)

- **Publisher**: Superwhisper; a derivative of Qwen3-0.6B (Copyright 2024 Alibaba Cloud).
- **License**: Apache License 2.0 with one additional term: any product that includes the model must
  identify it as "S1-mini" by "Superwhisper", with that capitalization.
- **Source**: <https://huggingface.co/superwhisper/s1-mini-GGUF>
- **Used for**: on-device text tasks through the bundled llama.cpp runtime.
- **Distribution**: pinned by byte size and SHA-256, fetched during the release build and copied into the
  packages with its licence text (`resources/local-llm/LICENSE.APACHE-2.0.txt`).

## Speaker and additional speech models

### CAM++ speaker embedding (3dspeaker_speech_campplus_sv_en_voxceleb_16k)

- **Publisher**: the 3D-Speaker project (Alibaba); ONNX conversion published by the sherpa-onnx project.
- **License**: Apache License 2.0 (3D-Speaker project licence).
- **Used for**: telling speakers apart on the device. Packaged with the app.

### pyannote segmentation 3.0

- **Publisher**: pyannote; ONNX conversion published by the sherpa-onnx project.
- **License**: MIT License.
- **Used for**: finding speaker turns on the device. Downloaded by the app when it is needed.

### Cohere Transcribe 2.0 Nano (int8)

- **Publisher**: Cohere Labs; sherpa-onnx conversion at
  <https://huggingface.co/Sporer/sherpa-onnx-cohere-transcribe-2.0-nano-int8>.
- **License**: Apache License 2.0.
- **Used for**: an optional on-device speech-to-text tier. Downloaded only when selected.

---

This file accompanies the packaged app and must stay in sync with the build-time asset pins,
provisioning checks, and platform-specific `electron-builder.yml` resource mappings.
