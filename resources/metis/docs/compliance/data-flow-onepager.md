# Data-flow inventory and source contracts

Public assessment input, not a deployed-system attestation. For each selected source commit and
installer, record enabled features, settings, endpoints and observed traffic. A local-first design or
selected local model does not establish that every capture, storage or integration path stays local.

## Capture, storage and egress boundaries

| Boundary | Evidence to collect |
|---|---|
| Live/local ASR and imported media | Trace selected mic/system/import path, native helpers, transient buffers, any persisted media and cleanup. Review cloud speech separately if enabled. |
| Meeting storage | Resolve actual `meetingsFolder`, transcript/recap/entity paths and any sync client. Local files may be copied by sync software. |
| Encryption and recovery | Verify configured encryption, key wrapping and OS protections. Test existing-profile upgrade, backup recovery and rollback; do not assume cross-device recovery. |
| Model/provider calls | Inventory prompts, transcript excerpts, screenshots and metadata sent to each selected API, CLI or custom endpoint. Redaction of secret patterns does not anonymize meeting content. |
| Proxy routing | For Cloudflare, record the operator Worker, upstream model route and logging settings; see [CLOUDFLARE.md](../CLOUDFLARE.md). |
| Publication/connectors | Inspect actual publication gates, plaintext outputs, confidential flags and ACLs; inventory what any Dust or other connector can read. Provider Q&A access and folder connector access are separate. |
| External integrations | Graphify is separately installed and opt-in; inspect its backend and network configuration rather than counting it as part of the packaged offline path. |

Provider IDs and protocol kinds are maintained in [providers.ts](../../src/shared/providers.ts).
Use the [processing record](article-30-record.md) for the recipient inventory and
[administrator checklist](tenant-checklist.md) for deployment evidence.

## Version-specific local-model inputs

Local AI is removed from the product. The installer carries no language model, no model runtime and no model
licence payload, and no model is downloaded into the profile. Speech recognition runs on device from
installer-owned assets (Parakeet, Whisper, ONNX Runtime); AI requests use the configured cloud or CLI provider.
These source contracts do not qualify any historical release bytes or rewritten source.
