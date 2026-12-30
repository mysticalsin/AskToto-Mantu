# Third-Party Notices

The models, programs and native libraries of others that Métis carries or downloads, each with its licence.

There are two packages. The **lean package** carries no model: Métis downloads the speech model this computer can run by
itself, and a person can download others in Settings › AI Models. The **full package** carries the models and programs
marked so below and downloads the rest in the same way. Every model file is checked against a fixed size and SHA-256, and
a download comes from a fixed commit.

`scripts/third-party-notices.test.ts` reads the model names in the code and fails when one is missing here. The JavaScript
libraries are not on this page: `package-lock.json` holds their names, versions and licences.

The texts of the MIT License and of the Apache License 2.0 are at the end.

## Speech models

The sources are the names of the pages on <https://huggingface.co>.

### Whisper Base, Small and Large v3 Turbo

- **Publisher**: OpenAI; converted to ONNX by the sherpa-onnx project.
- **License**: MIT License, Copyright (c) 2022 OpenAI, for the code and the weights (<https://github.com/openai/whisper>).
  The pages of the three converted models name no licence of their own.
- **Source**: `csukuangfj/sherpa-onnx-whisper-base`, `csukuangfj/sherpa-onnx-whisper-small` and
  `csukuangfj/sherpa-onnx-whisper-turbo`.
- **Used for**: speech to text on the device.
- **Distribution**: downloaded. Métis picks Base by itself where it suits the computer. Small and Large v3 Turbo come
  only when a person presses Download.

### Whisper Base in the full package

- **Publisher**: OpenAI; converted to ONNX by Xenova.
- **License**: Apache License 2.0 on the page of the converted model; the original is under the MIT License (above).
- **Source**: `Xenova/whisper-base`.
- **Used for**: imported recordings, and a meeting that starts before the chosen model is there.
- **Bundled at**: `resources/models/Xenova/whisper-base/`, full package only.

### Whisper Large v3 Turbo for imported recordings

- **Publisher**: OpenAI; converted to ONNX by the onnx-community.
- **License**: MIT License, as on the page of the original (`openai/whisper-large-v3-turbo`). The page of the converted
  model names none.
- **Source**: `onnx-community/whisper-large-v3-turbo`.
- **Used for**: more accurate text from imported recordings, on a computer with enough memory.
- **Distribution**: in no package. Downloaded (1.61 GB) when a person asks for it in Settings.

### Parakeet TDT 0.6B v3

- **Publisher**: NVIDIA (`nvidia/parakeet-tdt-0.6b-v3`).
- **License**: Creative Commons Attribution 4.0 International (CC-BY-4.0).
- **Attribution**: This app includes the Parakeet TDT 0.6B v3 speech recognition model
  (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`), created by NVIDIA and licensed under
  [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), converted to ONNX/int8 format by the
  [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project. No modifications were made to
  the model weights beyond that upstream conversion.
- **Source**: `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`.
- **Used for**: speech to text on the device, on computers strong enough for it.
- **Bundled at**: `resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/` in the full package. The lean package
  downloads it.

### Parakeet Ultra, from an earlier version

- **Publisher**: Moondream (`moondream/parakeet-ultra`), made from Parakeet TDT 0.6B v3 by NVIDIA; converted to
  ONNX/int8 by the sherpa-onnx project.
- **License**: Creative Commons Attribution 4.0 International (CC-BY-4.0).
- **Source**: `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8`.
- **Distribution**: no longer downloaded. A computer that has it keeps using it until a person updates it.

### Cohere Transcribe 2.0 Nano (int8)

- **Publisher**: Cohere Labs (`CohereLabs/cohere-transcribe-2.0-nano`); converted to ONNX/int8 on the page below.
- **License**: Apache License 2.0.
- **Source**: `Sporer/sherpa-onnx-cohere-transcribe-2.0-nano-int8`.
- **Used for**: speech to text on the device.
- **Distribution**: downloaded. Métis picks it by itself for English and French where it suits the computer; otherwise it
  comes when a person presses Download.

### TinyASR speech models

- **Publisher**: Telegram (`TelegramMessenger/TinyASR`).
- **License**: Apache License 2.0, for the models as for the code.
- **Training data**: as named by the maker, primarily YODAS v3 (ESPnet, CC BY 3.0, Creative Commons licensed YouTube
  audio; per-source attribution is on the page of that data set). The Uzbek model was trained in collaboration with
  kotib.ai. The language detector uses a Whisper-tiny encoder (OpenAI, MIT License).
- **Used for**: speech to text on the device, and telling the spoken language.
- **Distribution**: downloaded. Métis picks it by itself for English and French on a weak computer; otherwise it comes
  when a person presses Download.

### Silero VAD (the voice detector of TinyASR)

- **Publisher**: the Silero Team (<https://github.com/snakers4/silero-vad>); the file is the one in
  `TelegramMessenger/TinyASR`.
- **License**: MIT License, Copyright (c) 2020-present Silero Team.
- **Used for**: finding the speech in a window.
- **Distribution**: downloaded.

### Voxtral Mini 4B Realtime, from an earlier version

- **Publisher**: Mistral AI (`mistralai/Voxtral-Mini-4B-Realtime-2602`); converted to GGUF by ggml-org.
- **License**: Apache License 2.0.
- **Source**: `ggml-org/Voxtral-Mini-4B-Realtime-2602-GGUF`.
- **Distribution**: in no package and no longer offered. A person who has it can remove it in Settings.

## Models that tell voices apart

### CAM++ speaker embedding (3dspeaker_speech_campplus_sv_en_voxceleb_16k)

- **Publisher**: the 3D-Speaker project (Alibaba); ONNX conversion published by the sherpa-onnx project.
- **License**: Apache License 2.0, the licence of the 3D-Speaker project (<https://github.com/modelscope/3D-Speaker>).
- **Source**: `csukuangfj/speaker-embedding-models`.
- **Used for**: telling speakers apart on the device.
- **Bundled at**: `resources/models/speaker/` in the full package; otherwise downloaded.

### pyannote segmentation 3.0

- **Publisher**: pyannote; ONNX conversion published by the sherpa-onnx project.
- **License**: MIT License, Copyright (c) 2022 CNRS.
- **Source**: `csukuangfj/sherpa-onnx-pyannote-segmentation-3-0`.
- **Used for**: finding speaker turns on the device.
- **Distribution**: downloaded.

## Text model

### "S1-mini" by "Superwhisper" (Q4_K_M GGUF)

- **Publisher**: Superwhisper (`superwhisper/s1-mini`); a derivative of Qwen3-0.6B (Copyright 2024 Alibaba Cloud).
- **License**: Apache License 2.0 with one additional term: any product that includes the model must
  identify it as "S1-mini" by "Superwhisper", with that capitalization.
- **Source**: `superwhisper/s1-mini-GGUF`.
- **Used for**: nothing in a release build of this version. Local AI for answers is switched off in the code.
- **Bundled at**: `resources/local-llm/models/`, full package only, with its licence text
  (`resources/local-llm/LICENSE.APACHE-2.0.txt`).

## Programs and native libraries

### sherpa-onnx (`sherpa-onnx-node` and its package for each system)

- **Publisher**: the k2-fsa/sherpa-onnx project (<https://github.com/k2-fsa/sherpa-onnx>).
- **License**: Apache License 2.0. It contains ONNX Runtime by Microsoft (MIT License, below).
- **Used for**: running the speech models and the models that tell voices apart.
- **Bundled at**: `node_modules/sherpa-onnx-*`, both packages.

### ONNX Runtime and Transformers.js (`onnxruntime-web`, `onnxruntime-node`, `@huggingface/transformers`)

- **Publisher**: Microsoft (ONNX Runtime), Hugging Face (Transformers.js).
- **License**: MIT License, Copyright (c) Microsoft Corporation (ONNX Runtime); Apache License 2.0 (Transformers.js).
- **Used for**: running Whisper Base in the full package and Whisper Large v3 Turbo for imported recordings.
- **Bundled at**: `resources/ort/` and `node_modules/`, full package only.

### sharp and libvips (`sharp`, `@img/sharp-libvips-*`)

- **Publisher**: the sharp project; the libvips contributors, with prebuilt binaries packaged by the sharp project.
- **License**: Apache License 2.0 (sharp); GNU Lesser General Public License v3.0 or later, LGPL-3.0-or-later (libvips).
- **Used for**: image decoding and resizing, a native dependency of `@huggingface/transformers` (see the `asarUnpack`
  entries in `electron-builder.yml`).
- **Bundled at**: `node_modules/@img/sharp-libvips-<platform>/`, full package only, unpacked from the asar as a
  dynamically linked shared library loaded by the sharp native addon.
- **Source and licence text**: <https://github.com/libvips/libvips> and
  <https://github.com/lovell/sharp-libvips>.

### ggml-org/llama.cpp `llama-server` b9957

- **Publisher**: ggml-org / the llama.cpp contributors.
- **License**: MIT License, Copyright (c) 2023-2026 The ggml authors.
- **Used for**: nothing in a release build of this version: it ran the text model above.
- **Bundled at**: `resources/llama/mac/` in the macOS arm64 app and
  `resources/llama/win/{vulkan,cpu}/` in the Windows x64 app, full package only. Windows includes a Vulkan build and a
  CPU fallback; macOS uses the Metal-capable arm64 build.
- **Pinned release**: llama.cpp `b9957`. The release archive is fetched and hash-verified during the
  build, never by the installed app.

### Node.js

- **Publisher**: the OpenJS Foundation and the Node.js contributors (<https://nodejs.org>).
- **License**: MIT License and the licences of its parts, all in the `LICENSE` file next to the program.
- **Used for**: running the command line programs of AI providers that a person connects (Claude, Codex, Dust).
- **Bundled at**: `resources/managed-node/`, both packages. The version is in `src/shared/managed-node-manifest.json`.

### Electron, with Chromium inside

- **Publisher**: the Electron contributors (<https://github.com/electron/electron>).
- **License**: MIT License, Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc. The licences of the
  parts of Chromium are in `LICENSES.chromium.html` of each Electron release.
- **Used for**: the app itself, both packages.

### Microsoft Visual C++ Redistributable

- **Publisher**: Microsoft Corporation.
- **License**: Microsoft Software License Terms for the Visual C++ Redistributable.
- **Used for**: the system libraries that the native programs need on Windows.
- **Bundled at**: `resources/vcredist/` on Windows, both packages. The version is in `scripts/lib/vcredist-pin.mjs`.

### Rust libraries in the text reader for screenshots (`native/ocr-core`)

- **License**: MIT License (`napi`, `napi-derive`: Copyright (c) 2020-present LongYinan, Copyright (c) 2018 GitHub;
  `objc2`, `objc2-foundation`: Copyright 2026 Mads Marquart); MIT License or Apache License 2.0 (`png`, `windows`);
  Zlib License, Apache License 2.0 or MIT License (`objc2-vision`, `objc2-core-foundation`).
- **Used for**: reading text on the screen on the device, both packages. All versions are in `native/ocr-core/Cargo.lock`.

### tinyasr library and its wrapper (`native/tinyasr-core`)

- **Publisher**: the tinyasr library by Telegram, built from source at one pinned commit (`native/tinyasr-core/vendor`).
- **License**: Apache License 2.0 (tinyasr); MIT License (`napi`, `napi-derive`: Copyright (c) 2020-present LongYinan,
  Copyright (c) 2018 GitHub).
- **Used for**: running the TinyASR models on the device, both packages. All versions are in
  `native/tinyasr-core/Cargo.lock`.

## Licence texts

### MIT License

The copyright lines are in the entries above.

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

### Apache License 2.0

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```

---

This file is part of every package. Change it together with the model tables, the pinned downloads and the resource
lists in `electron-builder.yml`.
