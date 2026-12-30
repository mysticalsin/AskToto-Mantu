# API Key Auto-Detection, Live Model Picker, and Why Métis

Status: Implemented

## Goals

1. **Settings -> AI & Connections**: Remove the legacy `"Experience: more models"` expandable drawer, its `"Model provider"` tile grid, and the redundant standalone Anthropic summary card so every API key provider lives in one unified **API keys** section (`ApiKeyOne.tsx`).
2. **Smart API Key Detection + Live Model Discovery**: Automatically detect which provider a pasted API key belongs to (both instant prefix classification and live backend probing for ambiguous `sk-` keys), discover live chat-capable models for that provider, and let the user pick their preferred model directly inside the card.
3. **Settings -> About -> Why "Métis"**: Present the Greek mythology origin story of Métis (Μῆτις) with clear visual hierarchy (`Μῆτις · Greek Mythology` badge under `<MetisMark size={76} />` inside a centered card) while preserving `WHY_METIS_COPY` and all `about-why-metis.contract.test.ts` invariants verbatim.

## Single-Input API Key Auto-Detect Flow

1. **Input**: One password-masked field (`Paste any API key`) inside `ApiKeyOne.tsx`. The stored secret is never placed back in the input.
2. **Instant Prefix Classification (`classifyApiKey`)**:
   - Empty or malformed input -> inline error (`Paste a full API key.`), zero network calls.
   - Blocked by org `allowedProviders` -> inline error (`That provider is restricted by your organization.`), zero network calls.
   - Unique prefix (`sk-ant-`, `sk-proj-`, `sk-admin-`, `sk-svcacct-`, `sk-or-`, `sk-kimi-`, `nvapi-`, `gsk_`, `xai-`, `AIza...`, MiniMax JWT) -> shows instant detected provider badge, runs `testKey(provider, secret)` (which verifies and best-effort fetches live models), saves on success, activates the provider (if not locked/blocked), and refreshes the card's model picker.
   - Ambiguous shared shape (bare `sk-...` or unprefixed token):
     - Calls `window.toto.detectApiKey(secret)` (`IPC.detectApiKey` -> `'settings:detect-api-key'`).
     - Shows an inline `Auto-detecting provider…` status with `<InlineOrb kind="loading" />` (never CSS `animate-*` classes).
     - Main probes auto-probable candidates (`['openai', 'deepseek', 'qwen', 'mistral']` intersected with allowed `candidates`) in parallel with a 4s per-probe timeout, aborting remaining probes on the first verified match.
     - Never probes `custom` without a base URL, never probes `cloudflare`, and never probes providers excluded by `getAllowedProviders()`.
     - On match: returns `{ ok: true, provider, models, defaultModel }`, saves the key, activates the provider (unless locked), clears the input, and opens the provider card with its live model picker ready.
     - On no match: returns `{ ok: false, error, candidates }` so the user sees the clear fallback pills (`Which provider is this key for?`) for manual selection (including `dust`, `cloudflare`, `custom`).
     - When `window.toto.detectApiKey` is absent (for older unit tests), falls back directly to the manual choice pills.

## The person's own endpoint (Custom)

- The line under the title says that a key without a known owner is tried with OpenAI, DeepSeek and Mistral. It names the
  providers of `AUTO_PROBE_PROVIDERS` in `src/main/api-key-detect.ts`: change both together.
- A key for Custom is checked against the person's own server, so the address comes first. With none set (or the
  placeholder), choosing Custom shows the address field under the paste box; once the address is saved, the key still in
  the paste box is checked and saved. The field stays when that check fails.
- A saved key is bound to its address: changing the address removes it (main, `settings-set-guards.ts`). The field
  asks first ("Save address and remove key" or "Cancel"; leaving the field saves nothing), and after saving the card
  keeps the address field and asks for the key of the new address. A cleared address asks for no key.
- A short key of an own server (under 20 characters, no known prefix) is not guessed: the card offers Custom, and nothing
  is checked until it is chosen.
- When the card has asked for the key of the own endpoint, or Custom is in use with no key, a key with no known
  prefix is not auto-detected: the card offers the choices, and nothing is sent until one is chosen.

## Live Model Discovery (`src/main/api-key-detect.ts`)

- `fetchProviderModels(provider, secret, baseUrl?, deps?)`:
  - Best-effort with a 4s timeout; never fails key verification if `/models` is unsupported, times out, or returns malformed JSON.
  - Endpoints:
    - OpenAI-compatible providers (`openai`, `openrouter`, `groq`, `grok`, `mistral`, `deepseek`, `qwen`, `nvidia`, `gemini`, `custom`): `GET {baseUrl}/models` with `Authorization: Bearer <secret>` (key stays in headers, never URLs).
    - Anthropic: `GET https://api.anthropic.com/v1/models` with `x-api-key` and `anthropic-version: 2023-06-01`.
    - Gemini: normalizes any `models/` prefix returned by the endpoint.
  - Filters out non-chat model IDs (embeddings, TTS, Whisper, image/video generators, moderation, legacy completions, realtime audio) and rejects control characters or any ID echoing the secret.
  - Merges curated `PROVIDERS[provider].models` first (preserving recommended order) followed by deduplicated live model IDs, capped to keep `<select>` crisp.
  - Falls back cleanly to `PROVIDERS[provider].models` on error or timeout.
- `IPC.testApiKey` also attaches optional `models?: string[]` to `TestKeyResponse` when a live model list is fetched, so both unique-prefix paste and clicking **Test** on a saved card refresh available models.

## Saved Provider Card & Model Picker UI

- Each saved API key renders as a rounded token-styled card (`border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/25` when active, `border-[var(--cl-border)] bg-white/[0.02]` otherwise).
- Header row: `<ProviderMark />`, provider label, masked tail (`•••• xxxx`), status pill (`Works ✓`, `Saved`, `Environment`, or `Not working`), `In use` badge or `Use` button, `Test` button, and guarded two-step `Remove` confirmation.
- Inline model picker:
  - Shown on every saved provider where model choice is enabled (`id !== 'anthropic'` and curated or discovered models exist).
  - Quick recommended model pills (top 3 curated models) plus a full `<select aria-label="${label} model">` containing Default + curated + live-discovered models.
  - For Anthropic, respects `applyInteractiveGuardrail` by displaying the pinned fast/deep tier summary (`Fast: Haiku · Deep: Sonnet`) without overriding the guardrail.
- Collapsible **Thinking & advanced** toggle inside `ApiKeyOne` for the active API provider:
  - Keeps `Base model · fast, cheap` and `Thinking model · hard, coding questions` (`LazyInput` + `onCommit` + `<datalist>`), `CustomEndpointField` for `custom`, and the `Creativity` slider, respecting `modelPolicyLocked` and `managedKeys`.

## Security, Privacy, and Styling Constraints

- Zero raw hex color literals in renderer `.tsx` files (`node scripts/check-color-literals.mjs` exits 0). Uses only CSS custom properties from `tokens.css`.
- Zero runtime dynamic `import()` in `src/main/` (`node scripts/check-no-dynamic-import.mjs` exits 0).
- Zero em dashes (U+2014) in user-facing copy.
- `IPC.detectApiKey` enforces `assertMainWindow(e)`, `requireAuth()`, Zod payload validation (`DetectApiKeyPayloadSchema`), `getAllowedProviders()`, HTTPS-only base URL validation, and `scrubKey()` on every error path. Keys are never logged or returned in any IPC reply.
