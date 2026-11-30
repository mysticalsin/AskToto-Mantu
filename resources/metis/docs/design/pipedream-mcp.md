# Pipedream MCP Connector — Design Note

- **Status:** Approved for 2.20.0 (`feat/220-pipedream-mcp-connector`)
- **Surface:** Settings > AI & Connections > Connections (`PipedreamConnectionCard`) + Review Push menu (`Review.tsx`)
- **Design bar:** Apple Notes / Linear craft, Metis token system only (`tokens.css`, zero raw hex literals, 11/12/13 px type scale, `focus-ring`, zero em dashes in UI copy)

## Problem & Goal

Users want one clean connection in Metis Settings that lets them pick **which third-party apps** (Slack, Notion, Linear, HubSpot, Salesforce, Jira, Confluence, Google Docs, Google Sheets, Microsoft Teams, Asana, Airtable, GitHub, Trello, or any of Pipedream's 3,000+ app slugs) Metis can push meeting recaps and action items to via **Pipedream Remote MCP** (`https://remote.mcp.pipedream.net`), without configuring a separate OAuth app or server for each destination.

## Information Architecture & Visual Design

### 1. Settings Card (`data-connection-row="pipedream"`)
- Sits cleanly inside `BrainConnectionsSection` (visible under **Settings > AI & Connections > Connections**, and searchable via `pipedream`, `slack`, `notion`, `linear`, `jira`, `salesforce`, `asana`, `airtable`, `trello`, `google docs`, `google sheets`, `push`, `apps`).
- **Header row:**
  - Icon (`PlugZap` or `Sparkles` 13 px) + title **Pipedream** + crisp subtitle: `"Pick any app to push meeting recaps and action items. Nothing sends itself."`
  - Connected pill badge (`CircleCheck` + `Connected`) + compact count (`N apps selected · M tools ready`) when connected.
- **Interactive App Picker (sexy, scannable, fast):**
  - Compact search input (`Filter apps, e.g. Slack, Notion, Linear...`, `ctl` input styling, zero layout shift).
  - Visual 2-column or flex-wrap pill grid of 14 popular push-ready apps (grouped or badged with subtle category pill: Messaging, Docs, CRM, Issues, Tasks, Code):
    - `slack` (Slack), `notion` (Notion), `linear` (Linear), `hubspot` (HubSpot), `salesforce` (Salesforce), `jira` (Jira), `confluence` (Confluence), `google_docs` (Google Docs), `google_sheets` (Google Sheets), `microsoft_teams` (Microsoft Teams), `asana` (Asana), `airtable` (Airtable), `github` (GitHub), `trello` (Trello).
  - Clicking an app pill toggles selection immediately with clear active ring (`border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/50 text-[color:var(--cl-foreground)]`) and check mark (`aria-pressed={selected}`).
  - Custom slug row (`Add another Pipedream app slug`, validated against `^[a-z0-9_-]{2,40}$`, up to 16 apps total) with `Add` button so any of Pipedream's 3,000+ apps works.
  - Selected apps bar shows removable pills so users see at a glance where Metis can push.
- **Connection & Credentials Drawer (clean progressive disclosure):**
  - Endpoint URL pre-filled with `https://remote.mcp.pipedream.net` (editable for personal `https://mcp.pipedream.net/...` URLs; strict HTTPS-only enforced by `mcpEndpointError`).
  - API key / Bearer token password input (saved encrypted in `mcpSecrets.ts` as `key-mcp-pipedream.bin`, immediately cleared from React state, never logged).
  - Collapsible **Project & User routing (optional)** disclosure for `x-pd-project-id`, `x-pd-environment` (`production` / `development`), and `x-pd-external-user-id` (sent via `extraHeaders`).
  - Action row: **Test** (discovers live MCP tools and previews matching tools for selected apps), **Connect** / **Save apps**, **Disconnect**, and **Authorize apps in Pipedream** (opens `https://mcp.pipedream.net` via `window.toto.openExternal`).

### 2. Pushing Meeting Info from Review
- Because `pipedream` is in `BUILTIN_MCP_KINDS` and NOT in `READ_ONLY_MCP_KINDS`, Review's existing push flow automatically surfaces Pipedream when connected.
- Add a clean helper (`src/shared/pipedream-apps.ts`) that filters/prioritizes discovered Pipedream MCP tools matching the user's selected `pipedreamApps` (falling back to all discovered tools if none match by slug prefix), so the user sees human-friendly app labels (e.g., `Slack · slack-send-message`, `Notion · notion-create-page`) and pushes only on explicit click via `window.toto.mcpPush(...)` with `meetingFile` attached so main enforces the confidential-meeting refusal guard.

## Security, Privacy & Platform Invariants

1. **Zero silent sends:** Nothing pushes automatically at meeting end; every push requires an explicit user click in Review.
2. **Confidential meetings refused in main:** `mcpPush` re-reads `meetingFile` frontmatter in main and blocks confidential notes before any network call.
3. **Encrypted secrets only:** Pipedream bearer token is stored only via `mcpSecrets.ts` (`key-mcp-pipedream.bin`), redacted on error via `redactConnectorToken`, and never serialized in `settings.json`.
4. **Strict HTTPS & host pinning:** `mcpEndpointError('pipedream', url)` requires `https:` with no embedded credentials; `mcpClient.ts` pins DNS/host during tool calls.
5. **Cross-platform & zero bloat:** Pure token CSS (0 new hex literals), 11/12/13 px type scale, keyboard-accessible buttons (`focus-ring`, `aria-pressed`), files <= 800 lines, lines <= 120 cols.
