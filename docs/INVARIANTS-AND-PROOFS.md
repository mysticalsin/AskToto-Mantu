# Métis Implicit Invariants, Property Proofs, and Bug-to-Property Registry

Every critical invariant across Security/Privacy, Audio/ASR, Live Screen Intelligence, Mantu Intelligence (OKF Second Brain), and Hardware Speech Tiering is encoded as an executable `fast-check` property test so violations surface as minimal counterexamples rather than production incidents.

## 1. Verified Implicit Invariants

| ID | Subsystem | Invariant Statement | Verification Suite |
|---|---|---|---|
| `INV-LSI-1` | Live Screen Intelligence | SQLite event row count never exceeds `maxEvents` (`<= 500` prod) and rolling delta history never exceeds `maxDeltas` (`<= 12` prod). | `src/main/features/screen-intelligence/screen-intelligence.invariants.test.ts` |
| `INV-LSI-2` | Live Screen Intelligence | Clock-only ticks (`HH:MM:SS`) and battery percentage updates (`1%-100%`) never produce meaningful deltas or SQLite writes. | `src/main/features/screen-intelligence/screen-intelligence.invariants.test.ts` |
| `INV-LSI-3` | Live Screen Intelligence | Single-flight backpressure (`inFlight === true`) always returns `shouldCaptureNow: false` and `dropStaleFrame: true` (zero unbounded frame queue). | `src/main/features/screen-intelligence/screen-intelligence.invariants.test.ts` |
| `INV-LSI-4` | Live Screen Intelligence | Accessibility sanitization never leaks values from `AXSecureTextField` or password/API-key labeled fields. | `src/main/features/screen-intelligence/screen-intelligence.invariants.test.ts` |
| `INV-PRIV-1` | Screen Privacy | macOS Incognito, Safari Private Browsing, Edge InPrivate, Firefox Private Window, and password managers are excluded BEFORE caching, SQLite storage, or AI prompt dispatch (via both `CGWindowListCopyWindowInfo` real window title and OCR top-chrome fallback). | `src/main/wave5-m4-fixes.bugprop.test.ts` |
| `INV-PRIV-2` | Screen Privacy | Enabling Private View wipes SQLite and in-memory delta state immediately on settings write (`count() === 0`, `buildPromptContext() === null`). | `src/main/wave5-m4-fixes.bugprop.test.ts` |
| `INV-OKF-1` | Mantu Intelligence OKF | Daily self-cleaning organizer runs at most once per local calendar day automatically (triggered on device open/wake/unlock/midnight tick), while Force Run always overrides. | `src/main/wave5-m4-fixes.bugprop.test.ts` |
| `INV-OKF-2` | Mantu Intelligence OKF | Unverified (`state === 'extracted'`) deal amounts never publish to OKF markdown; human-rejected commitments (on person OR deal ledgers) never republish even if still present on raw meeting extractions. | `src/main/wave5-m4-fixes.bugprop.test.ts` |
| `INV-OKF-3` | Mantu Intelligence OKF | Rust pruner checks `symlink_metadata` and frontmatter-only `managed_by: metis-okf` so user-authored notes and symlinks are never overwritten or deleted. | `src/main/brain/okf-daily-organizer.test.ts` |
| `INV-SPEECH-1` | Speech Hardware Tiering | Quality rank and decode thread count are strictly monotonic over hardware resources (`B >= A => rank(B) >= rank(A)` and `threads(B) >= threads(A)`). | `src/main/wave5-m4-fixes.bugprop.test.ts`, `src/shared/speech-hardware-tier.test.ts` |
| `INV-SPEECH-2` | Speech Hardware Tiering | Two separate rules. The live speech engine of a fresh profile (`preferredFreshAsrEngine`): Parakeet v3 at 16 GB RAM and 6 cores or more; Whisper at `<= 2 cores` or `<= 4 GB`; else Cohere Transcribe 2 Nano at 8 GB and 4 cores or more when the computer's language is English, French or unknown; else Whisper (Base below 9 GB or 5 cores); where that is Whisper Base and the language is English, French or unknown, TinyASR; an unreadable RAM or core count keeps Parakeet. The hardware profile (`selectHardwareSpeechProfile`): `<= 4 cores` OR `<= 8 GB RAM` (also low free memory or disk) is very low-end, which caps the Parakeet and Whisper host processes at 2 threads. `superwhisper/s1-mini` is not a speech engine: it is the local text model id stored on every machine, and Local AI is off. | `src/shared/asr-hardware-preference.test.ts`, `src/main/wave5-m4-fixes.bugprop.test.ts`, `src/shared/speech-hardware-tier.test.ts` |
| `INV-CORE-1..26` | Auth / IPC / Storage / Listen / Feedback | 26 existing `*.bugprop.test.ts` and `*.invariants.test.ts` suites covering IPC sender auth, listen phase reducer, durable writes, child env scrubbing, owner erasure, memory partitions, and feedback outbox. | `find src -name '*.bugprop.test.ts' -o -name '*.invariants.test.ts'` |

## 2. Reproducing All Property & Invariant Proofs

```bash
npx vitest run $(find src -name '*.bugprop.test.ts' -o -name '*.invariants.test.ts' | sort) src/shared/speech-hardware-tier.test.ts src/shared/asr-hardware-preference.test.ts
```
