# Automatic Mantu Intelligence and Knowledge Graph Lifecycle

Status: Implemented

## Overview

Mantu Intelligence (`.brain/`) and the Knowledge Graph (`userData/graph/graph.json` and `userData/graph/graph.html`) must build automatically and improve after every saved, imported, or edited meeting, and deleting any meeting must remove it immediately and completely from every graph and derived intelligence store.

## The Settings card after a failed build

When a build fails and an older graph is there, the card keeps its counts and says under the buttons that the last rebuild failed, that the graph shown is the older one, and why. With no older graph the status line says why.

## Key Design Changes

1. **Immediate post-meeting extraction by default**
   - `DEFAULT_SETTINGS.brainConsolidation.enabled` and the `SettingsSchema` default change from `true` to `false` in `src/shared/ipc.ts`.
   - Live saves (`src/main/index.ts`), audio imports (`ImportJobManager`), meeting renames (`IPC.recallRename`), recap edits (`IPC.recallUpdateRecap`), debrief saves (`IPC.debriefSave`), and speaker backfills (`backfillSpeakerNames`) run immediate per-meeting ingest and schedule a Knowledge Graph update instead of deferring to batch slots.
   - Optional batch consolidation remains available when explicitly enabled in Settings.

2. **Skip usage-capped providers and materialize deterministic on-device baseline intelligence**
   - `pickProviderCandidates` (`src/main/brain/ingest.ts`), `pickIntelligencePassCandidates` (`src/main/brain/intelligence-pass-route.ts`), and `pickBackend` (`src/main/graphify.ts`) skip providers with an active `cappedNotice` (usage-cap or quota-exhausted) so capped CLI sessions never waste retries or block working keys.
   - `src/main/brain/deterministic-extraction.ts` provides a pure, zero-LLM `extractMeetingDeterministically` parser plus `ensureDeterministicMeetingGraph` and `syncDeterministicMeetingsIfNoProvider` companions.
   - When LLM extraction cannot run (all providers capped, offline, or unconfigured), the post-ingest lifecycle hook registered in `src/main/index.ts` materializes people, external accounts (excluding own domains from `own-domains.ts`), deals on sales cues, commitments, decisions, objections, and topics into `.brain/entities/`, `.brain/graph.json`, and `wiki/`.
   - Confidentiality and retention gates (`retentionGate`, `confidentialGraphRefusal`) remain strictly enforced; confidential or demo-tagged meetings are never materialized.
   - Explicit `runIntelligenceIndex('click')` and `startBackfill()` contracts remain unchanged so existing no-provider UX copy and retry ledgers are preserved.

3. **Native Knowledge Graph materialization and fast auto-rebuild**
   - `REBUILD_DEBOUNCE_MS` in `src/main/graphify.ts` drops from `20_000` ms to `2_500` ms.
   - `materializeNativeGraphFromBrain` and `syncGraphFromBrain` build `userData/graph/graph.json` and a self-contained offline interactive HTML5 canvas `userData/graph/graph.html` directly from `.brain/graph.json` and meeting extraction topics whenever external `graphify` is unavailable or stale.
   - Open renderer windows receive `notifySettingsChanged()` once post-ingest synchronization finishes.

4. **Deterministic, complete deletion across every graph**
   - `pruneGraphData` and `pruneDeletedMeetingFromGraph` (`src/main/graphify.ts`) bump `graphPurgeGeneration`, remove `graphify-out/` (clearing any plaintext filename manifest), strip the deleted meeting node (`meeting:<slug>`), any node or link matching the deleted meeting's `source_file` basename, and all concept/entity/sector nodes no longer reachable from any surviving meeting document, then regenerate `graph.html` (or purge both files if zero nodes remain).
   - `deleteMeeting`, `deleteMeetingAtPath`, `deleteMeetingAndRetract` (`src/main/recall.ts`), `IPC.recallDelete`, and `IPC.recallSetConfidential` (`src/main/ipc/recall-ipc.ts`) all retract `.brain/` (including `.brain/graph.json`), remove the wiki card, and run `pruneDeletedMeetingFromGraph`, keeping surviving meetings intact while guaranteeing zero residue of deleted meetings.
