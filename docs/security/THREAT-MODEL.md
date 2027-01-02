# Métis desktop app threat model

Baseline: `asktoto` desktop application reviewed at commit `9df80814a` (v2.21.3). This document describes the assets, trust boundaries, implemented controls, known residual risks, and server-side boundaries for the desktop client.

## Scope and assets

The desktop app processes meeting content locally and connects to user- or admin-selected cloud services. The primary assets are:

- **Audio streams:** Live microphone and system audio captured during meetings and temporarily spooled as encrypted PCM chunks (`src/main/features/meetings/meeting-audio-spool.ts`).
- **Transcripts and recaps:** Stored meeting transcripts encrypted by default with a per-file AES-256-GCM key and optional admin RSA escrow (`src/main/transcripts.ts`).
- **Encrypted settings and API keys:** `settings.json` (plaintext writes refused in `src/main/store.ts`) and per-provider / MCP API keys encrypted at rest (`src/main/secrets.ts`).
- **Auth tokens and session state:** Microsoft Entra ID token cache (`src/main/auth.ts`), Dust OAuth refresh tokens (`src/main/dust-oauth.ts`), Pipedream OAuth 2.1 tokens (`src/main/mcp/pipedream-oauth.ts`), and license state (`src/main/license/`).
- **Local brain index and diagnostics:** Indexed meeting knowledge, `main.log`, hash-chained `audit.log` (`src/main/logger.ts`), and user-triggered redacted diagnostics bundles.

Crash reporting uploads are disabled (`crashReporter.start({ uploadToServer: false })` at `src/main/index.ts`). There is no telemetry SDK.

## Trust boundaries

```text
+----------------------------------+
| Renderer windows (untrusted UI)  |  sandbox, contextIsolation, no Node, <meta> CSP
+----------------+-----------------+
                 |  Preload bridge (window.toto) + IPC handlers
                 v
+----------------+-----------------+
| Electron Main process (trusted)  |  sender checks, zod validation, secrets, policy
+---+------------+-------------+---+
    |            |             |
    | stdin/out  | http        | HTTPS / WSS (egressAllowlist where covered)
    v            v             v
+--------+  +-----------+  +--------------------------------------------+
| Native |  | Local     |  | Cloud providers, Entra ID, Dust, Monid,    |
| helpers|  | listeners |  | Pipedream, GitHub Releases, Operator       |
| & MCP  |  |           |  | Worker (server side reviewed separately)   |
+--------+  +-----------+  +--------------------------------------------+
```

1. **Renderer sandbox to preload/IPC:** Windows render untrusted meeting text, Markdown, and model output. Only narrowed preload bridges cross into the main process.
2. **Preload/IPC to Main process:** Main enforces sender-window checks, schema validation, auth state, and storage boundaries.
3. **Main process to helper programs:** `mac-helper`, `metis-win-helper` and the PowerShell helper scripts on Windows, the speech engines, CLI providers and local MCP stdio servers run as child processes.
4. **Other devices and programs to local listeners:** the phone companion on every network address, the local AI tools server on `127.0.0.1` (both off by default and after a restart), and the answer page of a sign-in on `127.0.0.1` (for Microsoft also on `::1`). The table is in [NETWORK-EGRESS.md](../NETWORK-EGRESS.md#what-listens-on-this-computer).
5. **Main process to external services:** Outbound traffic passes through `egressAllowlist` for Node `fetch` and Chromium `webRequest` calls (`src/main/net/egress-guard.ts`).

## Threats and implemented controls

| Threat | Boundary | Implemented control | Source reference |
| --- | --- | --- | --- |
| Renderer XSS or untrusted Markdown reaches Node.js | Renderer | Every renderer window sets `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and `webSecurity: true`. DevTools are disabled in packaged builds. | `createWindow` in `src/main/index.ts`, `src/main/dev-env.ts` |
| Malicious navigation or pop-ups inherit preload | Renderer | `window.open` is denied everywhere, navigation away from the app page is blocked, and external links open only `https` or `mailto` without embedded credentials. | `src/main/features/links/install-link-policy.ts:10-22` |
| Unexpected script or network origin in renderer | Renderer | `<meta>` Content-Security-Policy restricts `script-src`, `object-src`, `frame-src`, `form-action`, `media-src`, and `connect-src`. Generated HTML windows use `script-src 'none'`. | `src/renderer/index.html:23-34` |
| Unauthorized or malformed IPC calls | Preload/IPC to Main | Handlers validate the caller via `assertMainWindow` or sender-authorization helpers and parse arguments with `zod` `safeParse`. | `src/main/index.ts`, `src/main/ipc/` |
| Local path escape via custom model protocol | Renderer to Main | `asr-model:` rejects `..`, absolute paths, and realpath escapes before reading local files. | `src/main/asr-model-protocol.ts` |
| Offline disk theft of secrets or transcripts | Main / OS storage | `settings.json`, API keys, token caches, and meeting audio spool chunks are encrypted at rest. Production builds refuse a raw key file. Windows uses DPAPI via `safeStorage`. Transcripts use per-file AES-256-GCM encryption by default. | `src/main/store.ts`, `src/main/secrets.ts`, `src/main/transcripts.ts`, `src/main/auth.ts`, `src/main/features/meetings/meeting-audio-spool.ts` |
| Secret leakage in cloud AI requests | Main to Cloud | Default secret redaction strips keys, PEM blocks, card numbers, and social-security numbers before outbound model calls. | `src/shared/redact.ts` |
| Token interception during sign-in | Main to Identity | Microsoft Entra ID uses MSAL PKCE (S256), constant-time `state` comparison, and loopback redirect. Dust uses WorkOS device-code flow. Pipedream uses OAuth 2.1 with PKCE and loopback callback. | `src/main/auth-interactive.ts`, `src/main/dust-oauth.ts`, `src/main/mcp/pipedream-oauth.ts` |
| Unauthorized outbound destination or SSRF | Main to External | Managed `egressAllowlist` blocks disallowed hosts on Node `fetch` and Chromium `webRequest`, auditing blocked hostnames once per session. Custom MCP endpoints require HTTPS and reject cloud-metadata addresses. | `src/main/net/egress-guard.ts`, `docs/NETWORK-EGRESS.md` |
| A Windows helper reads more than it needs or acts on the desktop | Main to native helpers | `metis-win-helper` reads only the title and process of the window in front, which modifier keys are down, file attributes, process ids with their parents and the battery level. It may not install a hook, inject input, write a file or open a network connection, and no key identity leaves it. Standard library only, started by its full path inside the app's resources, one process per job. When the cloud-file answer would be unsure it gives none. | `native/win-helper/`, `src/main/infra/process/win-helper.ts` |
| A device on the network or another program reaches a listener | Local listeners | The phone companion asks for a PIN and refuses a phone after five wrong ones within a minute, until the first of them is a minute old. It takes notes and shows the last 20 of them; it serves no meeting. The local AI tools server answers only on `127.0.0.1` and only with the key of this run, compared in constant time. | `src/main/features/phone-companion/lan-server.ts`, `src/main/features/local-mcp/mcp-server.ts` |
| Tampered application bundle or malicious update | Packaging / Update | Electron fuses disable `runAsNode`, `NODE_OPTIONS`, and inspect flags, and enable ASAR integrity validation (`scripts/check-electron-fuses.mjs`). Updates never install silently, verify size and SHA-512, and require Windows code-signature checks. | `electron-builder.yml`, `src/main/updater.ts` |

## Known bounded assumptions and residual risks

- **macOS login-Keychain master key (same-user access, F3):** On macOS, the 32-byte master key is created and read via `/usr/bin/security` without a user prompt (`src/main/infra/process/mac-keychain-key.ts:1-16`). The identity key that saved chats and memory depend on is sealed with it as well (`src/main/lifecycle/owner-session-authority.ts`). This protects data at rest against offline disk reads and other OS accounts, not against malware already running inside the same user session. Moving to identity-bound Keychain or `safeStorage` access depends on universal Developer ID signing.
- **macOS hardened-runtime entitlements (F4):** `build/entitlements.mac.plist` enables `com.apple.security.cs.disable-library-validation`, `com.apple.security.cs.allow-unsigned-executable-memory`, and `com.apple.security.cs.allow-jit` so V8 and native addons load on ad-hoc and QA builds that lack a shared Team ID. Electron fuses and ASAR integrity act as compensating controls until every bundled library shares one Team ID.
- **Installer-embedded credentials (F6):** No build embeds a provider key. The optional Operator enrolment blob, and Cloudflare keys in installers built before the removal, use passphrase-based AES-GCM where the passphrase ships in the binary. As stated in `src/main/embedded-cloudflare-crypto.ts:11-14`, this is obfuscation, not secrecy. Treat them as recoverable, narrowly scoped, rate-limited, and revocable (`docs/security/EMBEDDED-KEY-ROTATION.md` for the old keys).
- **Phone companion over http (off by default):** while a person has it switched on, somebody who can listen on the same network can read the notes a phone sends and the cookie of its session. No policy key turns it off. A company can block incoming connections to Métis in the firewall.
- **Code of the removed local AI:** In a release build `llama-server` and Apple's `fm serve` no longer start. Every `localLlm` switch reads false, whatever a profile or a policy says (`src/shared/ipc.ts`, `src/shared/ipc.local-models.test.ts`). The code is still in the repository, and the full package still carries `llama-server`.
- **Helper files in a per-user install:** The user can write to a per-user install folder, so malware running as that user can replace `metis-win-helper.exe` or the PowerShell helper scripts, as it can the app itself. The check that decides whether company policy counts therefore stays a PowerShell command held inside the app.
- **Variables of the signed-in user:** In an installed app they choose neither where the machine policy file is looked for nor where people sign in, and none of them reaches the PowerShell command that checks the file (`src/main/win-security.ts`, `src/main/windows-system-root.ts`, `src/main/auth-config.ts`). They still reach the app itself, as in any program a user starts. A user can also end what the app starts, this command included: a policy file the app could not check is not applied, and the log says so.
- **Egress guard coverage gaps:** `egressAllowlist` governs Node `fetch` and Chromium `webRequest`. Raw `https.request` sockets (MSAL token client), `ws` WebSocket clients (speech relay and direct live speech sockets), and child processes (CLI providers, stdio MCP servers) bypass the guard. Enforce strict egress boundaries for those paths at the OS firewall or corporate proxy (`docs/NETWORK-EGRESS.md`).
- **Additional tracked hardening items:**
  - `src/shared/redact.ts` retains email addresses and phone numbers and does not rewrite the user's own typed question.
  - External import handlers accept renderer-supplied folder paths checked for length only (`OptionalPathPayloadSchema` in `src/main/ipc/external-import-ipc.ts`); constraining imports to dialog-selected paths is tracked as follow-up work.
  - Packaged builds default to unlimited transcript retention (`transcriptRetentionDays: 0`, F8) and require policy configuration to enforce retention limits.

## Out of scope and server-side boundary

- **Operator Cloudflare Worker:** The Operator reporting and speech relay backend is deployed and maintained outside this desktop repository. Its authentication, storage, database schema, and AI Gateway retention policies require a separate server-side review.
- **Third-party service retention:** Retention and sub-processor practices of external LLM, speech, enrichment, and MCP providers are governed by their respective contracts and admin allowlists.
- **Verification boundary:** This document reflects source code and configuration inspection at commit `f0d04cb0f` (2026-12-24). It does not claim penetration testing, live proxy packet capture, or physical device QA results.
