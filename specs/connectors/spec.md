# Connectors

**Area id**: `CONNECTORS` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/mcp/`, `src/main/features/{connectors,custom-mcp,m365,grants,context-grants,links}/`,
`src/shared/connector-catalog.ts`, `src/shared/connector-effects.ts`, `src/shared/mcp-connections.ts`, renderer
`ConnectorConfirmCard.tsx`; `docs/runbooks/custom-mcp-m365-admin.md` · **UI rules**: `resources/metis/DESIGN.md` (Chrome, Copy)

## Purpose

Connect Métis to the user's outside tools (custom MCP servers, Microsoft 365, Outlook, Apple Calendar, CRM and task
push targets) and control exactly what the AI may read and do there: reads run, anything that changes something waits
for the owner's confirmation unless a narrow grant covers it.

## Who uses it

| Role | Can |
|---|---|
| Signed-in user | Add/enable a custom MCP server the admin allowed, pick tools and Use for Ask, connect/disconnect Microsoft 365, connect BidStack/Plane/ClickUp, confirm or cancel actions, grant a document to a session, open links |
| Organisation admin (machine-wide managed config) | Allow custom MCP and Microsoft 365, list servers/tools/scopes, allow stdio servers, set the kill switch |

## Requirements

**Policy (custom MCP and Microsoft 365)**

- **CONNECTORS-FR-1**: Custom MCP and Microsoft 365 MUST be off by default; a server is admitted only when listed in
  the machine-wide `customMcp` block (`/Library/Application Support/Métis/managed-config.json` on macOS,
  `%ProgramData%\Métis\managed-config.json` on Windows). No list → `customMcp.notConfigured`; malformed → `customMcp.invalid`.
- **CONNECTORS-FR-2**: The per-user managed file MUST only restrict (narrow servers, tools and scopes, set the kill
  switch, switch Microsoft 365 off); it can never grant stdio, private networks or servers, or clear the kill switch.
- **CONNECTORS-FR-3** (Windows): An admin file that is not administrator-owned or is writable by ordinary users MUST
  be ignored and everything denied.
- **CONNECTORS-FR-4**: `killSwitch: true` MUST refuse every custom MCP call and Microsoft 365 connect
  (`customMcp.killSwitch`), even over `allow: true`.

**Custom MCP servers**

- **CONNECTORS-FR-5**: A remote server MUST be an exact-match `https` URL with no userinfo, query or fragment; private
  and link-local addresses are refused unless `allowPrivateNetwork`, cloud-metadata addresses always; `npx` and legacy
  SSE servers are refused.
- **CONNECTORS-FR-6**: A stdio server MUST run only with `allowStdio`, an absolute path and a matching SHA-256 pin,
  rechecked before every spawn; its environment is limited to listed names and loader/interpreter hooks are dropped.
  (Windows) the file and folder must not be writable by non-admins, and `.cmd`/`.bat` run only through a hardened shim.
- **CONNECTORS-FR-7**: Adding a server MUST probe and validate its tools into a review; nothing is callable until the
  owner confirms an enable card naming the server, host and chosen tools, which enables exactly those tools.
- **CONNECTORS-FR-8**: A changed tool catalog or policy grant MUST move an enabled server to `stale_catalog` /
  `policy_blocked` and stop its calls until re-reviewed on a new card; three failed probes in a row fail fast.
- **CONNECTORS-FR-9**: Tool effect class MUST be derived conservatively: read-only tools run at once; writes and
  unknown tools are `irreversible_write`; send-like names are `send`; server hints can only raise a class.
- **CONNECTORS-FR-10**: Tool output and server text MUST be treated as untrusted: invisible/format characters stripped,
  capped at 4,000 characters per part and 8,000 total, quoted as data with provenance; server error text is never
  forwarded and output can never trigger another call.
- **CONNECTORS-FR-11**: Custom MCP secrets MUST be stored only with OS encryption on packaged builds (DPAPI on
  Windows); if OS encryption is unavailable the secret MUST NOT be stored. Removing a server clears its secret.

**Ask research**

- **CONNECTORS-FR-12**: Only a plain typed Ask outside a live meeting MAY call research tools: owner-opted (Use for
  Ask), read-class tools with exactly one query argument, at most 3 in parallel, with the redacted typed question, each
  cut at its time limit, within a 4,000-character budget. The model never chooses or triggers calls.

**Microsoft 365 and built-in connectors**

- **CONNECTORS-FR-13**: Microsoft 365 connect MUST use the single-tenant Entra app with loopback PKCE and request only
  delegated `User.Read`, `Calendars.Read`, `Mail.Read`, `Files.Read` (plus `openid`, `profile`, `offline_access`);
  any `*.All`, `ReadWrite`, `.default` or SharePoint request MUST be refused before any network call.
- **CONNECTORS-FR-14**: The connected Microsoft account MUST be the signed-in session account in the allowed tenant;
  another account or tenant is refused and removed. A tenant without consent gets an admin-consent link.
- **CONNECTORS-FR-15**: Microsoft 365 MUST expose only mail search, upcoming calendar and own-OneDrive file search,
  refusing redirects, capping responses at 512 KiB and retrying a 429 once; Ask does not use it in this version.
- **CONNECTORS-FR-16**: Built-in operations MUST be only: Outlook read today's calendar, create a mail draft (never
  sent), create an event with no attendees; and (macOS) create an Apple Calendar event with no attendees.
- **CONNECTORS-FR-17**: When several accounts could run an operation the system MUST show an account-choice card and
  run nothing until one is chosen; a degraded account may read but not write.
- **CONNECTORS-FR-18**: Push connections (`bidstack`, `plane`, `clickup`) MUST use a user-configured endpoint, keep
  their key (or ClickUp OAuth tokens) encrypted per connection, and queue a failed push for retry with backoff until
  dead-lettered; an action marked confidential MUST never be sent.

**Confirmation before actions**

- **CONNECTORS-FR-19**: Every non-read connector call MUST wait for a confirm card in a dedicated confirm window (never
  the overlay) naming the connector, account, effect class (in plain words), verified recipients and argument values.
  Focus starts on Cancel, Escape or closing the window cancels, Confirm is disabled for 300 ms and until overflowing
  detail lines are scrolled to the end. An irreversible call whose arguments cannot all be shown is refused.
- **CONNECTORS-FR-20**: A confirmation MUST be bound to the exact argument hash, used once, valid 60 s, and is voided by
  a catalog change, sign-out or auth change; each call needs its own card (card lifetime 30 s).
- **CONNECTORS-FR-21**: A write naming recipients MUST run only if every address comes from a main-owned trusted
  source; today no source is trusted, so such writes and every send refuse `recipient_unverified`.

**Grants and context grants**

- **CONNECTORS-FR-22**: A grant MAY let only reversible or create actions skip the card, scoped to one action (60 s),
  one task lineage (30 min) or one conversation (60 min), never over 24 h, at most 32 live; send, type and delete always
  confirm; a wake word never runs an action. Grants end on stop, sign-out, owner switch, lock/suspend, task or
  conversation end, revoke or expiry.
- **CONNECTORS-FR-23**: OS permission MUST be checked separately and never prompted by the check: (macOS) read-only
  Accessibility/Automation probes, unknown never counts as granted; (Windows) not required.
- **CONNECTORS-FR-24**: A screen or document snapshot MUST exist only from an explicit owner gesture, be stored
  encrypted for at most 15 min, and be used by the next turn once as quoted data; a whole-document grant MUST ride every
  turn of the session for up to 60 min and end on stop, sign-out, owner switch or session end. Recap and summary turns
  never receive snapshot text; a typed question never captures the screen. Each turn records a content-free manifest.

**Links**

- **CONNECTORS-FR-25**: Links from answers or content MUST open only as `https` or `mailto` (a `mailto` loses `body`,
  `cc`, `bcc`); child windows and navigation away from the app page are refused, and a failed open is reported.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| CONNECTORS-AC-1 | No admin file | custom MCP policy is read | nothing is admitted (`customMcp.notConfigured`) | test `resources/metis/src/main/features/custom-mcp/policy.test.ts` |
| CONNECTORS-AC-2 | Admin allows a server | the per-user file tries to add another or allow stdio | it cannot widen; it can only narrow | test `resources/metis/src/main/features/custom-mcp/policy.test.ts` |
| CONNECTORS-AC-3 | `killSwitch: true` in the admin file | the user file clears it | the kill switch stays on | test `resources/metis/src/main/features/custom-mcp/policy.test.ts` |
| CONNECTORS-AC-4 | A draft server on `http:` or a private address | it is added | it is refused naming the rule, with no probe | test `resources/metis/src/main/features/custom-mcp/custom-mcp-service.test.ts` |
| CONNECTORS-AC-5 | Pinned stdio server | its binary is swapped | the next spawn is refused and audited `hash_mismatch` | test `resources/metis/src/main/features/custom-mcp/custom-mcp-service.test.ts` |
| CONNECTORS-AC-6 | (Windows) stdio file writable by non-admins | it is added | refused with `customMcp.stdioUntrustedAcl` | test `resources/metis/src/main/features/custom-mcp/custom-mcp-service.test.ts` |
| CONNECTORS-AC-7 | Enabled server | its tool list changes on refresh | `stale_catalog`; nothing callable until re-reviewed | test `resources/metis/src/main/features/custom-mcp/custom-mcp-service.test.ts` |
| CONNECTORS-AC-8 | A write-looking tool with a read-only hint | it is classified | it is still a write | test `resources/metis/src/main/features/custom-mcp/custom-mcp-service.test.ts` |
| CONNECTORS-AC-9 | Tool output with hidden instructions | it reaches the model | it stays quoted data and starts no call | test `resources/metis/src/main/features/custom-mcp/prompt-injection.test.ts` |
| CONNECTORS-AC-10 | Five opted-in research tools | a typed Ask runs research | at most 3 are called, in parallel | test `resources/metis/src/main/features/custom-mcp/research-source.test.ts` |
| CONNECTORS-AC-11 | Microsoft 365 connect | a `Files.Read.All` / SharePoint scope is requested | refused before any network call | test `resources/metis/src/main/features/m365/m365-account.test.ts` |
| CONNECTORS-AC-12 | Signed in as one user | a different Microsoft account completes sign-in | it is refused and removed | test `resources/metis/src/main/features/m365/m365-account.test.ts` |
| CONNECTORS-AC-13 | A confirm card just shown | Confirm is pressed within 300 ms | it is rejected and the card stays pending | test `resources/metis/src/main/features/connectors/connector-confirm-broker.test.ts` |
| CONNECTORS-AC-14 | A confirm card is open | its window is closed | it counts as Cancel and nothing runs | test `resources/metis/src/main/features/connectors/connector-confirm-surface.test.ts` |
| CONNECTORS-AC-15 | A card with long detail lines | it is shown | Confirm stays disabled until the lines are scrolled to the end | test `resources/metis/src/renderer/src/components/ConnectorConfirmCard.test.tsx` |
| CONNECTORS-AC-16 | An approval was minted | it is used twice, or with a different args hash | the second use / other hash is refused | test `resources/metis/src/main/features/connectors/approval-ledger.test.ts` |
| CONNECTORS-AC-17 | Production recipient source | a write names a recipient | refused `recipient_unverified` before the handler | test `resources/metis/src/main/features/connectors/connector-executor.test.ts` |
| CONNECTORS-AC-18 | No grant | a send, type or delete action is requested | the confirm card is shown, never the grant lookup | test `resources/metis/src/main/features/grants/grant-service.test.ts` |
| CONNECTORS-AC-19 | A whole-document grant in force | the user signs out | the document no longer reaches any turn | test `resources/metis/src/main/features/context-grants/runtime.test.ts` |
| CONNECTORS-AC-20 | A model-written `mailto:` link with body and bcc | it is opened | the OS gets recipient and subject only | test `resources/metis/src/main/features/links/open-external-link.test.ts` |

## Out of scope

- Which provider answers and how the answer is drawn (`ASK`).
- Computer control and desktop adapters themselves; this area only owns their grants and permission checks.
- Operator-side connector catalog and entitlements (`operator/`).
- Calendar/meeting ingestion for Listen and recaps (meetings area).

## Open questions

- Microsoft 365 research tools exist in code (`research-source.ts`) but are not wired into Ask
  (`custom-mcp-bootstrap.ts`: needs the owner opt-in store). When does Ask start using them? [NEEDS CLARIFICATION]
- Outlook connector ops need `Mail.ReadWrite` / `Calendars.ReadWrite`, while the runbook says Métis refuses any
  `ReadWrite` scope; that rule covers the M365 research source only. Confirm and say so in the runbook. [NEEDS CLARIFICATION]
- No trusted recipient source exists yet, so every send and recipient-bearing write fails closed; which source comes first?
- The runbook notes stdio on an installed Windows build and Microsoft 365 against a real tenant are not yet verified.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
