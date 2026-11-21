#!/usr/bin/env node
// Provision the Speaker Intelligence models (SPEAKER-INTELLIGENCE-PLAN §4), all open source, all pinned:
//  - embedding.onnx: 3D-Speaker CAM++ en_voxceleb 16k ONNX (~28MB). Weights licence: Apache-2.0, per the ModelScope
//    card iic/speech_campplus_sv_en_voxceleb_16k (front matter "license: Apache License 2.0", read 2026-11-18); the
//    3D-Speaker repository is Apache-2.0 too. Redistributed by sherpa-onnx's model releases.
//  - segmentation.onnx: pyannote segmentation-3.0 (MIT, Copyright (c) 2022 CNRS), int8 conversion published by
//    sherpa-onnx (~1.5MB), taken out of the upstream archive.
// Checksum-pinned like every other provisioned asset (fetch-llama-server.mjs pattern); resources/models/** already
// ships via extraResources on BOTH platforms, so no yml change is needed. Each file is skipped when already present
// and verified; a checksum mismatch hard-fails. Licence files are written beside the models (the folder is
// gitignored, so this script is their tracked source; precedent: resources/local-llm/LICENSE.QWEN3.5-APACHE-2.0.txt).
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const EMBEDDING = {
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx',
  sha256: '357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b'
}
const SEGMENTATION = {
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
  archiveSha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
  member: 'sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx',
  sha256: 'd582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d'
}

const MIT_TEXT = `MIT License

Copyright (c) 2022 CNRS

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
`

const APACHE_TEXT = `                                 Apache License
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
`

const LICENCES = {
  'LICENSE.PYANNOTE-SEGMENTATION-3.0-MIT.txt': `pyannote segmentation-3.0, int8 ONNX conversion (segmentation.onnx)
Source model: https://huggingface.co/pyannote/segmentation-3.0
Conversion: https://github.com/k2-fsa/sherpa-onnx (speaker-segmentation-models release)
Licence: MIT, text below as shipped in the upstream archive.

${MIT_TEXT}`,
  'LICENSE.3D-SPEAKER-CAMPPLUS-APACHE-2.0.txt': `3D-Speaker CAM++ speaker embedding, en_voxceleb 16k (embedding.onnx)
Source model: https://modelscope.cn/models/iic/speech_campplus_sv_en_voxceleb_16k
Code: https://github.com/modelscope/3D-Speaker
Licence: Apache License 2.0, as stated on the model card and in the 3D-Speaker repository. No modification.

${APACHE_TEXT}`
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(repoRoot, 'resources', 'models', 'speaker')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function present(file, digest) {
  return existsSync(file) && sha256(readFileSync(file)) === digest
}

async function download(url, digest, label) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) {
    console.error(`[fetch-speaker-model] ${label} download failed: HTTP ${res.status}`)
    process.exit(1)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  const got = sha256(buf)
  if (got !== digest) {
    console.error(
      `[fetch-speaker-model] ${label} checksum mismatch: expected ${digest}, got ${got}, refusing to install`
    )
    process.exit(1)
  }
  return buf
}

function install(file, buf) {
  mkdirSync(outDir, { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, buf)
  renameSync(tmp, file)
  console.log(`[fetch-speaker-model] installed ${file} (${(buf.length / 1024 / 1024).toFixed(1)} MB)`)
}

const embeddingFile = join(outDir, 'embedding.onnx')
if (present(embeddingFile, EMBEDDING.sha256)) {
  console.log('[fetch-speaker-model] embedding.onnx present and checksum-verified, skipped')
} else {
  console.log('[fetch-speaker-model] downloading CAM++ en speaker embedding model (~28MB)...')
  install(embeddingFile, await download(EMBEDDING.url, EMBEDDING.sha256, 'embedding'))
}

const segmentationFile = join(outDir, 'segmentation.onnx')
if (present(segmentationFile, SEGMENTATION.sha256)) {
  console.log('[fetch-speaker-model] segmentation.onnx present and checksum-verified, skipped')
} else {
  console.log('[fetch-speaker-model] downloading pyannote segmentation-3.0 int8 archive (~6.6MB)...')
  const archive = await download(SEGMENTATION.archiveUrl, SEGMENTATION.archiveSha256, 'segmentation archive')
  const work = mkdtempSync(join(tmpdir(), 'speaker-seg-'))
  try {
    const archiveFile = join(work, 'segmentation.tar.bz2')
    writeFileSync(archiveFile, archive)
    // tar reads bzip2 on macOS and Windows 10+, so no extractor dependency is added.
    execFileSync('tar', ['-xjf', archiveFile, '-C', work, SEGMENTATION.member])
    const model = readFileSync(join(work, SEGMENTATION.member))
    if (sha256(model) !== SEGMENTATION.sha256) {
      console.error('[fetch-speaker-model] segmentation model checksum mismatch, refusing to install')
      process.exit(1)
    }
    install(segmentationFile, model)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

mkdirSync(outDir, { recursive: true })
for (const [name, text] of Object.entries(LICENCES)) {
  const file = join(outDir, name)
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text)
}
console.log('[fetch-speaker-model] licence files in place')
