# Métis Privacy Policy Summary

Official corporate policy: https://www.mantu.com/legal/privacy-policy  
Data handling overview: https://www.mantu.com/legal/data-handling

## Data Processing Architecture
- **On-device first:** Meeting audio, transcripts, notes, screen OCR frames, and the local Brain knowledge graph are stored on the user's device (with optional AES-256-GCM encryption at rest). Screen OCR text is held strictly in memory and never written to disk.
- **Cloud speech is the exception to on-device:** when the person or IT selects a cloud speech engine, meeting audio leaves the device to be transcribed; the engine used by default on some installs is relayed by the Métis Operator (`docs/NETWORK-EGRESS.md`). An on-device engine sends no audio.
- **No content retention in fleet telemetry:** When connected to the organization's Métis Operator (ExCom dashboard on Cloudflare), the desktop client sends metadata-only heartbeats and usage metrics (work email when signed in via Entra SSO, machine hostname, OS, app version, approximate city, token/cache counts, and operational health). Audio, transcripts, meeting notes, and Ask text are never sent to the Operator dashboard.
- **Participant consent:** Recording workflows support explicit participant consent tracking (`no_consent` records store no audio or transcript).
- **AI provider egress:** Requests to configured LLM or cloud speech providers are gated by managed-config allowlists and HTTPS egress controls (`docs/NETWORK-EGRESS.md`).

## User Data Rights (GDPR / CCPA)
- **Export:** Users can export their full local profile from Settings -> Privacy -> Data rights (`src/main/features/data-rights/data-export.ts`).
- **Deletion / Erasure:** Users can erase all local data (meetings, Brain entities, voiceprints, caches, and credentials) atomically via Settings -> Privacy -> Delete all my data (`src/main/features/data-rights/erasure-orchestrator.ts`).
- **Sign-out purge:** Signing out of Microsoft Entra SSO clears cached authentication tokens and local account state.
