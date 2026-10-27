# Network egress: every host Métis can reach, and how to restrict it

The question a bank asks first. This page is generated from a code audit of `src/main/**` (2026-09-05) and
is the contract the `egressAllowlist` policy enforces. Update it in the same change that adds a host.

## What never leaves the device

- Screen captures and API keys are never sent to Mantu. Listen audio and live transcripts go only to the speech or AI
  provider the user or IT selected (`allowedProviders`), redacted first when `redactSensitive` is on. One selection
  is a Mantu service: the **Operator speech relay** (below), the default cloud speech engine on a fresh lean install.
  With it, the meeting audio is streamed to the Operator at `operatorUrl` and on to a speech engine behind it. An
  on-device engine (Parakeet, Whisper) sends no audio anywhere. On a lean install, when cloud speech isn't available
  and the on-device backup is ready, the meeting continues on that engine and sends no audio anywhere from then on;
  downloading the backup itself sends no personal data (it does reveal the IP address to the model host, below).
- Crash reporting is local only (`crashReporter.start({ uploadToServer: false })`). There is no analytics SDK.
- The Operator fleet dashboard (reporting, not the speech relay) receives metrics (mode, timing, token counts, a question-type label) and, only
  when the seat opts in, the Ask text. Never transcripts or screens. See `operator/README.md`.

## Hosts by purpose

| Purpose | Host(s) | When | Off switch |
| --- | --- | --- | --- |
| Microsoft sign-in (SSO) | `login.microsoftonline.com` | Sign-in, token refresh | Only with Azure SSO configured |
| Outlook calendar, mail drafts, Teams transcripts | `graph.microsoft.com` | Agenda open, notifier poll, draft, import | Sign out of Microsoft |
| Dust (workspace AI) | `dust.tt`, `eu.dust.tt`, `signin.dust.tt` | Provider = Dust | Remove Dust from `allowedProviders` |
| Dust device sign-in | `api.workos.com` | Dust automatic sign-in | Same |
| Anthropic | `api.anthropic.com` | Provider = Anthropic | `allowedProviders` |
| OpenAI | `api.openai.com` | Provider = OpenAI | `allowedProviders` |
| Google Gemini | `generativelanguage.googleapis.com` | Provider = Gemini | `allowedProviders` |
| Kimi / Moonshot | `api.kimi.com` | Provider = Kimi | `allowedProviders` |
| DeepSeek | `api.deepseek.com` | Provider = DeepSeek | `allowedProviders` |
| NVIDIA NIM | `integrate.api.nvidia.com` | Provider = NVIDIA | `allowedProviders` |
| Alibaba Qwen | `dashscope-intl.aliyuncs.com` | Provider = Qwen | `allowedProviders` |
| MiniMax | `api.minimax.io` | Provider = MiniMax | `allowedProviders` |
| OpenRouter | `openrouter.ai` | Provider = OpenRouter | `allowedProviders` |
| Groq | `api.groq.com` | Provider = Groq | `allowedProviders` |
| Mistral | `api.mistral.ai` | Provider = Mistral | `allowedProviders` |
| xAI | `api.x.ai` | Provider = xAI | `allowedProviders` |
| Custom OpenAI-compatible endpoint | `customBaseUrl` (IT or user) | Provider = Custom | Lock `customBaseUrl` |
| Cloudflare AI proxy (default zero-key path) | `metis-cloudflare-proxy.tony-walteur.workers.dev` | Provider = Cloudflare | `allowedProviders` |
| Cloudflare key restore | None (local keystore write only; no network call) | Restoring the shipped key re-seeds it from the installer and re-pins the Worker address | Only on that button |
| Operator fleet dashboard | `operatorUrl` (IT or user; empty = the shipped Operator) | Enrolment (`/v1/enroll`) until enrolled, then heartbeat 60 s and usage metadata after each Ask. Reporting is metadata only, never meeting content (the speech relay below is a separate path and does carry audio) | Machine-wide admin policy `operatorReporting: false` (the per-user managed-config is ignored for this key) |
| Operator meeting-participant note-taker (CAP-41) | `operatorUrl`, `POST /v1/meetings/intent`, `GET /v1/meetings/status`, `POST /v1/meetings/withdraw`, `POST /v1/meetings/objection`, `GET /v1/meetings/packages`, `GET /v1/meetings/package`, `POST /v1/meetings/package/ack` (notes delivery), `POST /v1/meetings/data-rights/export`, `POST /v1/meetings/data-rights/erase` (all device-signed with the per-device licence; the legacy fleet secret is refused) | Only after the user turns on `meetingParticipantOptIn` (default off; no UI yet) and registers a meeting. Sends the meeting join link (it can carry a passcode; the Operator reduces it to a one-way meeting key and keeps the link sealed), the display name, an organiser flag and the notes-delivery choice. Status polls every 15 s per registered meeting, and nothing is sent while none is registered. While opted in, the desktop also asks for pending notes packages about once a minute (more slowly after failures), even with no meeting registered; each filed package is fetched and then acknowledged. The data-rights export and erase calls are sent only when the user runs the data export or erase flow. The display name and organiser flag are no longer trusted from the device: the Operator derives the announced name from the verified company address. The meeting audio and transcript never travel on these routes: the note-taker bot is a participant run on the Operator side, not a stream from this device | Leave `meetingParticipantOptIn` off (turning it off withdraws registered meetings). Administrators: the org switch and the kill switch (Operator console) refuse every intent. A participant can send a stop-and-delete request at any time |
| Operator note-taker bot (CAP-41, Operator side) | `POST /v1/meeting-bot/acquire`, `POST /v1/meeting-bot/heartbeat`, `POST /v1/meeting-bot/in-meeting`, `POST /v1/meeting-bot/chunks`, `POST /v1/meeting-bot/leave`, `POST /v1/meeting-bot/objection`, `POST /v1/meeting-bot/summary` (the bot pod calls the Operator with a short-lived bot token; the device is not involved). Beyond the Operator, the bot would join the meeting provider the link points to (Google Meet, Microsoft Teams or Zoom), and the Operator would send notes through a mail sender | Only inside the Operator's own hosting and only for a meeting a participant registered. In this version only a fake provider is built: no real Meet, Teams or Zoom adapter and no production mail sender ship, so nothing reaches a real meeting provider or mailbox from this code. The join link and every transcript chunk are sealed before they reach the Operator database; delivery packages are sealed and bound to their recipient and channel, and the server copy is deleted when the person acknowledges it or the retention period ends. The Operator console shows counts and reasons only, never meeting text or addresses. No data-residency promise is made | The Operator org switch and kill switch (Operator console); a participant's stop-and-delete request; retention days set by the administrator |
| Operator speech relay (meeting audio) | `operatorUrl` (same host as the row above), WebSocket `wss://<operatorUrl>/v1/speech/sessions/{id}/tracks/{track}` | A cloud-speech meeting whose transport is `broker-v1`: the default (`cloudflare-nova3`) on a fresh lean install, after the cloud speech consent. One stream per track (microphone, system) for the length of the meeting | Choose an on-device speech engine in Settings › Audio. Managed admin: any managed key, or locking `brokerSpeech` or `cloudSttProvider`, stops the fresh-lean default from being applied (a route already chosen, or an explicit speech choice, is not changed by that default). On the Operator side, speech is served only while its speech route is configured and ready |
| Custom MCP servers (user-registered) | The `https` hosts the owner registers in Settings (each address is the owner's choice; the app refuses cloud-metadata addresses, and private ranges unless policy allows them) | Adding or refreshing a server, and running one of its tools. Anything that changes something on the server waits for the owner's confirmation first. A server the admin lists with an Entra scope also receives a short-lived token for that one resource, minted silently per call from the signed-in session account (this contacts `login.microsoftonline.com` only when the cached token needs renewing) | Remove the server; the admin custom-MCP policy; `egressAllowlist` (the host must be listed when a policy is set) |
| Microsoft 365 connect (Settings only; Ask does not use it in this version) | `login.microsoftonline.com` for sign-in and consent. `graph.microsoft.com` is not contacted for an Ask in this version (the read-only Graph reader exists in code but nothing passes it to Ask) | Only when the owner presses Connect, and only if the admin policy sets `customMcp.m365.enabled: true`; off by default. No Ask question and no meeting content is sent. Scopes requested: `Mail.Read`, `Calendars.Read`, `Files.Read` (plus `User.Read` for sign-in); never `*.All`, `ReadWrite` or `.default` | Disconnect Microsoft 365 in Settings; sign out; admin `customMcp.m365.enabled: false` or `customMcp.killSwitch: true`; `egressAllowlist` without `graph.microsoft.com` |
| Custom MCP research tools for Ask | The same hosts as the custom MCP row above | Each Ask the owner types outside a live meeting, for read tools turned on with Use for Ask (at most 3 in parallel). Sends the typed question with secrets removed (at most 1000 characters). Never meeting content: asks built from the transcript, suggestions, screen, fact-check, explain, coaching and ambient turns do not research | Turn off Use for Ask on the tool; remove the server; `customMcp.killSwitch: true` |
| Custom MCP stdio servers (local processes) | None by Métis itself: the server is a child process on the device and opens whatever connections its own code makes | Only when the admin lists the executable (path plus SHA-256) and enables `allowStdio` | `allowStdio: false` (the default); remove the server. `egressAllowlist` does **not** cover these sockets: restrict them at the proxy or firewall |
| License server | `licenseServerUrl` (IT) | Activation, heartbeat | Compiled off in shipped builds (MQA-068) |
| Auto-update check | `api.github.com`, `github.com`, `objects.githubusercontent.com` | Launch, then periodic | `updateFeedUrl` (private feed) or `disableAutoUpdate: true` |
| On-device speech backup (Parakeet model, about 670 MB, pinned commit, checksummed) | `huggingface.co` and its CDN redirect targets (`*.hf.co`; the exact redirect host is UNKNOWN until the QA run) | Automatically, once, after first launch of a lean install; resumes and retries with backoff; paused during meetings | Admin `localSpeechPack: blocked`, a managed cloud-only profile, `egressAllowlist` without `huggingface.co`, or Settings › Audio › Turn off on-device backup |
| On-device model weights | `huggingface.co` (and its CDN redirect targets) | First enable of Local AI / Best transcription | Do not enable Local AI; or pre-seed the model folder |
| CLI provider install | `registry.npmjs.org`, `nodejs.org` | "Install" for Claude Code / Codex CLI | Do not use CLI providers |
| Sherpa ASR bundle | `github.com` (k2-fsa/sherpa-onnx), `huggingface.co` | Bundled ASR missing | Ship the bundle |
| Plane (tasks) | `mcp.plane.so` or the IT-set URL | Connect + Book next steps | Do not connect |
| ClickUp (tasks) | `mcp.clickup.com` | Connect + Book next steps | Do not connect |
| Local model servers | `127.0.0.1`, `localhost` | Local AI, Apple FM bridge | Always allowed by policy |

The CLI providers (`claude`, `codex`) and `ffmpeg` are child processes with their own network behavior;
the policy below does not see their sockets. A bank that needs a hard guarantee should not enable CLI
providers, or should pin them at the proxy.

### Operator speech relay: what is sent, and what is kept

What the device sends over the relay (`src/main/cloud-stt/broker-client.ts`): the audio frames of each captured track,
plus a signed session handshake (session id, a hash of the device id, the capture generation, the language and the
license-signed request headers). What comes back is the transcript text, which the app saves with the meeting.

What the Operator does with it (read from `operator/src/speech/`, labelled OBSERVED in code, not a service-level promise):

- The relay forwards the frames to an upstream speech engine and returns its output. The two configured routes are
  `deepgram-via-gateway` (model `nova-3`, through the Cloudflare AI Gateway) and `workers-ai-nova3` (Cloudflare Workers
  AI, `@cf/deepgram/nova-3`).
- The Operator database keeps only session metadata (`speech_sessions` and `speech_grants` in `operator/schema-alter.sql`:
  tenant, device id, route and model, language, times, reserved and settled milliseconds, status, terminal reason).
  The schema states these tables never hold audio or transcripts, and the relay code never writes audio or text to
  its durable storage (it keeps only alarm timers and in-memory per-stream state).
- Retention at the upstream speech provider (Deepgram, or Cloudflare AI Gateway and Workers AI logging) is set by that
  provider and the Operator's gateway configuration. It cannot be determined from this repository, so it is stated
  here as unknown rather than as "none".
- The WebSocket is opened by the `ws` library, which `egressAllowlist` does not see (the same known gap as raw
  `https.request` sockets below). To restrict it, allow `operatorUrl` on the proxy, or choose an on-device engine.

### MCP connections through a proxy

Before connecting to an MCP endpoint (Plane, ClickUp), the app resolves it on the device and refuses the
connection if any answer is a cloud-metadata address. It then asks the proxy for a tunnel to that resolved
address (for example `CONNECT 203.0.113.7:443`), never to the endpoint's name, and TLS inside the tunnel
still presents and verifies the endpoint's host name (SNI). So the device must be able to resolve the MCP
endpoint, and the proxy must allow `CONNECT` to its addresses, not only to its name. SOCKS proxies are not
used for MCP connections.

### Corporate TLS inspection

Métis does not read the operating-system certificate store for MCP or Graph connections and sets no
`NODE_EXTRA_CA_CERTS`. A proxy that re-signs HTTPS traffic with a company root CA can therefore make Graph
research and https custom MCP servers fail with a certificate error. There is no classified message for this yet:
the call reports a generic connection failure. Either exempt `graph.microsoft.com`, `login.microsoftonline.com` and
the allowlisted MCP hosts from inspection, or ask Mantu about a supported CA bundle. This has not been tested
behind a real inspecting proxy.

## Enforcing it: `egressAllowlist`

Managed config (machine-wide `managed-config.json`, see `docs/ENTERPRISE_RELEASE.md`):

```json
{
  "egressAllowlist": [
    "login.microsoftonline.com",
    "graph.microsoft.com",
    "*.dust.tt",
    "api.workos.com",
    "api.anthropic.com",
    "api.github.com",
    "objects.githubusercontent.com"
  ]
}
```

- Absent key: no restriction (today's behavior for every install).
- Present: every other host is refused. `*.example.com` matches `example.com` and its subdomains. Loopback is
  always allowed. An explicit `[]` is deny-all except loopback.
- Enforced at boot by `src/main/net/egress-guard.ts` on both stacks the app uses: the main-process `fetch`
  (every provider, Graph, Operator, npm, WorkOS) and the Chromium session (`net.fetch`, the renderer, the
  Intelligence window). A refused request fails like a dead network, so the existing offline handling and
  error copy apply. Each refused host is written once per session to the audit log as `net.egress.blocked`
  (hostname only). The policy itself is recorded at boot as `net.egress.policy`.
- Known gaps, stated rather than hidden: raw `https.request` sockets opened by libraries (MSAL's token client
  for Microsoft sign-in) and child processes are not seen by the guard. Put those on the proxy allowlist.
- Precedence matches `allowedProviders`: the admin (machine) file wins over the per-user file.

## Proof

- `src/main/net/egress-policy.test.ts`: parsing, wildcard and loopback rules.
- `src/main/net/egress-guard.test.ts`: fetch rejection, Chromium cancel, once-per-host audit, no-policy no-op.
- `src/main/bank-grade-hardening.contract.test.ts`: the guard is armed at boot, after the proxy, in a
  try/catch so it can never block startup.
