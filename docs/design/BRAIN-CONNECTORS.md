# Brain connectors

Date: 2026-11-29
Owner: the owner · Settings → Connections
Status: **active contract** — implement only what this file states.

## Outcome

Connections live only in Settings → Connections. Settings → AI keeps models: an API key, CLI connect,
SSO and Dust sign-in. Connections does not repeat those.

The Connections section has five data rows:

- **Polo Pre-Sales** (`bidstack`): MCP URL and API key. The URL is https; plain http only for a server on
  this computer (`localhost`, `127.x.x.x`, `[::1]`). Test, then Save. A saved row with another http URL stays, but nothing
  is sent until it is saved again with https. An Operator-delivered connection follows the same rule and says so on its row.
- **Odoo**: site URL, database, login and API key. The key stays in the local keystore. Read-only.
- **HubSpot**: private app token. Main pins `https://mcp.hubspot.com/mcp`. Read-only CRM.
- **Spotlight Ref**: the owner types the endpoint. The card says "Needs endpoint" until then.
  No endpoint or credential is shipped in the app.
- **Add custom MCP**: a name, an https URL, and an optional header. A local program is an argument
  list behind an explicit advanced confirm. It starts on Connect and stops on Disconnect, one program
  per connection. Connecting one never stops another. A row says Connected only while its own program
  runs: when that program exits, that row is saved Disconnected. It does not start when the app opens
  or when settings load, and after a relaunch a saved row reads Disconnected. A disconnected row has
  **Remove**, and a local program also **Connect**.

A last-sync line is shown on each card. Disconnect clears the live connection. Meeting notes and
brain pages already saved from a retired connector stay on disk.

## Trust

- Connect, Test, Save and Disconnect run only from a click.
- Tokens are stored in the keystore. They are not written into settings, audit lines or errors.
- Custom and Spotlight endpoints are https, with no userinfo, and the connected host must match
  the host the owner typed.
- Read-only connections (Odoo, HubSpot, Spotlight Ref, custom) are not Review push targets.
- The setup form of each card speaks of its own product only: the "write scope, push-only" note is on the Polo card.
- Polo remains the only connection the coach may propose an action for.

## When the company decides (2026-12-29)

- Without a `customMcp` block in a managed file, all of the above holds: adding a server is the person's choice.
- With one, or when the company's file cannot be used, only the tool servers on the company's list run. Polo, Odoo,
  HubSpot, Spotlight Ref and Pipedream are named connections of their own and not part of this rule. Under Add custom MCP
  one sentence takes the place of the form and names the rule. A row saved earlier says "Blocked by your organisation"
  and has only Disconnect, or Remove once it is off.
- Main decides. It refuses Connect, also for a saved row and when the rule arrives while it connects, and leaves these
  servers out of the coach's sources. A local program that still runs stops when this page opens or the coach looks for
  its sources: nothing asks for the rule in between.
- The approved servers stand below that sentence, one tile each: the name, where it runs, a token field only when the
  company left the sign-in open, and **Connect**. After Connect the tile is gone, and the server waits in the list for
  **Review and turn on**. The page sends only the key of the tile, and the token if one was typed. Main takes the address
  or the command from the policy.
- Main asks the rule when this page opens and before every call. A server that no longer matches the list (another
  address, command or scope), or meets tool servers switched off, is blocked then. Its row offers Remove only, also when
  the company allows the server again: the tile is back, and **Connect** makes a new row.
- A server that is turned off stays off. The rule is asked when the person turns it on or presses **Refresh tools**, and
  only then is it blocked too.
- **Review and turn on** needs one press. When nothing is there to review, because the server was turned off, the rules
  changed or the last check was too long ago, the page checks the server again first. The confirm window then shows
  what will be turned on.
- **Use for Ask** takes at most three tools over all servers that are on. A further tick is refused with a sentence. A
  server that failed and is on again keeps only the ticks that still fit.
- When the answer's wait ends, it takes along what the tools have found by then. A slow tool is left out alone and is
  stopped. When the look into the person's own notes takes the whole wait, no tool is asked. A question goes to each tool
  once, also when another AI takes over.
- What went wrong stands in the tile or the row whose button was pressed, because the end of the list can be out of
  sight. **Connect** takes the tile away, so the page brings the new row into view, and what went wrong at its first check
  stands there. It stands below the list when that server is gone or no server was pressed.
- The company's knowledge server (`catalog: "company-brain"`) needs no such tick: while it is on, it gets each question
  typed in Ask, under the same limits as a ticked tool. The confirm window and its row say so, as long as the company
  allows a tool there that takes a question. When the company gives a server this use or takes it away, the person
  reviews it again. A History search stays on this computer.

## Retired

Plane and ClickUp are not live connectors. A settings file at schema 8 drops their client ids and
their saved connection rows on the way to schema 9. Their key files are removed at launch. Brain
pages are not deleted.
