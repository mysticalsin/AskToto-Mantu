# Network egress: every host Métis can reach, and how to restrict it

The question a bank asks first. A web address written out in the app's code and missing here fails the build
(`scripts/egress-docs.test.ts`). The test cannot see an address that the code puts together from parts, so add such a host
by hand, in the same change. Last read against the code in full: 2026-12-24.

Requests Métis's main process sends through Chromium's network carry no cookies and store none; the update library
uses a session of its own that is kept in memory only.

## What never leaves the device

- Screen captures and API keys are never sent to Mantu. Live transcripts go only to the AI provider the user or IT
  selected (`allowedProviders`), redacted first when `redactSensitive` is on.
- Meeting audio stays on the device by default: Parakeet, Whisper, Cohere, TinyASR and Apple Speech run there and send no audio
  anywhere. It leaves the device only with cloud speech, which the person or IT has to choose. One choice is a Mantu
  service: the **Operator speech relay** (below) streams the audio to the Operator at `operatorUrl` and on to a speech
  engine behind it. When cloud speech isn't available and an on-device model is ready, the meeting continues on that
  model and sends no audio from then on.
- Downloading a speech model sends no personal data. It does reveal the IP address to the model host (below).
- Crash reporting is local only (`crashReporter.start({ uploadToServer: false })`). There is no analytics SDK.
- The Operator fleet dashboard (reporting, not the speech relay) receives metrics (mode, timing, token counts, a question-type label). It never
  receives the Ask text, transcripts or screens. See `operator/README.md`.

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
| Operator fleet dashboard | `operatorUrl` (https from Settings, `METIS_OPERATOR_URL`, or managed config; empty sends nothing) | Enrolment (`/v1/enroll`) until enrolled, then heartbeat 60 s and usage metadata after each Ask. Reporting is metadata only, never meeting content (the speech relay below is a separate path and does carry audio) | Machine-wide admin policy `operatorReporting: false` (the per-user managed-config is ignored for this key) |
| Operator speech relay (meeting audio) | `operatorUrl` (same host as the row above), WebSocket `wss://<operatorUrl>/v1/speech/sessions/{id}/tracks/{track}` | A meeting with cloud speech through the Operator (`brokerSpeech.transport` is `broker-v1`), chosen in Settings › Audio or by IT, after the cloud speech consent. Never by default. One stream per track (microphone, system) for the length of the meeting | Choose an on-device speech engine in Settings › Audio. On the Operator side, speech is served only while its speech route is configured and ready |
| Nova-3 direct token | `gateway.ai.cloudflare.com` | Direct, not via Operator. Meeting audio | On-device engine |
| Custom MCP servers (user-registered) | The `https` hosts the owner registers in Settings (each address is the owner's choice; the app refuses cloud-metadata addresses, and private ranges unless policy allows them) | Adding or refreshing a server, and running one of its tools. Anything that changes something on the server waits for the owner's confirmation first | Remove the server; the `customMcp` policy (with it only the servers it lists are contacted); `egressAllowlist` (the host must be listed when a policy is set) |
| Custom MCP research tools for Ask | The same hosts as the custom MCP row above | Each Ask the owner types outside a live meeting, for read tools turned on with Use for Ask (at most 3 in parallel). Sends the typed question with secrets removed (at most 1000 characters). Never meeting content: asks built from the transcript or a coach card, suggestions, screen text, fact-check, explain, coaching and ambient turns do not research. While the screen goes along, a typed question that points at it ("this slide") does not either | Turn off Use for Ask on the tool; remove the server; `customMcp.killSwitch: true` |
| The company's knowledge server for Ask (`catalog: "company-brain"` in the `customMcp` policy) | The same hosts as the custom MCP row above | While a person has it on: each Ask typed outside a live meeting, under the limits of the row above, without a tick. Sends the typed question with secrets removed (at most 1000 characters). Never meeting content and never a History search | Turn the server off or remove it; take the server, or only its `catalog` word, off the `customMcp` policy; `customMcp.killSwitch: true` |
| Coach connections (custom MCP read tools switched on for the coach) | The same hosts as the custom MCP row above | During a recorded call the person accepted, with the coach on and that connection's coach switch on, at most one question per 15 s. Sends the company name and up to three short topic tags, with secrets removed. Never transcript lines, screen text, attendee names or addresses | The connection's Coach switch in Settings, Connections; the coach switch; `customMcp.killSwitch` |
| Custom MCP stdio servers (local processes) | None by Métis itself: the server is a child process on the device and opens whatever connections its own code makes | When the admin lists the executable (path plus SHA-256) and enables `allowStdio`. While there is no `customMcp` policy, also a program the person adds under Connections, confirms and connects | A `customMcp` policy (`allowStdio` is `false` in it unless set); remove or disconnect the server. `egressAllowlist` does **not** cover these sockets: restrict them at the proxy or firewall |
| Company intel: official sources (Coach tab) | The company's own website and its subdomains (the company's domain, resolved on the device from the calendar event; https only), `boards-api.greenhouse.io`, `api.lever.co`, `api.ashbyhq.com` (public job boards & hiring openings), `www.sec.gov`, `data.sec.gov` (US filings), and `api.company-information.service.gov.uk` (UK Companies House: a slot, no call is made until a company sets a key up) | Before a call with an outside company (pre-warmed up to 30 minutes ahead and refreshed at 10 minutes ahead) and for a company named in a call, only when the coach is on AND that source's own switch is on (every switch is off by default). Sends the company name, its domain or its stock ticker, as plain request paths or query text: never the meeting title, attendee addresses, or any transcript text. Reads headlines, job board postings, links, dates and short snippets, treated as untrusted data and screened for text written to steer a model. Each fetch has a size cap and a time limit; a redirect to any other host, or to an address, `localhost` or a private name, is not followed. Cached for 6 hours per company. The one exception to "company name and domain only": SEC requests carry a `User-Agent` with a contact address, because the SEC refuses readers that do not say who they are. That address is read from the machine-level admin policy (`companyIntelContact`) only, never from a person's settings, profile or mailbox; with none set the SEC source makes no call and says so in Settings | Switch the source off in Settings, Coach, Company intel; switch the coach off; `egressAllowlist` without the host |
| Company intel: reputable news (Coach tab) | `api.gdeltproject.org` and `news.google.com` (news mentions, strictly filtered to the listed major media publishers' domains and verified per item against that list), plus the public feeds of the listed publishers: `www.ft.com`, `feeds.bloomberg.com`, `feeds.content.dowjones.io`, `www.lesechos.fr`, `feeds.bbci.co.uk`, `www.forbes.com`, `search.cnbc.com`, `www.theguardian.com`, `techcrunch.com`, plus any https feed address the owner adds in settings (`companyIntelFeeds`) | Same conditions as above. GDELT and the trusted-media Google News RSS fallback receive only the company name with a strict `site:` domain filter. A publisher feed receives no company data at all: the whole public feed is read and filtered on the device. Headlines, links and dates only; nothing behind a paywall is read | Switch the source off; `egressAllowlist` without the host |
| Company intel: reference (Coach tab) | `en.wikipedia.org` | Same conditions as above. Sends the company name as the page title. Reads the short public summary | Switch the source off; `egressAllowlist` without the host |
| Company intel summary (the coach's own AI route) | The provider already selected for the coach (see the provider rows above) | When a brief is built. Sends only the public headlines, snippets, dates and links fetched above, never meeting content, to the coach's base (Haiku-class) tier. A failing or absent model leaves the headlines as they are | `allowedProviders`; switch the coach off |
| Auto-update check and download | `api.github.com`, `github.com`, `release-assets.githubusercontent.com`, `objects.githubusercontent.com` | Launch, then periodic | `updateFeedUrl` (private feed) or `disableAutoUpdate: true` |
| Speech model for this computer | `huggingface.co` and its CDN redirect targets (`*.hf.co`) | By itself after the first launch, when the installer carried none that this computer uses: TinyASR (70 MB for English and French, repository `TelegramMessenger/TinyASR`; a language file more is 30 to 40 MB), Whisper Base (161 MB), Cohere 2.0 Nano (518 MB) or Parakeet v3 (672 MB), by memory, processor and language ([which one](design/SPEECH-MODEL-CHOICE.md)). Pinned commit, size and SHA-256 checked. Resumes, retries and waits while a meeting runs | Admin `localSpeechPack: blocked`, a managed cloud-only profile, or `egressAllowlist` without `huggingface.co` |
| A second speech model | The same | By itself in three cases. Parakeet v3 as a spare, after a lean installer, on a computer strong enough for it: also when a person chose another model there. Whisper Base, when Cohere or TinyASR is chosen and cannot run, or does not know the meeting language. The next smaller model, when Métis had picked one by itself and it proves too slow. Any other one only when a person presses Download in Settings › AI Models | The same as above |
| Speaker models | The same | The two models that tell voices apart (28 MB and 6 MB): by themselves after the first launch, when the installer carried none | A managed cloud-only profile, or `egressAllowlist` without `huggingface.co`. `localSpeechPack: blocked` does not stop these two |
| CLI provider install | `registry.npmjs.org`, `nodejs.org`; for the Dust CLI only, also `github.com` and `objects.githubusercontent.com` (its redirect target) | "Install" for Claude Code / Codex CLI, or Set up Dust. The GitHub hosts serve keytar's prebuilt native module, which the Dust CLI needs to store its login in the OS keychain. The archive is sha256-pinned in the app, checked before anything is written, and fetched only when the user installs the Dust CLI | Do not use CLI providers; `egressAllowlist` without the GitHub hosts makes the Dust install fail closed |
| Plane (tasks) | `mcp.plane.so` or the IT-set URL | Connect + Book next steps | Do not connect |
| ClickUp (tasks) | `mcp.clickup.com` | Connect + Book next steps | Do not connect |
| HubSpot MCP (read-only connector) | `mcp.hubspot.com` (`src/shared/brain-connectors.ts:7`, `src/main/lifecycle/mcp-push-queue-runtime.ts:20`) | Connect HubSpot in Settings and refresh or invoke the connector | Disconnect HubSpot; `egressAllowlist` without `mcp.hubspot.com` |
| Pipedream Remote MCP (third-party app connectors) | `mcp.pipedream.com` (OAuth 2.1 DCR, authorize, token refresh), `mcp.pipedream.net` (`/v2` OAuth MCP server), `remote.mcp.pipedream.net` (manual bearer MCP server), `pipedream.com` (browser connect link opened externally) (`src/shared/pipedream-apps.ts:6-9`, `src/main/mcp/pipedream-oauth.ts:30-33,174`) | User connects Pipedream in Settings, links an app, or runs a Pipedream MCP tool | Disconnect/remove Pipedream; `egressAllowlist` without the Pipedream hosts (OAuth calls use Electron `net.fetch`, covered by the guard) |
| Monid (LinkedIn 360 meeting prep) | `api.monid.ai` (`src/shared/monid-prep.ts:8`, `src/main/features/monid/client.ts:73-85`) | Only after a user saves a Monid API key and turns `monidPrepEnabled` on (default `false`), or runs a manual lookup/test. Sends attendee identity data (name, optional email, company, domain, or LinkedIn URL) over HTTPS Bearer auth | Leave `monidPrepEnabled` off (default), clear the Monid key, or exclude `api.monid.ai` from `egressAllowlist` (checked explicitly before fetching) |
| Remote ONNX Runtime WASM (development fallback only) | `cdn.jsdelivr.net` (`src/renderer/index.html:10,29`, `src/renderer/src/lib/whisper.worker.ts:21,283-295`) | Unpackaged development builds only, when bundled ASR assets are missing. Production bundled builds set `allowRemoteModels = false` and override `wasmPaths` to `asr-model://ort/` | Ship/use bundled ASR assets (`asr-model://`), or omit `cdn.jsdelivr.net` from `egressAllowlist` |
| Onboarding hero video mirror (CSP allowlist only) | `d8j0ntlcm91z4.cloudfront.net` (`src/renderer/index.html:20-27`, `src/renderer/src/lib/onboarding-hero-video.ts:9-14`) | Pinned in renderer CSP `media-src` only; production runtime defaults to the bundled local `onboarding-hero-lady-planet.mp4` and does not contact this host | Keep the local video asset bundled; omit `d8j0ntlcm91z4.cloudfront.net` from `egressAllowlist` |
| This computer itself | `127.0.0.1`, `localhost` | An MCP server that runs on this computer, and the answer page of a sign-in | Always allowed by policy |

The CLI providers are child processes with their own network behavior: Claude Code contacts `api.anthropic.com`,
Codex CLI `chatgpt.com` and Gemini CLI `cloudcode-pa.googleapis.com` (the app looks up the proxy for these hosts,
`src/main/net/child-proxy.ts`), and each may contact more. The policy below does not see their sockets. A bank that
needs a hard guarantee should not enable CLI providers, or should pin them at the proxy.

### Addresses the browser opens

The app only shows these addresses or hands them to the default browser, after a click or a spoken command:

- help and key pages of providers and connectors (`keyUrl` in `src/shared/providers.ts`, `docsUrl` there and in
  `src/shared/operator-connectors.ts`), and `cursor.com` in an install line;
- `www.mantu.com` (policies), `entra.microsoft.com` (calendar setup), `outlook.office.com` (a ready feedback email);
- `www.linkedin.com`, `boards.greenhouse.io`, `jobs.lever.co` and `jobs.ashbyhq.com` (sources in a company brief);
- `x.com`, and `www.google.com` with the words of a spoken search.

### What listens on this computer

Nothing accepts connections from other computers unless a person turns on the phone companion.

| Listener | Address | When | Who gets in |
| --- | --- | --- | --- |
| Phone companion (typed or dictated notes from a phone) | Every network address of this computer, over http, on a new port each time | While switched on in Settings › Connections › Power & integrations, which administrator settings show. Off after a restart | A phone on the same network with the PIN. After five wrong PINs within a minute a phone is refused until the first of them is a minute old |
| Local AI tools (MCP server: meetings, notes and second brain for an AI program on this computer) | `127.0.0.1`, port 19224 | Switched on in the same place. Off after a restart | A program on this computer with the key of this run |
| Answer page of a sign-in | `127.0.0.1`, for Microsoft also `::1`, a new port | While a person signs in with Microsoft or Pipedream | The browser on this computer |

No policy key turns the first two off. To rule out the phone companion, block incoming connections to Métis in the
firewall.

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

### Direct live speech sockets

The desktop opens `gateway.ai.cloudflare.com` itself
(`src/main/cloud-stt/live-session.ts`). It is Direct, not via Operator. It is not the Operator
speech relay. The broker WebSocket gap above is unchanged.

It opens when Listen is on cloud speech and the transport is not `broker-v1` (a cloud-only profile).
When the transport is `broker-v1`, this socket stays closed and the relay row carries the audio.

Nova-3 direct token: Transcript source is Cloudflare Nova-3 (an unset cloud-only source resolves to
it) and the transport is `direct-token`. What leaves is meeting audio as 16 kHz linear PCM, and the
seated Cloudflare token on the socket header. `broker-v1` does not open `gateway.ai.cloudflare.com`.

The socket stays closed when Listen uses an On-device engine. A cloud-only profile has no
on-device engine: switch Transcript source, or remove the seated credential.

A row here does not add a host to `egressAllowlist`. When an admin allowlist is set, the direct
socket is still refused if that host is absent. The sample below does not list these hosts.

### MCP connections through a proxy

Before connecting to an MCP endpoint (Plane, ClickUp), the app resolves it on the device and refuses the
connection if any answer is a cloud-metadata address. It then asks the proxy for a tunnel to that resolved
address (for example `CONNECT 203.0.113.7:443`), never to the endpoint's name, and TLS inside the tunnel
still presents and verifies the endpoint's host name (SNI). So the device must be able to resolve the MCP
endpoint, and the proxy must allow `CONNECT` to its addresses, not only to its name. SOCKS proxies are not
used for MCP connections.

### Corporate TLS inspection

Métis adds the operating-system certificate store (Windows LocalMachine Root, macOS System keychain) to the
roots trusted by all main-process networking, MCP and Graph included (`src/main/net/system-ca.ts`). The bundled
roots are kept; nothing is removed. The store is read shortly after the first window shows; a request that hits a
certificate error before then loads it and retries once. So a proxy that re-signs HTTPS traffic with a company root
CA works when that root CA is installed in the OS store. If it is not, Graph research and https custom MCP servers
fail with a certificate error (custom MCP reports it as TLS inspection; other calls report a generic connection
failure): install the root CA, or exempt `graph.microsoft.com`, `login.microsoftonline.com` and the allowlisted MCP
hosts from inspection. This has not been tested behind a real inspecting proxy.

## Enforcing it: `egressAllowlist`

Managed config (machine-wide `managed-config.json`, see [ADMIN-GUIDE.md](ADMIN-GUIDE.md)):

```json
{
  "egressAllowlist": [
    "login.microsoftonline.com",
    "graph.microsoft.com",
    "*.dust.tt",
    "api.workos.com",
    "api.anthropic.com",
    "api.github.com",
    "github.com",
    "release-assets.githubusercontent.com",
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
  for Microsoft sign-in), `ws` WebSocket clients (the speech relay and direct live speech sockets above), and
  child processes (CLI providers, stdio MCP servers) are not seen by the guard. Put those on the proxy allowlist.
- Precedence matches `allowedProviders`: the admin (machine) file wins over the per-user file.

## Proof

- `scripts/egress-docs.test.ts`: every web address written out in the app's code is on this page.
- `src/main/net/egress-policy.test.ts`: parsing, wildcard and loopback rules.
- `src/main/net/egress-guard.test.ts`: fetch rejection, Chromium cancel, once-per-host audit, no-policy no-op.
- `src/main/bank-grade-hardening.contract.test.ts`: the guard is armed at boot, after the proxy, in a
  try/catch so it can never block startup.
