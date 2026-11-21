# Windows deployment evidence requirements

No deployment is approved by this document. Verify this source version's actual managed configuration paths, implemented policy keys, installer/native-helper payloads, permissions and update channel. Keep credentials and tenant details private.

MQA-068: `LICENSE_ENFORCEMENT = false` and `LICENSE_UI_ENABLED = false`; the device license gate is compiled off. A setting or separately deployed service does not activate these compiled-out paths. Do not advertise activation, seats or revocation as installed-app controls.

## Local-model source inputs

Local AI is removed from the product. The installer carries no language model, no model runtime and no model
licence payload, and no model is downloaded into the profile. Speech recognition (Parakeet, Whisper, ONNX Runtime)
and FFmpeg remain installer-owned assets. Release checks fail a package that contains a `llama/`, `local-llm/` or
`local-ai/` tree or any `.gguf` file.
These source contracts do not qualify any historical release bytes or rewritten source.

Verify installation, existing-profile encrypted data preservation, recovery, rollback and lifecycle behavior on supported hardware. Signing status and unsigned manual installation are distinct acceptance tracks.

The source-defined Windows machine policy path is `%ProgramData%\Métis\managed-config.json`; verify trusted administrator ownership and only implemented keys.
