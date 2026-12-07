# Pipedream MCP Connector: Design Note

- **Status:** Implemented (2.20.0, `feat/220-pipedream-plug-and-play`)
- **Surface:** Settings > AI & Connections > Connections (`PipedreamConnectionCard`) + Review Push menu (`Review.tsx`)
- **Design bar:** Apple Notes / Linear craft, Metis token system only (`tokens.css`, zero raw hex literals, 11/12/13 px type scale, `focus-ring`, zero em dashes in UI copy)

## Problem & Goal

Users want a true 1-click plug-and-play connection in Metis Settings: click any app tile (Slack, Notion, Linear, HubSpot, Salesforce, Jira, Confluence, Google Docs, Google Sheets, Microsoft Teams, Asana, Airtable, GitHub, Trello, or any of Pipedream's 3,000+ app slugs) and Metis opens the browser to sign in to Pipedream MCP and link that app account directly, without typing URLs or pasting API keys.

## 1-Click Plug-and-Play OAuth 2.1 + PKCE + App Account Flow

### 1. Dynamic Client Registration + OAuth 2.1 PKCE (First Click)
- On the first app click when no valid Pipedream token is stored in `mcpSecrets.ts`:
  1. Main starts an ephemeral loopback HTTP server bound strictly to `127.0.0.1` on an OS-assigned port (`0`), with a 180-second timeout and automatic cancellation of any superseded in-flight attempt.
  2. Main generates a cryptographic 32-byte PKCE `code_verifier` (`base64url`), `code_challenge = sha256(code_verifier)` (`S256`), and a 24-byte `state` nonce (`base64url`).
  3. Main dynamically registers a public OAuth client (`token_endpoint_auth_method: "none"`) via `POST https://mcp.pipedream.com/api/oauth/register` with `redirect_uris: ["http://127.0.0.1:<port>/callback"]`.
  4. Main opens `https://mcp.pipedream.com/api/oauth/authorize` in the system browser (`await shell.openExternal(...)`) with `code_challenge`, `code_challenge_method=S256`, `state`, `scope=openid profile email offline_access mcp`, and `app=<slug>`.
  5. When the browser redirects back to `/callback?code=...&state=...`, main verifies `state` in constant time (`timingSafeEqual`), replies with a dark-themed self-closing HTML confirmation page, closes the loopback server, and exchanges the authorization code + `code_verifier` at `POST https://mcp.pipedream.com/api/oauth/token`.
  6. The OAuth credential bundle (`{ kind: "oauth", accessToken, refreshToken, clientId, expiresAt }`) is encrypted and persisted via `mcpSecrets.ts` (`key-mcp-pipedream.bin`). Transparent token extraction and automatic `refresh_token` renewal (when within 60 seconds of expiry) run inside `resolvePipedreamBearerToken()` before any MCP probe or push.

### 2. App Account Linking & MCP Verification
- Main merges `appSlug` into `pipedreamApps`, sets the OAuth MCP server endpoint to `https://mcp.pipedream.net/v2`, builds routing headers (`x-pd-app-slug`), and probes tools via `withMcpClient` (DNS-pinned, redirect-refusing, timeout-bounded).
- If the user already has a valid Pipedream OAuth token and clicks an app tile to link an account:
  - Main probes the MCP server for `appSlug`. If the server advertises a trusted Pipedream Connect link (`https://pipedream.com/_static/connect.html?...`) or has not yet exposed tools for `appSlug`, main opens that Connect link (validated against `*.pipedream.com` / `*.pipedream.net`) or `https://mcp.pipedream.com/?app=<slug>` in the browser so the user can link the specific app account immediately.
- Main persists the updated `pipedream` entry in `settings.mcpConnections` and records a content-free audit event (`mcp.pipedream.app_connected`).

### 3. Settings Card (`data-connection-row="pipedream"`)
- **Primary experience (zero forms, zero keys, zero URLs):**
  - Header with `PlugZap` icon, **Pipedream** title, crisp subtitle (`"Click any app to sign in and connect your account. Nothing sends itself."`), and `Connected` badge + `Disconnect` action when active.
  - Search input (`Search 3,000+ apps, e.g. Slack, Notion, Gmail, HubSpot...`) filtering the 14 curated apps and dynamically presenting a 1-click **`Connect "<Name>"`** tile whenever the query matches any valid non-curated Pipedream app slug.
  - Clicking an unconnected tile immediately runs `window.toto.pipedreamConnectApp({ appSlug })`, showing `<InlineOrb kind="connecting" /> Connecting...` with a `Cancel` action until browser sign-in finishes.
  - Connected tiles show a green check badge, a `Manage` button (`window.toto.pipedreamOpenAccount({ appSlug })`), and a `Disconnect <App>` (`×`) button (`window.toto.pipedreamDisconnectApp({ appSlug })`).
- **Collapsed Advanced disclosure (`<details>`):**
  - Tucks the manual endpoint URL, API key / bearer token input, optional `x-pd-project-id` / `x-pd-environment` / `x-pd-external-user-id` routing headers, and `Test` / `Save` controls inside a closed `<details>` block (`Advanced: manual token or enterprise endpoint`) for enterprise service-account setups.

### 4. Pushing Meeting Info from Review
- Because `pipedream` is in `BUILTIN_MCP_KINDS` and not in `READ_ONLY_MCP_KINDS`, Review's push flow surfaces Pipedream automatically when connected.
- `prioritizePipedreamTools` prioritizes tools matching the user's connected `pipedreamApps`, and every push requires an explicit click in Review with `meetingFile` attached so main enforces the confidential-meeting refusal guard.

## Security, Privacy & Platform Invariants

1. **Zero silent sends:** Nothing pushes automatically at meeting end; every push requires an explicit user click in Review.
2. **Confidential meetings refused in main:** `mcpPush` re-reads `meetingFile` frontmatter in main and blocks confidential notes before any network call.
3. **Encrypted secrets only:** Pipedream OAuth tokens and manual API keys stay encrypted in `mcpSecrets.ts` (`key-mcp-pipedream.bin`), are redacted on error via `redactConnectorToken`, and are never serialized in `settings.json` or logs.
4. **Loopback-only OAuth & host-validated browser opens:** Callback listener binds strictly to `127.0.0.1`, verifies `state` in constant time, and only opens HTTPS URLs on `pipedream.com` / `pipedream.net` via awaited `shell.openExternal`.
5. **Strict HTTPS & host pinning:** `mcpEndpointError('pipedream', url)` requires `https:` with no embedded credentials; `mcpClient.ts` pins DNS/host during tool calls.
6. **Cross-platform & zero bloat:** Pure token CSS (0 new hex literals), 11/12/13 px type scale, keyboard-accessible buttons (`focus-ring`), preload methods live in `src/preload/custom-mcp.ts` so `src/preload/index.ts` stays within its line cap.
