# Mantu Intelligence

Date: 2026-09-06
Owner: Devon · Ultron stamp
Status: **FRAME** — DESIGN before UI. READY TO MERGE no. No pack. Off Aria.
Tip baseline: AskToto-Mantu `5c26241` (F CF browser-connect PASS). Do not regress overlay/Settings CF.

Name is **Mantu Intelligence** only. Never "Mountain Intelligence".

**2.0 scope note.** This FRAME's four outcomes are the first shipped increment of the kit's larger
governed-knowledge contract in MASTER section 17 (provenance states, authority hierarchy,
`knowledge.*` Dust MCP tools) — not a complete design for that contract. M2-0130 (TASK-040, "Rework
Mantu Intelligence into an evidence-first workspace") owns the fuller workspace design; M2-0128
(TASK-038, "Deploy and connect the Dust knowledge read tools over remote MCP") owns the
`knowledge.*` Dust MCP tools within that contract.

## Outcome (Owner locks)

1. **Setup connects an existing brain.** Onboarding / first-run **scans OneDrive** for an existing second brain / LLM wiki (the owner vault patterns under configured cloud Documents folder, plus any already-configured Métis meetings root). User picks the match (or confirms the best hit). Métis **connects** that folder as the Mantu Intelligence brain — not a blank local-only store by default when a brain already exists.
2. **Meetings enrich that brain.** Every saved meeting (Listen / import) writes into the connected brain. Enrichment is durable markdown/wiki pages + structured `.brain/` extracts (people, accounts, deals, coaching, Today) — same pass family as Update Intelligence (`docs/design/INTELLIGENCE-UPDATE.md`).
3. **Concrete cross-meeting wiki connections.** The dashboard shows **named, clickable links between meetings** (shared people, accounts, deals, topics, follow-ups) drawn from the wiki/graph — not a vague "embeddings" or similarity-cloud UI. Example row: "Acme renewal" links Meeting A ↔ Meeting B via account Acme + open deal.
4. **Concrete dashboards.** Today, People, Accounts, Deals, Coaching, Relationships, Connections — each shows real rows from the connected brain or a loud empty state with a clear next action (Update Intelligence / save a meeting / reconnect OneDrive). No empty shell cards that look populated.

## What already exists (reuse, do not rewrite)

- `BrainView.tsx` already brands **Mantu Intelligence** and hosts Update Intelligence.
- Index cadence + click contract: `docs/design/INTELLIGENCE-UPDATE.md` (06:00 / 12:00 / 18:00 local time, catch-up, fail-loud).
- Wiki / graphify routing already prefers the plaintext `wiki/` mirror when `publishBrainPages` is on (`graphifySourceDir`).
- Onboarding demo already titles recap **Mantu Intelligence**.
- The Relationships page places its dots from a plain circle, five steps at a time, so the window answers in between. The graph library's own starting layout stays off: it is worked out in one go.
- Intelligence Vite app under `intelligence/` is the full dashboard shell — must be filled with live data from the connected brain, never demo fixtures in production.

## Gaps this FRAME closes

| Gap | Ship |
|---|---|
| OneDrive scan + connect at setup | New setup step (or Settings → Brain path): scan known OneDrive roots for second-brain / LLM wiki markers; connect path into settings; prove on Mac |
| Cross-meeting Connections surface | Dashboard section + wiki page links with concrete edges (person/account/deal/topic), click opens both meetings |
| Empty shells | Every dashboard pane wired to `.brain` / wiki or fail-loud empty |
| Naming | All user-facing copy = Mantu Intelligence |

## Non-goals

- No pack / EXE / DMG / Native / Latest.
- No Aria / Polo / Operator densify.
- No auto-send to CRM, Outlook, MCP, Dust publish without explicit consent (existing publishBrainPages consent stays).
- No embedding-visualization as the primary Connections UI.
- No overlay Hide/Island/Bar geometry changes; no CF OAuth regression.

## QUALITY hats

| Hat | Ships only if | Rejects |
|---|---|---|
| Product | Setup finds and connects an existing OneDrive brain in one friendly path | Requiring manual path paste as the only happy path when OneDrive brain exists |
| Craft | Connections are readable sentences/rows with destinations | Embedding clouds, unlabeled scores, purple-hero empty cards |
| Trust | Scan/connect/update only on explicit click or consented setup step | Silent rewrite of meetings root; silent Dust publish |
| Scope | Intelligence + setup/Settings Brain only | Overlay chrome, Operator Worker, pack |
| Evidence | Mac show: scan → connect → meeting enrich → Connections row with two real meetings | Screenshot of empty shells |

## Acceptance (Ultron stamp)

1. DESIGN this file ACK by Ultron (this FRAME).
2. Mac: setup/scan lists at least the owner's existing brain (or configured OneDrive brain) and Connect sticks across relaunch.
3. After two meetings sharing a person or account, Connections shows a concrete link both directions.
4. Update Intelligence / 3x daily cadence still honors INTELLIGENCE-UPDATE.md.
5. No Worker URL paste regression on CF Settings (F stays PASS).

## Implementation order (after Ultron ACK FRAME)

1. Land this DESIGN on `fix/settings-orb-stability-20260905` (docs-only commit).
2. OneDrive scan + connect (main + setup/Settings) with tests.
3. Connections surface + wiki edge extraction; dashboard empty-shell purge.
4. Mac show packet + Ultron walk. READY TO MERGE no. No pack.

## Dismissed field suggestions (FRI-02)

A reviewer can dismiss a suggested field value on the dashboard. The decision is kept; the meeting content is not.

- A field stores `dismissed`, a list of salted fingerprints (`fp1:` plus 24 hex characters of an HMAC of the value key),
  never the values. The salt is the erasure suppression list's salt (`.brain/forgotten.json`). The journal entry carries
  the fingerprint too. The host derives `suppressed` (the current value is dismissed) and a `dismissed` flag on history
  entries, so readers that cannot fingerprint stay correct.
- State is derived from the set of sightings and the set of dismissals, never from arrival order: a rebuild plus replay
  equals the live state.
- A suppression list that exists but cannot be read is never replaced. A dismissal is then refused, replay warns, and
  stored state is not re-derived, so nothing is written back as pending.
- A field dropped by a retraction (its only sighting's meeting is removed) loses its dismissed list. If the same value
  comes back from a new meeting it is pending in the live state but dismissed again after a rebuild, because the journal
  entry survives. The difference is content free and the reviewer can dismiss it again.
- Accepted risk: a fingerprint of a low-entropy value (a stage, a sector, a band, a round amount) can be checked against
  a dictionary by anyone who holds the store and so also holds the salt. This is the same exposure the suppression
  hashes already carry.

## Reorganize, Restore and Share

- They work in the meetings folder in force, the default one included. Restore with nothing reorganized says Organized.
- The pages inside `.brain` are Métis's own. What a person types into one is lost when its record changes.
- Every delete, confidential mark and forgotten person removes the dated copy Reorganize made. While a Reorganize is
  unfinished its copy stays and the removal is not reported complete. Restore then moves the files back without a copy.
- Share with no page for the record says: "There is no page for this record yet. While Publish meeting intelligence is
  on, Reorganize in Settings, Intelligence writes it." It does not ask to turn on a switch that company policy may lock.

## Related

- `docs/design/INTELLIGENCE-UPDATE.md`
- `docs/design/BRAIN-CONNECTORS.md` (CRM connectors — out of scope except not breaking)
- `docs/design/IMPORT-MEETINGS.md`

## Meetings view: the call type chip

The chip shows the call type and where it came from in one line, both whole. It takes the width it needs; in a narrow
window the row wraps and the word is not cut.
