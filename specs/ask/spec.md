# Ask

**Area id**: `ASK` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/llm/`, `src/shared/providers.ts`, `src/shared/routing.ts`,
`src/shared/ask-routing.ts`, `src/shared/caveman-ask.ts`, `src/main/mode-skills.ts`, `skills/` (`modes/*`, `caveman`,
`humanizer`), ask handler in `src/main/index.ts` (`IPC.askStart`), `src/main/features/{conversation,conversations,attachments,artifacts}/`,
renderer `Answer.tsx`, `ModePicker.tsx`, `FailoverChip.tsx`,
`ComposerAttachments.tsx`; `docs/PROVIDER-ROUTING-POLICY.md`, `docs/CLOUDFLARE.md`, `README.md` "Features"
· **UI rules**: `resources/metis/DESIGN.md` (Chrome, Bar sphere, Copy)

## Purpose

Let the user ask an AI a question from the overlay (typed, about the screen, or as a fact-check) and get a streamed,
grounded markdown answer from the provider they chose, with honest failover when that provider cannot answer.

## Who uses it

| Role | Can |
|---|---|
| Signed-in user | Ask, Capture (screen + question), Fact-check, attach files, follow up in a conversation, copy/retry/rate an answer |
| User configuring AI (Settings) | Paste provider keys, pick provider and per-tier models, set thinking mode, routing mode, failover order, mode, answer style |
| Organisation admin (managed config) | Restrict providers to an allowlist; set a model policy that narrows Ask providers |

## Requirements

**Ask, Capture, Fact-check**

- **ASK-FR-1**: The system MUST stream the answer to a typed question into the answer card as markdown, with Copy,
  Retry and a rating on a finished answer, and name the answering provider only once the answer is finished.
- **ASK-FR-2**: Capture MUST send a screenshot plus the question to a vision-capable route; when the chosen provider
  cannot read images the error MUST name an allowed vision provider to switch to, or say the organisation allows none.
- **ASK-FR-3**: While Private View is on, or after screen access was withdrawn, the system MUST refuse any ask carrying
  a screenshot (including a Retry of an older one), audit the block, and tell the user why.
- **ASK-FR-4**: Fact-check MUST return a verdict (`TRUE`, `FALSE`, `MISLEADING`, `UNVERIFIABLE`) shown as a chip above
  the reasoning, and MUST NOT receive past-meeting (brain) context or the locked answer-style skills.
- **ASK-FR-5**: Default global shortcuts MUST be `CommandOrControl+Shift+Return` (Ask), `+S` (Capture) and `+F`
  (Fact-check): `⌘` on macOS, `Ctrl` on Windows.
- **ASK-FR-6**: An answer card for a failed ask MUST show one plain sentence and at most one action (Retry or Open
  Settings), keep the raw provider message behind Details, and keep any partial answer copyable above the card.

**Providers and keys**

- **ASK-FR-7**: The system MUST offer exactly the 18 providers in `PROVIDERS`: `anthropic`, `openai`, `nvidia`,
  `deepseek`, `qwen`, `minimax`, `kimi`, `openrouter`, `groq`, `mistral`, `grok`, `dust`, `claude-cli`, `codex-cli`,
  `gemini`, `cloudflare`, `local`, `custom`; the default provider is `cloudflare`.
- **ASK-FR-8**: Pasting a key MUST auto-select its provider only for an unambiguous prefix (`sk-ant-`, `nvapi-`, `eyJ`,
  `sk-kimi-`, `sk-or-`, `gsk_`, `xai-`, `AIza`); a bare `sk-` key MUST leave the selection unchanged.
- **ASK-FR-9**: Keys MUST be stored encrypted at rest and never sent to the renderer (only `hasKeys` booleans).
- **ASK-FR-10**: `custom` and `cloudflare` MUST NOT receive a request until an `https://` endpoint is set (never a
  default vendor URL); Cloudflare uses Workers AI ids in bare `@cf/…` form.
- **ASK-FR-11**: `claude-cli` and `codex-cli` MUST answer through the user's local CLI with no API key; a connected
  CLI is the primary for every user question (last-clicked first, the other next), then Operator-funded providers.
- **ASK-FR-12**: Métis Local (`qwen3.5-0.8b` on device, keyless) MUST be used only when enabled and ready, for its
  in-scope modes (suggest, summary, vision) or as the last-resort answer floor when `localLlm.fallback` is on; a
  screenshot the user pinned to on-device MUST never go to a cloud provider.
- **ASK-FR-13**: Dust MUST answer only when the ask is pinned to Dust; it is never a general-chat or failover target,
  and a request pinned to a Dust agent MUST NOT fail over to another provider.

**Thinking mode and routing**

- **ASK-FR-14**: In thinking mode `auto` every question MUST start on the cheap step. It goes one step up only when the
  person asks for depth, or when the cheap model hands it over (the marker of `shared/step-up-signal.ts`, or an empty or
  declined answer), at most once per ask, in the same answer, and the marker is never shown, cached or logged. There is
  no hand-over under `never`, for live suggestions, recap, fixed actions, fact-check, on-device-only, a policy or
  operator pinned model, or a provider with no different step-up model. `always` → deep, `never` → base; fact-check →
  think (base under `never`). The automatic recap after a meeting goes to think in `auto`: the cheapest model dropped
  names in French when measured. Injected `"""…"""` context never counts as a wish for depth.
- **ASK-FR-15**: Interactive Ask MUST take each step's model from `shared/providers.ts` (`resolveModelTier` and
  `applyInteractiveGuardrail`); no step a person waits on reaches an Opus-class model.
- **ASK-FR-16**: Failover MUST walk the user's `providerFallbackOrder` as it stands, then the unlisted configured
  providers, cheapest first. Without such an order it MUST take a connected CLI, then a provider the organisation pays
  for, then the cheapest ready provider, free-tier providers ahead (CLI providers first under
  `providerPriority: 'cli'`). An order that names only providers that are not set up or not allowed counts as none.
  Unconfigured or cooling-down providers are skipped, and a provider near its rate limit is skipped when `budgetPreempt`
  is on. `preferFreeOnExhaustion` is still read and changes nothing.
- **ASK-FR-17**: An ask MUST use one provider chain. It MUST NOT start a second provider in parallel. Failover
  (ASK-FR-16) still walks the next provider after the current one fails or returns nothing.
- **ASK-FR-18**: After a failover the overlay MUST show a one-shot dismissible chip "Switched from X to Y" (with
  "(quota)" for exhaustion); an exhausted provider's error MUST name the limit (and reset time when stated).

**Modes, answer style, context**

- **ASK-FR-19**: Each built-in mode (`general`, `meeting`, `sales`, `cold-call`, `interview`, `recruiting`,
  `negotiation`, `presentation`, `support`) MUST append its locked skill plus the humanizer; custom modes get the
  humanizer only. A skill whose hash, id, version or `locked` header does not match the lock MUST NOT load. The mode is
  changed only in Settings; the overlay shows it read-only.
- **ASK-FR-20**: Typed and vision Ask MUST use the caveman answer register at `full` by default; `/caveman
  lite|full|ultra|wenyan-*|off`, "stop caveman" and "normal mode" at the start of a question MUST switch and persist it
  and be stripped from the question; suggest, recap, summary and fact-check never use it.
- **ASK-FR-21**: Outside a live meeting a plain question MUST start with no prior Q&A (and a fresh Dust conversation)
  unless `askFollowUpMemory` is on, and even then the memory expires after idle; during Listen continuity is kept.
- **ASK-FR-22**: Attachments (paperclip, drop or paste of files) MUST be held in main bound to one conversation and
  session, at most 10 files, 25 MiB each, 50 MiB per turn and one image per turn (none if the turn has a screenshot);
  executables, fake images, symlinks, protected locations and anything while signed out MUST be refused with a reason.
- **ASK-FR-23**: Conversations MUST persist encrypted per owner (up to 300 conversations, 2,000 turns each) with a
  per-conversation draft kept 7 days; appending to a thread whose assistant, meeting or remote is gone MUST start a
  linked successor and keep the old thread readable.
- **ASK-FR-24**: An artifact (file an answer produced) MUST open, reveal, preview, copy or drag only while its bytes
  still match the recorded digest, and only for the owner that registered it.
- **ASK-FR-25**: Background jobs (memory extraction, live translation, live coach, company intel, prep dossier) MUST
  never call Dust, because every Dust call creates a conversation the user sees and the API cannot hide or delete it.
  Only the meeting's own asks and the user-started imported-recording recap may use Dust. When Dust is the only
  configured provider, each background feature MUST report itself unavailable up front (coach `unavailable`,
  translation `unavailable`, company intel shows plain headlines, prep skips model refinement, memory extraction
  reports no configured provider) instead of failing at call time. An organisation whose only allowed provider is
  Dust therefore gets no memory extraction. Starting a meeting MUST NOT create a Dust conversation: the first Dust
  ask of the meeting creates it.
- **ASK-FR-26**: Every ask mode, including live suggestions, fact-check and screen asks, MUST consult the owner's second
  brain (`.brain`, including Mantu Intelligence people, account and deal records) and attach what matches as quoted
  data. A live suggestion MUST cap the lookup wait at 200 ms (measured from the start of the
  lookup, on every provider) and the budget at 4000 chars; re-proving an already-found slice at send time or on a
  provider retry adds at most 50 ms. On a cap the suggestion goes out without brain context, and only one suggest lookup
  runs at a time (the next one is skipped while a late one is still running). Recap and summary are not asks and keep
  their own transcript path.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| ASK-AC-1 | Thinking mode `auto` | a live suggestion is routed | tier is base | test `resources/metis/src/shared/routing.test.ts` |
| ASK-AC-2 | Thinking mode `auto` | a hard question is asked | it starts on base and the cheap model hands it over once; a wish for depth starts on think | tests `resources/metis/src/shared/routing.test.ts`, `resources/metis/src/main/ask-step-up.live.test.ts` |
| ASK-AC-3 | Any thinking mode but `never` | a fact-check is routed | tier is think | test `resources/metis/src/shared/routing.test.ts` |
| ASK-AC-4 | A key starting `sk-ant-` | it is pasted | provider becomes `anthropic`; a bare `sk-` key detects nothing | test `resources/metis/src/shared/providers.test.ts` |
| ASK-AC-5 | Provider `claude-cli` | any tier is resolved for interactive Ask | model is `sonnet` | test `resources/metis/src/shared/providers.test.ts` |
| ASK-AC-6 | `custom` or `cloudflare` with no endpoint set | its base URL is resolved | it is empty, never another provider's URL | test `resources/metis/src/shared/providers.test.ts` |
| ASK-AC-7 | Both CLIs connected, Codex last clicked | a question is routed | `codex-cli` is tried first, `claude-cli` after its quota/rate limit | test `resources/metis/src/shared/ask-routing.test.ts` |
| ASK-AC-8 | Dust connected, ask not pinned to Dust | the route is chosen | Dust is never the general-chat route | test `resources/metis/src/shared/ask-routing.test.ts` |
| ASK-AC-9 | Ask pinned to a Dust agent | Dust cannot answer | no cross-provider failover happens | test `resources/metis/src/main/llm/local-routing.test.ts` |
| ASK-AC-10 | A user failover chain is set | failover is needed | the chain is walked first, unlisted providers after it | test `resources/metis/src/main/provider-fallback-order.contract.test.ts` |
| ASK-AC-11 | No order of the user's own | failover is picked | a connected CLI, then a provider the organisation pays for, then a free-tier provider | test `resources/metis/src/main/llm/failover-order.test.ts` |
| ASK-AC-12 | Any ask | one chain | no second provider starts | `hedging-intervention-removal.contract.test.ts` |
| ASK-AC-13 | Private View on | an ask carrying a screenshot arrives | it is refused, audited, and the user told why | test `resources/metis/src/main/screen-ask-replay.contract.test.ts` |
| ASK-AC-14 | Default settings | a typed question is asked | the locked caveman block at `full` is in the prompt; after "stop caveman" it is not | test `resources/metis/src/main/caveman-ask.contract.test.ts` |
| ASK-AC-15 | Any setting | a fact-check is composed | no caveman or live-playbook skill is included | test `resources/metis/src/main/caveman-ask.contract.test.ts` |
| ASK-AC-16 | A mode skill file altered on disk | the mode is loaded | load fails on hash mismatch and no body is returned | test `resources/metis/src/main/mode-skills.test.ts` |
| ASK-AC-17 | Default settings, not listening | a second plain question is asked | prior Q&A is not carried | test `resources/metis/src/main/ask-freshness.contract.test.ts` |
| ASK-AC-18 | Two images dropped on the composer | they are attached | one is kept, the other refused `too-many-images` | test `resources/metis/src/main/features/attachments/service.test.ts` |
| ASK-AC-19 | An ask failed with a key error | the error card shows | one sentence and only "Open Settings", raw text behind Details | test `resources/metis/src/renderer/src/components/Answer.test.tsx` |
| ASK-AC-20 | A failover happened this session | the user taps the chip | it reads "Switched from X to Y" and is dismissed for good | by hand |
| ASK-AC-21 | Dust is configured, with a key | a meeting ends and memory extraction, translation, coach, company intel or prep run | no Dust call is made and no new Dust conversation appears; an imported recording's recap still uses Dust | `src/main/import-recap-transcript-completion.test.ts`, `src/main/brain/ingest-audit-fixes.test.ts` |
| ASK-AC-23 | Dust is configured | a meeting starts and nobody asks anything | no Dust conversation is created; the first Dust ask creates it, and concurrent first asks in one mode share it | `src/main/llm/dust.cancel-gate.test.ts` |
| ASK-AC-22 | Dust is the only configured provider | the live coach or live translation is asked to run | each reports `unavailable` and sends nothing | `src/main/features/live-coach/coach-call.test.ts`, `src/main/features/translation/translation-call.test.ts` |
| ASK-AC-24 | Any ask mode (answer, fact-check, vision, live suggest) | the ask starts | the brain is consulted; recap and summary do not consult it | test `resources/metis/src/main/brain/ask-brain-policy.test.ts` |
| ASK-AC-25 | A live suggestion, fact-check or screen ask with brain context | the user text is built | the quoted brain block sits after the transcript (suggest) or before the question (others), before the instruction; with no context the text is byte-identical to before | test `resources/metis/src/main/llm/shared.test.ts` |
| ASK-AC-26 | The brain lookup is slow | a live suggestion is dispatched | the lookup waits at most 200 ms (re-proving a found slice adds at most 50 ms), then it sends without brain context; a second suggest skips the lookup while the first still runs | test `resources/metis/src/main/brain/context-dispatch.cli-wait.test.ts` |
| ASK-AC-27 | Any fact-check | its prompt is composed | it says past-meeting knowledge may confirm or contradict a claim but is not proof unless quoted | test `resources/metis/src/shared/quick-actions.test.ts` |

## Out of scope

- Live transcript and auto-answers during a meeting (`LISTEN`).
- Connector research tools, MCP and confirm cards before actions (`CONNECTORS`).
- Recap generation and the brain index itself (meetings / brain areas); Ask only reads brain context.
- Voice continuous conversation session lifecycle (`src/main/features/conversation/`) beyond Ask turns (`LISTEN`).

## Open questions

- **Decided 2026-11-12**: attachment and conversation bounds are final; the PROPOSED tags in code go.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-12-17 | ASK-FR-26: every ask mode consults the second brain; live suggest capped at 200 ms / 4000 chars | none |
