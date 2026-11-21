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

## Speaker identification models

### 3D-Speaker CAM++ (iic/speech_campplus_sv_en_voxceleb_16k)
- **Publisher**: Alibaba DAMO Academy / the 3D-Speaker project, ONNX export redistributed by
  [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
- **License**: Apache License 2.0, as stated on the
  [ModelScope model card](https://modelscope.cn/models/iic/speech_campplus_sv_en_voxceleb_16k) and in the
  [3D-Speaker repository](https://github.com/modelscope/3D-Speaker). The card states the licence of the weights
  and does not discuss the terms of their training data.
- **Used for**: turning a stretch of one person's speech into a voice embedding so the same voice keeps the same
  speaker label during a meeting
- **Bundled at**: `resources/models/speaker/embedding.onnx`; licence text beside it in
  `LICENSE.3D-SPEAKER-CAMPPLUS-APACHE-2.0.txt`

### pyannote segmentation-3.0 (int8 ONNX conversion)
- **Publisher**: the pyannote authors, CNRS ([pyannote/segmentation-3.0](https://huggingface.co/pyannote/segmentation-3.0)),
  int8 ONNX conversion published by [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
- **License**: MIT License, Copyright (c) 2022 CNRS
- **Used for**: finding who speaks when inside one audio window, so overlapping voices can be told apart
- **Bundled at**: `resources/models/speaker/segmentation.onnx`; licence text beside it in
  `LICENSE.PYANNOTE-SEGMENTATION-3.0-MIT.txt`

Both files are fetched by `scripts/fetch-speaker-model.mjs` from pinned upstream URLs and verified by size and
SHA-256 in `resources/runtime-assets-manifest.json`.

## Runtime binaries

### FFmpeg 7.1.1
- **Publisher**: FFmpeg project
- **License**: GNU Lesser General Public License v2.1 or later (LGPL-2.1-or-later). The bundled binary
  is self-built with `--disable-gpl --disable-nonfree`; its `ffmpeg -L` output confirms LGPL terms.
- **Used for**: streaming, bounded-memory decode/resample of imported recordings to 16 kHz mono PCM.
- **Bundled at**: `resources/ffmpeg/<platform>-<arch>/`; complete license text is included at
  `resources/ffmpeg/LICENSE.LGPL-2.1.txt`.

### ONNX Runtime Web (onnxruntime-web / @huggingface/transformers)
- **Publisher**: Microsoft (ONNX Runtime), Hugging Face (transformers.js bundling)
- **License**: MIT License
- **Used for**: running the Whisper models above on-device (WASM/WebGPU execution)
- **Bundled at**: `resources/ort/`

---

This file accompanies the packaged app and must stay in sync with the build-time asset pins,
provisioning checks, and platform-specific `electron-builder.yml` resource mappings.
