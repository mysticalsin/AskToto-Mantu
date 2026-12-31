# Métis Provider Routing Policy

**Source of truth in code:** `src/main/llm/local-routing.ts`, ask pipeline in `src/main/index.ts`, resilience settings in `src/shared/ipc.ts`.

## Routing modes (Wave 2)

Routing is always the API. A stored `routingMode` of `local` or `auto` is read as `api` (`src/shared/ipc.ts`). Local AI is removed from the product: the old `localLlm` settings still parse, but every flag reads false.

## Precedence (auto / shared)

1. **Screen privacy** — pixels are read on device and dropped before routing. An empty read
   returns the canned line and does not call a model.
2. **Pinned override** — `providerOverride` / Dust `agentOverride`. Pinned Dust agent → no cross-provider hop (`allowCrossProviderFailover`).
3. **No local model** — Local AI is removed, so no question goes to an on-device model.
4. **CLI primary** — any connected CLI (`claude-cli` / `codex-cli`, last-clicked first) answers every question (`pickWorkingCliPrimary`, `src/shared/ask-routing.ts`). Independent of `providerPriority`, which only orders failover candidates (`'cli'` sorts CLIs first) when `providerFallbackOrder` is empty.
5. **Active provider** — with no CLI, an Operator-funded provider when one is advertised (`nextAskRoute`); else `settings.provider` (kept in sync with the head of `providerFallbackOrder`).
6. **Backup order** — when the first provider cannot answer (`src/main/llm/failover-order.ts`): your `providerFallbackOrder` as you wrote it, then the other ready providers. Providers in it that are not set up or not allowed are left out, and an order with none left counts as none. Without an order of your own: the other connected CLI, then an Operator-funded provider, then free tiers and then the lowest list price. Capped and cooling providers and usage headroom are taken into account. One provider chain per ask: a slow primary is not raced.

## Model per question

Each provider has its models listed cheapest first (`src/shared/model-ladder.ts`). With Thinking mode on Auto (the default), a chat or screen question starts on the cheapest model, unless the person asks for depth. That model can hand the question over by writing `NEEDS_DEEPER`; Métis then asks again one step up, at most once (`src/shared/step-up-signal.ts`, `src/main/llm/ask-step-up.ts`). Live suggestions always use the cheapest model. Recap uses the middle step. "Always think" uses the deep step and "Fast only" the cheapest (`src/shared/routing.ts`).

## UI surfaces

- Settings → **AI → Thinking mode** — Auto, Always think, Fast only
- Settings → **Backups & limits** — fallback order, budget preempt
- Status chip — last failover reason (non-noisy: once per session unless Settings opened)

## Invariants (contract-tested)

- No ask picks an on-device model: every `localLlm` flag reads false.
- Pinned Dust agent never silently hops to OpenAI/Anthropic.
- Transcript save never depends on recap provider success.
