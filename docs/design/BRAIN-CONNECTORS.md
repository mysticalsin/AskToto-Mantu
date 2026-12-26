# Brain connectors

Date: 2026-11-29
Owner: the owner · Settings → Brain
Status: **active contract** — implement only what this file states.

## Outcome

Connections live only in Settings → Brain. Settings → AI keeps models: an API key, CLI connect,
SSO and Dust sign-in. Brain does not repeat those.

The Connections section has five data rows:

- **Polo Pre-Sales** (`bidstack`): MCP URL and API key. Local http is allowed. Test, then Save.
- **Odoo**: site URL, database, login and API key. The key stays in the local keystore. Read-only.
- **HubSpot**: private app token. Main pins `https://mcp.hubspot.com/mcp`. Read-only CRM.
- **Spotlight Ref**: the owner types the endpoint. The card says "Needs endpoint" until then.
  No endpoint or credential is shipped in the app.
- **Add custom MCP**: a name, an https URL, and an optional header. A local program is an argument
  list behind an explicit advanced confirm. It starts on Connect and stops on Disconnect, one program
  per connection. Connecting one never stops another. A row says Connected only while its own program
  runs: when that program exits, that row is saved Disconnected. It does not start when the app opens
  or when settings load, and after a relaunch a saved row reads Disconnected.

A last-sync line is shown on each card. Disconnect clears the live connection. Meeting notes and
brain pages already saved from a retired connector stay on disk.

## Trust

- Connect, Test, Save and Disconnect run only from a click.
- Tokens are stored in the keystore. They are not written into settings, audit lines or errors.
- Custom and Spotlight endpoints are https, with no userinfo, and the connected host must match
  the host the owner typed.
- Read-only connections (Odoo, HubSpot, Spotlight Ref, custom) are not Review push targets.
- Polo remains the only connection the coach may propose an action for.

## Retired

Plane and ClickUp are not live connectors. A settings file at schema 8 drops their client ids and
their saved connection rows on the way to schema 9. Their key files are removed at launch. Brain
pages are not deleted.
