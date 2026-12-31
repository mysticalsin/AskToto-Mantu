# Settings Left Sidebar Rail & Focused Sections

Date: 2026-11-30

Status: Implemented. The section list and grouping below are updated by `settings-focus.md` (2026-12-17).

## Problem

Collapsing Settings into five top tabs (`General`, `AI & Connections`, `Speech & Meetings`, `Privacy`, `About`) stacked too many unrelated cards into each panel. Opening `General`, `AI & Connections`, or `Speech & Meetings` required long vertical scrolling to reach everyday controls like Shortcuts, Connections, Meetings, or Coach.

## Design

Inside the existing `880x800` Settings sheet frame (`SETTINGS_SHEET_FRAME_CLASS`), replace the horizontal top tab strip with a fixed-width left sidebar rail beside the scrollable right content pane:

- **Header**: unchanged draggable `h-11` header with brand mark, `Settings` title, managed-org chip, live search input, and close button.
- **Left sidebar rail**: `w-[188px] shrink-0` vertical `role="tablist"` (`aria-orientation="vertical"`) styled with `.cl-sidebar` (`border-r border-[var(--cl-border)]`, `var(--cl-muted-40)`). Compact `py-1.5 px-2.5 text-[12px]` rows show all 11 sections at once (~350px total height inside the ~688px body) with zero vertical or horizontal scrolling.
- **Right content pane**: `flex-1 min-w-0` container holding optional search matches, inline save errors, and the `<main role="tabpanel">` scroller using `SETTINGS_CONTENT_SCROLL_CLASS` (`overflow-y-auto overflow-x-hidden`).
- **Footer**: unchanged `h-14` footer with `Replay onboarding` on the left and `Done` on the right.

## Sections (11)

1. `personalize` (`General`): Appearance (overlay transparency, bar rest chrome, display picker, keep answers open, minimized bar look), Language, Custom instructions.
2. `profile` (`Account`): Member Pass / Operator license card, Microsoft account, About you profile editor, Sign out, Quit.
3. `modes` (`Modes & Coach`): Conversation modes and prompts, Live Métis Coach and sources.
4. `ai` (`AI Models`): API key auto-detect, CLI providers, Dust setup, Cloudflare AI Gateway, Thinking mode, Backups & limits.
5. `connections` (`Connections`): Polo Pre-Sales, Odoo, HubSpot, Spotlight Ref, Pipedream 3,000+ apps, Custom MCP servers, Operator-managed connections (rendered via `<IntelligenceTab section="connections" />`).
6. `intelligence` (`Intelligence`): Brain status & layout, Mantu Intelligence dashboard, Time saved, Meetings & follow-up, Knowledge graph, Brain consolidation, Published wiki (rendered via `<IntelligenceTab section="intelligence" />`).
7. `audio` (`Speech & Audio`): Microphone, Listen to, In meetings speech engine & Whisper device model card, Vocabulary corrections, Voice actions, Dictation, Proactive controls.
8. `meetings` (`Meetings`): Notifications, Microsoft / Outlook calendar & Today's agenda, Meetings & transcripts folder, Team transcripts, Encryption, Launch at login, Danger zone / retention, Export or erase.
9. `shortcuts` (`Shortcuts`): Keyboard shortcuts recorder.
10. `privacy` (`Privacy`): Screen capture, Screen access, Background observation, Meeting audio, Conversation memory, Recording consent, Sensitive data, Permissions, Usage, Organisation reporting.
11. `about` (`About`): Why "Métis", Thanks, Ratings, Updates, Feedback & Support links.

Export or erase: when the export leaves something out, the line says how many and that `manifest.json` in the export
says why. The voice memos are part of the export. Signed out, the erase sheet and its result line name an
organisation's records only when this computer reports to one.

A control the company locked is disabled and marked with `ManagedChip` or `ManagedNote`: also the provider, the model
ids, the own endpoint address, the second brain folder and the time-saved numbers.

## Compatibility & Accessibility

- **Keyboard navigation**: Roving tabindex on the vertical tablist supports `ArrowDown`, `ArrowUp`, `ArrowRight`, `ArrowLeft`, `Home`, and `End`.
- **Legacy tab resolution**: `resolveSettingsTab` maps `calendar` to `meetings` and `coach` to `modes`, and recognizes all 11 active section IDs.
- **Search**: Every `<Section title="...">` remains indexed verbatim in its owning section's `keywords` list. Non-matching sidebar items dim via `var(--color-ink-3)` while matching sections show a primary inset ring.
- **Provider limits**: main tells the window when a provider starts cooling (rate limit, credit, usage window, rejected key), so "Backups & limits" lists it while the page is open. It is heard from the start, also while the command-line tools are still being detected.
- **Backups & limits**: holds the order of the backups and one switch, "Switch before hitting a limit". There is no switch for free backups. Without an order of the person's own, a connected command-line tool comes first, then a provider the company pays for, then free providers, then the cheapest. An order the person wrote is followed as it stands, also ahead of a provider the company pays for. An order that names only providers no longer set up counts as none.
- **Phone Companion**: while it is on, the card reads its status every 3 seconds, so the paired count follows a phone that just joined.
- **Standalone `IntelligenceTab`**: Defaults `section` to `'all'` so direct callers and unit tests keep full rendering while `SettingsRoot` splits `'connections'` and `'intelligence'` without duplicate `<BrainConnectionsSection />` mounts or wasted background polling on the Connections pane.
