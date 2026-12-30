# Monid.ai 360 Pre-Meeting Prep and Second Brain Enrichment

Status: Proposed / Implementing

## Purpose

Embed Monid.ai (`https://api.monid.ai`) inside Metis so users preparing for an external meeting get an instant 360 snapshot of who they are meeting and the company on the other side (LinkedIn profile, role, seniority, career history, company firmographics, tech stack, and recent LinkedIn company posts), and can sync that structured work context into Metis Brain and an Obsidian Second Brain vault.

This design follows `DESIGN.md` (existing design tokens from `src/renderer/src/tokens.css`, zero raw hex literals, no em dashes, dark glass overlay tokens, and strict opt-in privacy and egress controls).

## Architecture Overview

```text
Calendar event / Manual lookup (AgendaView, Settings -> Coach, T-5m Pre-Brief)
        |
        v
src/main/features/monid/
  - client.ts          (typed HTTPS client for https://api.monid.ai/v1/* with egress guard, timeout, async run polling)
  - prep-service.ts    (cascading enrichment: hunterio/combined/find -> ploid/linkedin/search -> ploid/linkedin/profile
                        + litescrape/linkedin/company + litescrape/linkedin/company-posts; 24h in-memory cache; budget cap)
  - second-brain.ts    (writes non-destructive Markdown snapshots to Metis Brain Foundation and optional Obsidian vault inbox)
  - index.ts           (public feature barrel)
        |
        +---> src/main/ipc/monid-prep-ipc.ts          (IPC handlers behind authorizeSender + Zod schemas)
        +---> src/main/calendar/external-prebrief.ts  (optional opt-in enrichment when monidPrepEnabled === true)
        +---> src/main/features/company-intel/        (optional monid-linkedin source adapter for Live Coach)
        +---> src/preload/live-coach.ts               (window.toto.liveCoach.monidPrep bridge)
        +---> UI surfaces:
                1. Settings -> Coach -> MonidPrepSection.tsx (API key via encrypted mcpSecrets, balance check, live test, toggles)
                2. ExternalPreBriefPopup.tsx (optional attendee LinkedIn headline/seniority/link + company tech stack/size)
                3. AgendaView.tsx ("Prep 360" inline snapshot drawer + "Save to Second Brain" action)
```

## Cascading Enrichment Pipeline (Cost-Optimized)

All calls run behind one Monid Bearer key (`Authorization: Bearer <key>`) against `https://api.monid.ai`. `discover`, `inspect`, `whoami`, and `wallet/balance` are free. Only `/v1/run` bills per call:

1. **Email-to-Person + Company + Tech Stack** (`hunterio` `/combined/find`, $0.0049 per hit, $0 on 404 miss):
   - Input: `queryParams: { email }`
   - Output: company name, domain, industry, employee count, HQ, ticker, funding rounds, tech stack, LinkedIn company handle (`company/<slug>`), and optional person title/LinkedIn handle.
2. **LinkedIn Profile Resolution** (only if LinkedIn URL is still missing):
   - `ploid` `/linkedin/search` ($0.01 per result, `limit: 1`) using `filters: { keywords: name, currentCompany: company }`.
3. **Full Public LinkedIn Profile** (`ploid` `/linkedin/profile`, $0.01 per call):
   - Input: `queryParams: { url }`
   - Output: fullName, headline, summary, location, followerCount, currentPosition (title, companyName, seniority, department, startsAt), recent past positions (top 3), education (top 2).
4. **Company LinkedIn Profile + Recent Posts** (`litescrape` `/linkedin/company` $0.00015 + `/linkedin/company-posts` $0.00015):
   - Input: `queryParams: { company: slug }` and `queryParams: { company: slug, limit: 3 }`
   - Output: tagline, employee count, followers, specialties, headquarters, and top 3 recent company posts.

Typical cost per new external meeting (1 company + 1 attendee): **$0.015 to $0.025 USD**. Repeated lookups within 24 hours hit the in-memory cache and cost **$0.00**. A hard cap of `MAX_ENRICHED_ATTENDEES = 3` per meeting prevents runaway spend on large group invites.

## Privacy, Security, and Egress Invariants

1. **Opt-in only**: `monidPrepEnabled` defaults to `false`. Zero external calls leave the device unless the user both saves a Monid key and turns `monidPrepEnabled` on (or clicks an explicit Test/Prep button).
2. **Encrypted key storage**: The Monid API key is stored via `setMcpApiKey('monid', key)` (`key-mcp-monid.bin`, AES-256-GCM / OS Keychain, already covered by `CREDENTIAL_INVENTORY`'s `mcp-api-key` rule). The renderer only ever learns `hasKey: boolean`, never the key value or tail.
3. **Egress allowlist**: Every Monid request checks `hostAllowed('api.monid.ai', allow)` before fetching. Only `https://api.monid.ai` is contacted.
4. **Private meetings and internal people excluded**: Private/confidential calendar events and internal Mantu/Amaris/brand or own-domain attendees are never sent to Monid.
5. **Minimal data sent**: Only external attendee name, work email (or domain), and company name are sent. Never meeting subjects, transcripts, deal values, or notes.
6. **Untrusted output sanitization**: All returned strings pass through `sanitizeToolOutput` / injection stripping and strict length caps before reaching UI or Second Brain files.
7. **Second Brain guardrails**: Synced notes store work context only (name, title, company, seniority, LinkedIn URL, career highlights, company firmographics, tech stack, recent public posts). Never personal phone numbers, personal emails, postal addresses, secrets, or raw API responses. Existing vault notes are never overwritten (writes go to `00_Inbox/from-metis/meeting-prep/YYYY-MM-DD-<slug>.md` with `-v2` suffix on collision).

## UI Contract and Design Tokens

- **Settings (`MonidPrepSection.tsx`)**: Uses existing `Section`, `ToggleRow`, and `--cl-*` tokens (`--cl-border`, `--cl-foreground`, `--cl-muted-foreground`, `--cl-muted`, `--cl-primary-soft`, `--cl-primary`). Includes key input/save/clear, a status line about the stored key that says "Monid connected" only when the last check succeeded, else "Monid key rejected" or "Monid key saved, not checked" with the reason (a key that was not saved leaves that line as it was, stays in the field, and the reason says it was not saved), wallet balance status chip, opt-in toggles (`monidPrepEnabled`, `monidAutoSecondBrain`), optional Obsidian vault path (saved only when it is the full path, or a `~/` path, of a folder that exists, else a sentence under the field), and an inline live lookup test (name + company/email or LinkedIn URL).
- **Pre-Brief Popup (`ExternalPreBriefPopup.tsx`)**: Preserves existing `--color-*` tokens (`--color-hair`, `--color-chip-wash`, `--color-ink`, `--color-ink-2`, `--color-ink-3`, `--color-accent-soft`, `--color-accent-text`). Optional `linkedinUrl`, `headline`, `seniority`, `pastRole` on attendees and optional `companySnapshot` strip (industry, headcount, tech highlights, latest LinkedIn post).
- **Agenda (`AgendaView.tsx`)**: Adds a compact "Prep 360" button on meetings when Monid is configured, rendering an inline snapshot panel with attendee LinkedIn cards, company snapshot, and a "Save to Second Brain" button.
- Zero raw hex literals (`scripts/check-color-literals.mjs` passes). Zero em dashes in user-facing copy.

## Past conversations on the dossier

A past conversation is a saved meeting about the company, the person's own or one in a team folder: its title, its date and what its notes say, in sentences. It is read the same way whether meetings are saved encrypted or not. Only a meeting the Second Brain has read into its memory is used: confidential meetings, recruiting calls, and a meeting that is not read yet, left out by policy or saved while the memory was paused stay out. Redaction applies. Records of the memory that belong to no meeting are not a source. A company with no meeting shows "No prior Mantu Intelligence history".
