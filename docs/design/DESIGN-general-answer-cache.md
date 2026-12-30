# DESIGN: General Question Answer Cache (Zero-Token Instant Reuse)

**Date:** 2026-12-07
**Goal:** Answer repeated general-knowledge questions in Métis without calling the LLM (`0` input tokens, `0` output tokens, `$0.00` spend, `<5ms` TTFT), while preserving strict privacy, freshness, context grounding, and zero regressions across existing tests and architecture gates.

---

## 1. Core Principles & Safety Boundaries

1. **General Questions Only (Fail-Closed Eligibility):**
   A request is eligible for cache lookup or storage ONLY when EVERY check passes:
   - Setting `generalAnswerCache` is enabled (`true` by default).
   - `req.mode === 'answer'` (never `vision`, `suggest`, `summary`, `recap`).
   - `!req.bypassCache` (Retry / "Ask fresh" always hits the live LLM and refreshes the cached answer).
   - `!req.depth` (never `'deeper'`), `req.kind !== 'factcheck'`, `!req.agentOverride`, `!req.providerOverride`.
   - Outside a live meeting (`!listeningActive`) and standalone (`req.history.length === 0`, so multi-turn follow-ups like `"make it shorter"` never collide).
   - Zero private/live context: no attachments, no image/visionEvidence, no `screenContext` / `wantsScreenContext`, no `transcript`, no `context`, no `brainContext` hit, and no `researchContext` hit.
   - Active conversation mode is `'general'` with no custom `systemPrompt`, no custom `modePrompts['general']`, and no `contextDocs['general']` (so tailored personas or custom reference docs are never bypassed).
   - Prompt length between `6` and `360` characters (excludes trivial greetings and pasted documents/code dumps).
   - **Time-sensitive exclusion:** rejects volatile queries (`today`, `now`, `currently`, `latest`, `yesterday`, `tomorrow`, `weather`, `stock price`, `exchange rate`, `news`, `current time`, `what date`, `who won`, `live score`).
   - **Personal / deictic exclusion:** rejects personal or screen/file-relative prompts (`my `, `our `, `this screen`, `this slide`, `this email`, `this meeting`, `my calendar`, `my inbox`, `my notes`, `summarize this`, `translate this`, `fix this`, `rewrite this`, `explain this`, `attached`, `clipboard`, `transcript`).
   - **PII / secret guard:** rejects prompts containing email addresses, phone numbers, URLs with query/auth, IP addresses, API keys/tokens (`sk-`, `ghp_`, `Bearer`, `eyJ`), or long numeric IDs (`>= 6` digits).
2. **Response Quality Guard (Write-Time):**
   Only completed (`completion.status !== 'incomplete'`), non-empty answers (`12..16_000` chars) with zero refusal/error phrases (`cannot access`, `couldn't reach`, `error`, `as an ai`) and zero attached screen/brain/research context are written to cache.
3. **Zero-Content Privacy Preserved:**
   - Stored strictly on-device, encrypted at rest via `createSealedScopedStore` (`<userData>/general-answer-cache/<partition>.bin`), bound to `{ partitionId, ownerKey, tenantKey }`.
   - Registered in `DATA_STORES` (`general-answer-cache`, `phase: 4`, `erase: 'delete'`), `erasers.ts`, and `persisted-store-names.ts` so owner erasure and account switch wipe both disk and memory cleanly.
   - Operator telemetry reports **zero message content** (only `cacheStatus: 'hit'`, `inputTokens: 0`, `outputTokens: 0`, `cacheRead: savedTokens`, `provider: 'local'`, `model: 'general-answer-cache'`, `ttftMs`, and closed-taxonomy `questionType`).

---

## 2. Two-Stage Canonical + Entity-Locked Matching

1. **Scope Key:** `{ v: 1, outputLanguage, askCaveman }` so changing output language or `/caveman` register never serves mismatched style/language.
2. **Stage A (O(1) Exact Canonical Key):**
   - NFKC normalize, lowercase, strip conversational wrappers (`hey metis`, `hi metis`, `please`, `can you`, `could you`, `tell me`, `quick question`), expand common contractions (`what's` -> `what is`, `don't` -> `do not`), strip punctuation, collapse whitespace.
3. **Stage B (High-Precision Entity-Locked Match):**
   - Allows natural paraphrases of the same general question (e.g., `"What is the difference between CAPEX and OPEX?"` <-> `"Explain difference between CAPEX and OPEX"`).
   - **Hard Lock:** Extracts numbers (`\d+(?:\.\d+)?`), quoted literals, and distinctive content terms. Requires:
     - `>= 3` content tokens (short queries require Stage A exact match),
     - `100%` exact set equality on all numbers and quoted literals (so `"2+2"` never matches `"2+3"`, `"HTTP 401"` never matches `"HTTP 403"`),
     - Stopword-filtered content-token Jaccard similarity `>= 0.85` AND `100%` of the query's proper/acronym tokens present in the cached entry (so `"capital of France"` never matches `"capital of Germany"`).

---

## 3. Lifecycle, Bounds & Token Accounting

- **Hot In-Memory Map + Debounced Sealed Persistence:** Lazy-loads current partition's sealed `.bin` once on first eligible ask; writes asynchronously with atomic rename so typing and startup never block.
- **Bounds:** `MAX_ENTRIES = 300`, `MAX_BYTES = 2 MiB`, `TTL_MS = 30 days`. LRU eviction drops coldest entries first.
- **Token Savings Accounting:** Each entry records the original LLM call's `inputTokens + outputTokens` (falling back to deterministic `ceil(chars / 4)` when the provider omits usage). Every hit increments `hits` and `estimatedTokensSaved`.

---

## 4. Seamless UX & Zero-Breakage Integration

- **Main Process (`src/main/index.ts`):**
  - Lookup runs inside `IPC.askStart` AFTER `brain.set(...)` and screen-grounding checks, ONLY when no brain/research/screen context was attached.
  - On hit: delivers via `turn.send(IPC.streamMeta, { id, provider, tier: 'base', cached: true, savedTokens })`, `askTiming.firstVisible(id)`, `turn.send(IPC.streamDelta, { id, text })`, `turn.send(IPC.streamDone, { id, inputTokens: 0, outputTokens: 0, cacheRead: savedTokens, cacheStatus: 'hit' })`, logs `auditLog('ask.cache.hit', ...)`, and records zero-content Operator telemetry.
  - On miss: accumulates visible streamed text (only when `cacheCandidate` is non-null, capped at `16_000` chars) and writes to cache inside `onDone` once `gotToken && completion?.status !== 'incomplete'`.
- **Renderer (`state.ts`, `Answer.tsx`, `Settings.tsx`):**
  - `retry()` sets `bypassCache: true` so clicking **Ask fresh** / **Retry** always bypasses cache and updates the cached answer with the fresh LLM response.
  - `Answer.tsx` shows a quiet, clear attribution line on cached answers (`Cached · 0 tokens`) plus a 1-click **Ask fresh** action.
  - `Settings` exposes the `General answer cache` toggle (default `true`), live stats (`X cached · ~Y tokens saved`), and a **Clear cache** button (`IPC.answerCacheStats` / `IPC.answerCacheClear`).

---

## 5. Version 2 (2026-12-23): nothing asked twice, nothing wrong served

This section replaces the matching, placement and footer rules above where they differ.

**Order of one ask.** Saved answer first, before the second brain and the screen are read. A general answer is served
there only while the signed-in owner and the brain revision are those it was written under. After a change the brain
is read first and the answer is served only if the brain still has nothing. That read is capped at 1.5 s for a CLI
provider and 10 s for any other: the first read after a launch or a changed meeting opens every saved meeting.

**What is never served.** Another word order, question word or language; a changing fact (roles, prices, counts,
versions, law, weather, anything "today", "last" or "so far"); the same words with a unit written in another case; words that point at something outside the question; a named
person in a general answer; an answer from a lower step than the question asks for; an on-device answer while a
better model is ready; anything while a grant, a snapshot or a remembered preference would join the question.

**Answers built on meetings.** Saved with their sources. Served only while the brain revision, the meetings folders,
every source file and every record are unchanged and no source is confidential. Deleting a meeting by any route, or marking
one confidential, removes them from disk; "Delete all my data" removes every saved answer. They are never written where meetings are read, so they cannot become evidence.

**The control** (existing answer footer style, one quiet line): `● Saved answer from 12 Nov  [Ask again]`.
Ask again removes the saved answer, asks the model and saves the fresh one.
When the meeting notes took too long: `● Answered by X · without your meeting notes, which took too long`.
With a Dust agent the second part goes away again when the notes join before the question is sent.
