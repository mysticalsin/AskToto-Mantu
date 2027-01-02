# Metis Speechless Wave Design Specification

Date: 2026-12-08
Target bar: Linear speed and Apple Notes calm at locked 120 FPS ProMotion.
Constraints: Zero taglines, zero helper text walls, zero em dashes, strict Coach-only boundary for external major-media intel, zero weakening of SSO or egress guards.

## 1. Universal Command Palette (`Cmd+K` / `Ctrl+K`)

### Purpose
Reach every high-value Metis capability in one keystroke and under 16 ms: prepare for any company, start or stop listening, import meeting audio, capture a voice memo, jump to a recent meeting, switch orb or HUD style, toggle privacy, or trigger the Live Coach preview.

### Explicit State Machine (`src/renderer/src/lib/command-palette.ts`)
- `closed`
- `open`:
  - `mode: 'commands'` with `query: string`, `activeIndex: number`
  - `mode: 'prep'` with `companyQuery: string` (direct inline Company Prep view)
  - `mode: 'coach-demo'` (10-second interactive Live Coach preview)

### Visual Craft
- Centered floating glass surface (`max-w-[540px]`, `rounded-[16px]`, 1px hairline border `var(--color-hair-strong)`, `backdrop-filter: blur(28px) saturate(160%)`).
- Entrance animation: GPU-composited `transform: translateY(-6px) scale(0.985)` to identity over `140 ms cubic-bezier(0.22, 1, 0.36, 1)`. Zero layout thrash. Respects `prefers-reduced-motion`.
- Input row: single 44px search field with OS-adaptive `Esc` keycap pill (`accelLabel`). Typing `prep <Company>` promotes an immediate top command: `Prep brief for <Company>`.
- Result rows: 36px height, crisp 14px icon, plain imperative title (2-4 words), right-aligned OS-adaptive shortcut pill. No multi-line subtitles.

## 2. On-Demand Company Prep Dossier & Headline-First Major Media Ranking (Coach-Only)
- A brief without headlines says "No recent major-media headlines found" only when a news source was asked and answered. With the sources off it says that they are off. When the sources that are on could make no request for this company (for example the SEC source without its contact address), it says "No source could be asked about this company.", also in "Show the brief". A source whose every request went unanswered (no reply, a server error or "too many requests") is named after "Could not reach:" instead, in the panel, the copied text and "Show the brief".

### Purpose
Make Metis's live BBC, Forbes, Financial Times, Reuters, Bloomberg, WSJ, CNBC, Guardian, and TechCrunch customer intelligence immediately usable for any account in ~1.2 seconds, without waiting for a calendar match or digging through Settings.

### Headline-First Ranking (`src/main/features/company-intel/pipeline.ts`)
- Pure function `headlineRelevance(item, companyName)`:
  - `2`: Company name matches directly in `item.title` (word-boundary case-insensitive).
  - `1`: Official Tier A source or profile, or company name matches in `item.snippet`.
  - `0`: Incidental match.
- Ranking order preserves Tier A official disclosures first, then boosts headline-matched Tier B reputable news (`relevance = 2`) ahead of snippet-only mentions (`relevance = 1`), then high-signal events (funding, M&A, earnings, hiring, launch, contract), then newest date, then direct publisher URL over aggregator URL.
- Strict boundary: stays exclusively inside `src/main/features/company-intel/` and `company-intel:*` IPCs. Never leaks into generic Ask.

### Explicit Dossier State Machine (`src/renderer/src/components/CompanyPrepPanel.tsx`)
- `idle` | `loading` | `needs-sources` | `ready` | `empty` | `error`
- When `company-intel:test` returns `kind === 'off'`, shows a single inline button: `Enable major media sources` (turns on `gdelt-news` and `publisher-feeds` and immediately re-runs the lookup).
- Ready state displays:
  - Header: company name + source count pill + `Copy brief` + `Pin to scratchpad`.
  - Verified headlines list: concise bullet + clickable outlet/date pill (`BBC · 2026-12-08`) opening the real article URL via `safeHref`.
  - Deterministic conversation openers (up to 3 sharp opening lines derived directly from the top verified headlines, zero extra LLM wait).
  - Local Brain history matches (recent past meetings mentioning that company, clickable to open Review).

## 3. Sub-Second Live Coach Reflex, CueCard Actions & 10-Second Interactive Preview

### Local Reflex Classifier (`src/shared/live-coach/reflex.ts`)
- Pure function `detectLiveReflex(lines, sinceIndex)` running in under 1 ms on every final `them` line.
- Recognizes 5 high-stakes buyer moments: `pricing`, `competitor`, `security`, `timeline`, `question` (EN + FR).
- Renders immediately in `LiveCoachPanel` as a subtle glass shimmer pill (`Pricing pushback detected`) while the model call runs, eliminating dead silence.
- Urgent signal pacing: when `hasUrgentSignal` fires on a new final `them` line, `use-live-coach.ts` triggers immediately after a `1500 ms` safety floor (`URGENT_GAP_FLOOR_MS`) instead of waiting for the `5000 ms` floor plus `1000 ms` polling tick. Routine cues keep the calm `5000 ms` floor.

### CueCard Craft (`src/renderer/src/components/live-coach/CueCard.tsx`)
- Preserves existing tone accents (`urgent` / `caution` / `context`), citation pill, Copy button, hairline countdown, and `Enter`/`Esc` keyboard flow.
- Adds two compact icon-pill actions when wired by host:
  - `Pin`: appends the cue cleanly to the persistent Scratchpad with 1.5s `Pinned` feedback.
  - `Deeper`: sends the cue context into the Ask drawer for a 3-bullet breakdown without closing the call.

### 10-Second Live Coach Interactive Preview (`src/shared/live-coach/simulator.ts`)
- Reachable from `Cmd+K` (`Try Live Coach`) and the idle Coach card.
- Walks through a realistic 3-beat enterprise call scenario (pricing objection reflex -> urgent `CueCard` with live interactive Copy/Pin/Done/Esc -> verified media context cue) so first-time users experience the complete Coach loop in 10 seconds without needing an active Zoom call.

## 4. Kinetic 120 FPS Live Dictation Polish (`src/renderer/src/dictation-hud/`)

### Pure Token Diff (`diffFormattedTokens` in `hud-model.ts`)
- Compares previous and next preview strings word-by-word.
- Marks newly appended words as `entered` and tokens reformatted by ITN (numbers, currency symbols, percentages, dates, times, punctuation upgrades) as `snapped`.
- `main.ts` renders spans using GPU-composited animations (`hud-word-enter`: 120 ms opacity + 3px translateY; `hud-itn-snap`: 360 ms soft accent luminance sweep). Reduced motion disables transforms cleanly.

## 5. Whisper-Quiet Settings Consolidation

### Principle
Everyday controls stay visible at top altitude; power and developer integrations (`Local AI Tools (MCP)`, `Webhooks & voice routes`, `Phone Companion`) live inside a single collapsible `ExpandableSection` titled `Power & integrations` (collapsed by default unless matched by Settings search). All existing `settings-tabs.ts` search keywords remain intact so deep links and search never regress.
