# Métis Privacy Policy Summary

Official corporate policy: https://www.mantu.com/legal/privacy-policy  
Data handling overview: https://www.mantu.com/legal/data-handling

## Data Processing Architecture
- **On-device first:** Meeting audio, transcripts, notes, screen OCR frames, and the local Brain knowledge graph are stored on the user's device or in the meetings folder the user chose, which may be synced. Saved meetings are encrypted at rest (AES-256-GCM) by default, and quick voice memos always are. Screen OCR text is held strictly in memory and never written to disk.
- **Cloud speech is the exception to on-device, and never the default:** when the person or IT selects a cloud speech engine, meeting audio leaves the device to be transcribed, through the Métis Operator or directly with the company's token (`docs/NETWORK-EGRESS.md`). An on-device engine sends no audio.
- **No content retention in fleet telemetry:** When connected to the organization's Métis Operator (ExCom dashboard on Cloudflare), the desktop client sends metadata-only heartbeats and usage metrics (work email when signed in via Entra SSO, machine hostname, OS, app version, approximate city, token/cache counts, and operational health). Audio, transcripts, meeting notes, and Ask text are never sent to the Operator dashboard.
- **Participant notice and objection:** on a call that matches a Teams meeting in the calendar, Métis can post a recording notice in that chat (`teamsChatNotice`). When somebody objects, spoken or in the chat, recording stops at once. Métis keeps no record of each participant's consent.
- **AI provider egress:** Requests to configured LLM or cloud speech providers are gated by managed-config allowlists and HTTPS egress controls (`docs/NETWORK-EGRESS.md`).

## User Data Rights (GDPR / CCPA)
- **Export:** Settings -> Meetings -> Export or erase writes saved meetings, the knowledge store, assistants, remembered preferences and dictation memory as files with a manifest (`src/main/features/data-rights/data-export.ts`). It is not a copy of the whole profile: settings, keys and logs are not included.
- **Deletion / Erasure:** Settings -> Meetings has two controls. **Delete all my data** removes saved meetings, the knowledge store, published wiki pages, conversations, assistants, memory, voice signatures and import jobs; it does not remove API keys or sign-in tokens. **Erase** (under Export or erase) walks the whole local data inventory, credentials included, and gives a receipt. Erase keeps the audit log, erasure receipts, account identity records and the settings file, and it does not reach copies on servers, in cloud sync or on other devices. A step that fails is reported and the others still run.
- **One person:** **Forget this person** on a person's record removes them from the knowledge store. A first name used alone is removed only from meetings they took part in where nobody else, the user included, has that word in their name. A first name that is also an ordinary word is removed only inside a sentence. Elsewhere it stays. Saved transcripts are not changed.
- **Sign-out purge:** Signing out of Microsoft Entra SSO clears cached authentication tokens and local account state.
