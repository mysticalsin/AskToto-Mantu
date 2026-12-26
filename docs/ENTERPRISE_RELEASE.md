# Release build requirements

Public source-version reference; no release authorization, private account status or qualification claim. Preserve manifest hashes, architecture-specific native payloads, update compatibility, provenance and fail-closed gates. Missing evidence, unexplained skips or failed acceptance block qualification.

## Audio import decoder

No decoder binary ships. Import decodes with Electron's own Chromium decoders (WebCodecs, `decodeAudioData`); see MEETINGS-FR-26 in `specs/meetings/spec.md`. Nothing to provision, pin or license-check for import.

## Managed configuration

Verify actual paths and implemented policy keys against this source version; public templates do not authorize or enact controls.

## Customer Control Proof

MQA-068: `LICENSE_ENFORCEMENT` is false. The Settings license section is removed.
The device license gate is compiled off. A setting does not activate it.
Do not advertise activation, seats or revocation as installed-app controls.

## Store Caveat

Distribution channels need separate platform qualification. Preserve original release bytes and provenance privately; rewritten source is not a new attestation for old binaries. Test packaged macOS/Windows lifecycle, encrypted upgrade, preservation, recovery, rollback and security before claiming readiness.

The source-defined Windows machine policy path is `%ProgramData%\Métis\managed-config.json`; verify trusted administrator ownership and only implemented keys.
