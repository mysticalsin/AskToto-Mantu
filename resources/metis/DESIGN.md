# Overlay contract

This file is the gate. Do not add or restyle overlay / onboarding UI unless it matches this document.

## Chrome

Three modes in Settings (persist, no reinstall). Default on a fresh install is **hide**.

1. **hide** (default). Fully hidden until the pointer approaches the **top edge** of the display (left, camera, or right), then reveal down. Leave that strip hides. Do not hunt tray Show/Hide. Windows: top edge of the display, **no fake notch**.
2. **island**. The always-visible peek capsule (may sit in the island / notch). Hover the same top edge expands down. Leave that strip returns to the peek. Island must never minimize to a second disk.
3. **bar**. Classic bar. Always visible. Idle rest is the **full bar plus a clickable Jarvis circle** (visible 41×41, tonys-jarvis particle orb, never a gray box, never CSS rings). The only layout that can collapse to that same circle. Hide and Island must never grow a minimize-to-circle control, and any minimize call while those layouts are active is a no-op (do not jump Hide → Bar). The circle is invisible whenever the bar is invisible. Contract: `docs/design/BAR-PILL.md`. Settings Appearance Minimized bar look: Full bar (default) or Circle (Sparkle). Persist may still say `obsidian`. Never label it Obsidian. That key never changes Hide or Island.

### Bar sphere (thinking-orb, Bar only)

The Bar control is Jakub Antalik's thinking-orb on Métis dark glass, not a WebGL marble and not a status blob. Tony drags it while using apps.

- **Size.** Visible host `41×41` (~20% smaller than the previous 51 CSS). Package canvas stays the `64` avatar preset (`ThinkingOrb size={64}`) with a **2x backing store** (128). Do not CSS-downscale a 1x bitmap into the 41 hole. Do not pass the package inline `20`. Aspect 1. Same visible box on idle, listen, think, fact-check, connecting, hover, and minimize. Never a 44-tall pill. Never flatten. Do not invent a third canvas size. Do not pass 41, 51, or 52 to `size`.
- **no-squash M.** The left Settings M is a locked 30×30 circle. Listen / recording may expand the Bar. That M must not flatten, stretch into a capsule, or clip into a bar.
- **Toolbar (HARD — overlap is a ship blocker).** Production Bar width is `BAR_WIDTH` 880. Every control is an in-flow reserved box. No absolute stacking over siblings. No negative-margin tricks. No overflow that paints on a neighbor. No 100px dummy spacer to fake-center the icon cluster.
  - **Listening.** Already in a meeting. Hide "+ New meeting" from this row (keep that action after Stop / on Review / History). Reserved: locked M · icon cluster + rec-dot · timer + pause (one slot) · Transcript · orb · chevron. If the row is still tight, shrink Transcript to icon-only with a tooltip before any overlap is allowed.
  - **Idle.** History + orb. No timer. No layout jump that clips the M.
- **Idle.** `solving` (playground Solving at 64, no caption). Theme `dark`: light dots, transparent host. Not Fit Studio magenta. Not Jarvis `#4CA8E8`.
- **Materials.** Real `thinking-orbs` 2D canvas. Monochrome. No WebGL glitter. No Fit Studio glow core / bloom / specular kiss on this control. No invented particle constellation. No filled disc behind the ring.
- **Moods.** Idle `solving`. Listen `listening` (waveform; no second red disc on this circle). Think `working`. Fact-check `searching`. Connecting `connecting`. Priority: connecting > listening > fact-check > think > idle. No painted "Solving" word.
- **Same circle.** Minimize (Bar only) is this circle, not a second disc. Windows: same circle, top-center, no Mac-only look.
- **Out of scope.** Island/Hide park sizes stay frozen (Hide 8×2, Island peek 132×15). Hide/Island wake on the top-edge watch strip.

Do/don'ts and tests: `docs/design/BAR-PILL.md`. Quality hats: `docs/design/QUALITY.md`.

Spotlight Ref / Dust CLI: `docs/design/DESIGN.md` § CLI session and Spotlight Ref. This slice does not restyle the Bar orb. Island/Hide stay frozen. Overlay 58 stays frozen.

### Auto-answer

Ambient copilot / auto-answer (suggest + speculative showSpec) stays on the overlay until Tony clicks the answer (dismiss/read, never send) or a new question is asked (typed ask, or a new ambient suggestion replacing it). No 4s TTL. No 7s ceiling. Never auto-send.

Settings shows these as **cards with a tiny desktop diagram**, not three text radios. Hide: empty top-middle, faint hover hint, caption "Hidden until you move to the top." Island: small capsule at the top-middle, caption "A small island stays visible. Hover opens it." Bar: full bar at the top **plus a circle**, caption "The bar stays on screen." Selected card is obvious. Changes apply immediately. Closing Settings after picking Island or Hide must park the live overlay (`shouldForceParkOnBecameIdle` + `collapse-now` + `parkAfterHide`) so the user sees the notch rest, not a leftover full bar. No reinstall. Original Métis copy. No em dash. No Vibe Island trademark strings. Onboarding asks the same three before Ready (see **Onboarding appearance** below and `docs/design/ONBOARDING-APPEARANCE.md`).

**Settings copy.** A label or a value, not a sentence about the control. No tab subtitle under the tab bar, no section line that restates its title; status is a chip beside the title, a schedule is a value row, a keybind carries a pencil. Safety, consent, privacy, data-loss and error statements stay, in one short sentence. Modes show one Active pill (no list check, no sentence), one icon badge per mode (never a shared letter), and a Reset to default control only when the prompt differs from the default. No skill, version or CLI-switch wording appears in Settings. Log out and Quit use a log-out and a power icon; the close X is only for closing. Done is the one primary action. Pinned by `components/Settings.polish.test.tsx`.

**Internal wording.** No build or gate codes, ticket ids, tracker status labels, platform triplets, function or environment-variable names, or developer phrasing reach the screen. Technical detail the user opens on purpose (the About diagnostics) sits behind a Details disclosure and is written in plain words: a platform reads "macOS (ARM)", a target status reads "draft". Pinned by `internal-wording.contract.test.ts`.

**Errors and setup states.** An error is one plain sentence and at most one action (Retry, or Open Settings when the fix lives there), never a Copy button; the raw provider message sits behind a Details disclosure. Red is for real errors only: a setup prompt (Spotlight Ref not set up, no provider yet) reads as a quiet status. A missing API key is an inline action under the bar (key icon, no fill, not full width), never a saturated strip; it still opens the AI place in Settings. Pinned by `components/Answer.test.tsx` and `components/ApiKeyPrompt.test.tsx`.

## Island Y

Hide and island **rest at** `display.bounds.y` so the top-edge watch rect can hit. The watch rect is the full top-edge approach strip.

- **Hide/island watch rect.** `y = display.bounds.y` (0 on the built-in Retina). Width is the display `workArea.width` (full top edge, **not** a leftover 560 slab). Height is the reserved menu-bar / notch inset plus the first work-area row (`workArea.y`, typically 39) so approach from below hits. Cap is `HOVER_ISLAND_HEIGHT_MAX_PX` === `TEAMS_UNDER_ISLAND_Y` (40), exclusive of Teams mute — not a 44px leftover slab, not `HOVER_HIT_BAND_MAX_PX` 44, not an 80–120px pad. Left, camera, and right at Y≈0–12 **and** Y≈39 reveal. Teams mute / camera / share sit **under** the island (Y≈40 and `TEAMS_MEETING_CHROME_Y` 48) and must not hit. Cursor watch (`hoverWatchRestRect`) hit-tests this always-on strip. The parked **hide window** is not this strip. The idle Island peek stays the small top-center rest (`OVERLAY_ISLAND_PEEK` 132×15). Hide rest paint stays 8×2. A hidden LSUIElement window uses `showInactive` on reveal.
- **Hide park (invisible).** 1–8px fully transparent hairline (or click-through). Not a 44px tint, not a 103px stub, not a 560-wide glass chip. Apple Hide is gone until the pointer enters the island. `clampHeight` / `BAR_MIN_HEIGHT` 44 must not grow this rest after a display move — stay 8×2 on every display. Ultron CGWindowList **8×2 at y=39** with opaque Mantu purple `#3A0B6B` is FAIL. Hide rest is transparent at `bounds.y`, or window opacity 0 / off-screen rest, so no purple hairline under the menu bar. Hover watch still uses `hoverWatchRestRect`.
- **Display move (required).** `registerScreenListeners` must re-park hide/island with `parkOverlayAfterHideSpring` / `parkedHoverReanchor`. Do not treat a hide rest at `bounds.y` as off-screen against `workArea.y` (~39) and slide it. Do not `clampHeight` a parked hide. Window `minWidth`/`minHeight` is 1 so darwin does not report 8×44.
- **Path A.** Electron `display.workArea.y` is the first unobstructed row under the notch / menu bar — used by **bar** chrome (`workArea.y + margin`) and as `islandSafeTop` for revealed hide/island chrome. It is **not** the hover hit height (that was the 37–44 slab). Do not park hide/island *below* the island at `workArea.y` (Tony live: Y=39 pad never intersects the island).
- **Path C.** When `workArea.y` is 0 on a notched display, hide/island still rest at `bounds.y`. Revealed chrome uses a strut (`menuBarHeight`, or 37px) so content clears the notch. The hover hit stays peek-tall (no inset), not a strut-tall strip. Bar still floats; never a fake notch on Windows.

Hide/island **rest** stays at `bounds.y` (the top edge). Revealed chrome sits at `islandSafeTop` / `workArea.y` (~39) so content is fully below the notch — macOS clamps there anyway. Cursor watch **stays** open if the pointer is on the top-edge strip **or** the already-revealed Métis bar. Do not fight the OS with `setBounds(y=0)` on the full bar (that hide/reveal loop is the live stutter). Windows: top edge of the display, **no fake notch**.

## Hover / leave

Hide and island: hover or click expands **down** from the top edge to the full bar at `islandSafeTop` (below the notch). Reveal when the cursor is on the top-edge strip (left, camera, or right, Y≈0–12 or the first work-area row ≈39). Center X at Y=40 (under the island, typical Teams) misses. Center X at `TEAMS_MEETING_CHROME_Y` 48 misses. Leaving the strip hides again. No sticky reveal from a mid-window hover — a leftover Settings-tall, 560-wide, or 44-tall window must not keep or trigger Métis. Teams meeting chrome must never reveal Métis. Leave collapses (`pointer-leave` → grace → hide or peek). Bar does not auto-collapse. Pushing the pointer **up** into the top edge must keep the bar open (smooth, no flicker).

**Hide (default).** Fully gone until the pointer enters the top-edge strip. The parked window is a **1–8px fully transparent** rest (`ignoreMouseEvents` click-through). `.overlay-hide-target` must not paint a visible rectangle (`background: transparent`). Cursor watch (`getCursorScreenPoint` vs `hoverWatchRestRect`) is the sensor — the window is not a 560×44 hittable slab. Do not park a 44px/103px card. Do not hug hide to 120px. Do not require tray Show/Hide. Top-edge hover must open the **full Ask bar** (880 × at least 120, Ask + Settings, `hasAsk=true`). Ultron `f12003d`: 120×44 Show Métis is FAIL. Ultron `a40a22f`: 880×44 buttons=[Show Métis] `hasAsk=false` is the same FAIL (`isShowMetisOnlyStub`). Hide keeps Bar mounted while parked (8×2 clips it). Do not unmount Ask for OverlayPeek.

**Hide mid-session Ask (Tony 2026-09-06).** Bake this into the tip:

1. Ask a question. The answer shows on the overlay.
2. Overlay chrome is Hide. Mouse leaves the overlay. Auto-hide (park). Escape is not required.
3. Mouse back to the top-edge strip. The full Ask bar reveals. The same answer is still there.
4. Ask another question. That answer replaces the previous one (one live answer surface).
5. The same leave / re-hover pattern applies when a meeting starts and listening chrome is up.

`overlayHoverIdle` stays true with a standing answer and while listening. Do not force-open on `listen.listening`. Hug-width must not shrink a revealed Hide/Island bar to 120×44. `ask.clear` is not called on park.

**Hide leave → park (Ultron `c74e389`).** Mouse away from the overlay (for example ~(900, 600)) must park Hide to 8×2 within **1–2s**, no Escape. Main cursor-watch `hide` arms `scheduleOverlayLeavePark` (`OVERLAY_LEAVE_PARK_MS` 800). Do not rely only on the renderer spring. `restoreBarWidth` must not send hover-true (that re-opened Ask after leave). `parkOverlayAfterHideSpring` must not refuse park because the hover latch is stuck. Re-hover top-edge: 880×120+ `hasAsk=true`, same answer still there. The tick is one pure step (`overlayWatchStep`): main parks on leave only after it has SEEN the OS cursor in the strip or on the bar (`osHoverSeen` latch). A reveal the renderer opened on its own (forced toast, typed input, Island peek mouseenter, a CDP-synthetic hover) is parked by the renderer's own leave / force-end path, never by main 800ms later. A refused ghost heal (pointer already in the strip) falls through to reveal. Main logs `[overlay-watch] reveal / leave / park` transitions to main.log for Ultron.

**Relaunch.** Start from Hide park 8×2. No Settings window. Kill the previous Ultron pid first. Top-edge left/camera/right must stay PASS (Ask+Settings, not Show Métis). Then dwell away ~1–2s and confirm 8×2.

**Cursor watch (required).** macOS menu bar / Dynamic Island often does **not** deliver `mouseenter` to an Electron window, even at Y=0. Renderer `onMouseEnter` is not enough. Main polls `screen.getCursorScreenPoint()` every ~16-32ms on darwin and Windows top-edge while hide/island is resting and `onboardingDone`: cursor inside the hide/island rest rect (the always-on top-edge strip, menu-bar inset plus first work-area row, never a leftover 560×44 slab or 80–120 hit pad) → reveal via `restoreBarWidth` + `showInactive` if the LSUIElement window was hidden; a tray `hide()` is not revealed (`overlayWatchTreatAsRevealed`); cursor in that strip **or** the already-revealed Métis bar (+ small grace) → stay (never `setBounds` on a stay tick); cursor in neither → hide. A mid-window hover is not a stay. No Accessibility / CGEvent tap required. Do not animate window y every frame.

**Motion (Apple-grade).** Live Dynamic Island feel. Transform and opacity only. `--ease-spring: cubic-bezier(0.22, 1, 0.36, 1)`. The bar is **one surface** (no peek/bar React unmount pop).
- **Reveal:** 320–380ms, `transform-origin: top center`, from `scale(0.92) translateY(-8px)` opacity 0.85 → full. One `setBounds` to the below-notch full bar (`islandSafeTop`) **before** the spring plays.
- **Hide:** 280–340ms reverse spring, **then** park the rest rect. `overlayParkAfterHide` from the renderer on `transitionend` / `animationend`, with a **400ms** timeout fallback so a missed event cannot leave a stuck full bar. Do not `setBounds(park)` on the same tick as hide.
- **Blur:** `backdrop-filter` only when the bar is **settled**, not during the spring.
- **Reduced-motion:** skip the spring, instant size change, still no 24ms fight.
- Leave grace stays ~500ms (`AUTO_HIDE_GRACE_MS`). Island hover may skip dwell (`pointer-enter` + `dwell-elapsed`).

**Leave pill / Settings → Hide or Island.** Pill mode may stay on screen. Putting chrome back on Hide must **disappear** (park the invisible 1–8px rest). Putting chrome on Island must park the 132×15 peek, not leave the full bar. Do not `restoreBarWidth` / `setMinimizedWidth(false)` into a ~100px stub or a 560×44 slab at `islandSafeTop`. Closing Settings after picking Hide or Island, or closing Settings back to the idle overlay, **always** parks (`shouldForceParkOnBecameIdle`) even if the pointer is still over where the tall Settings window was — that mid-window hover must not stick. OverlayIdle + Hide + pointer not in the top band is nothing visible. Island may keep the visible 132×15 peek. Bar keeps the full bar plus the circle.

**Island.** Always-visible peek capsule. May sit in the island / notch (same Y). Hover expands down. Leave returns to the peek. Hug-width is OK on the visible capsule only.

**Bar.** Always the bar. No hide.

`createWindow` when `onboardingDone` + hide/island parks this rest rect immediately (same as exclusive exit). Never boot at 880×84 and hope hug wins. Never rest as 880×816. Never hug hide down to 120px.

## After exclusive exit

When `onboardingDone` flips true, `exitExclusiveOnboardingStage` leaves exclusive fullscreen and parks the default **hide** rest (or island / bar if Settings already chose one). Never an **880×816** mid-flow card. Never a 120×50 pill for hide. Re-apply `setAlwaysOnTop(true, 'screen-saver')` (the level exclusive used). Hide parks a 1–8px transparent rest; `hoverWatchRestRect` still covers the top-edge strip (`y = display.bounds.y`, width = `workArea.width`, height = menu-bar inset plus first work-area row). Island is the peek capsule at the same Y. Bar keeps `workArea.y + margin`. Auto-resize must not grow hide into a 44px/103px slab or 880×816. Then destroy the exclusive stage. Do not leave layer 0. Start the cursor watch when layout is hide/island.

Exclusive onboarding is an **opaque** hero/universe hold (`transparent: false`, `#05010A`). Mac `setSimpleFullScreen` on a transparent `BrowserWindow` composites as a dead black void (Totos-Mac 044c0f1, 3600×2338 RGBA(0,0,0,0)). First visible frame is the lady+universe hero or this hold — never `#3A0B6B` stripe wash, even for one second. After `onboardingDone` the overlay is transparent again. Replay re-enters opaque exclusive and halts Goldberg first.

## Onboarding

Every act stays on one **exclusive fullscreen** until `onboardingDone`. Then destroy that stage and leave the small island. Do not shrink to a mid-flow card.
Stage API: `exclusiveOnboardingBounds(display.bounds, display.workArea)`; exit only on `onboardingDone`.

**Portal.** First paint of the exclusive stage is a **pill** at the notch / top-center (island-shaped, about 120×36) that expands into the full stage. Slow: 1.1–1.4s each way, not a 620ms pop. Soft edge via `mask-image` / a radial veil. Never a razor `clip-path: circle(...)` on `.onboard-stage`. Open easing `cubic-bezier(0.22, 1, 0.36, 1)`. Close easing `cubic-bezier(0.4, 0, 0.2, 1)`. Stage content (stripes, hero) is already composited behind the mask and fades + translates 8px (`opacity` + `transform` only) with the portal. Compositor-only. No `filter: blur`. No layout animation. Reduced-motion: no portal (instant stage); do not mute sound unless the OS or the onboarding mute chip is muted.

**Portal sound.** Original, copyright-free, precomputed at module load. Never synthesize on the click. OPEN and CLOSE are different sounds (not one whoosh played twice, not a 160ms noise burst). OPEN: slow rising sci-fi entry (clean shimmer / rising air-tone), ~1.1–1.4s, quiet. CLOSE: different falling sci-fi close (darker, descending), ~1.1–1.4s. OS mute and the onboarding mute chip zero both. This is not the Goldberg Aria gain.

**Portal close.** When `onboardingDone` is about to flip (Ready Get started only): reverse the same soft pill into the top-center island (1.1–1.4s), play the CLOSE tone with the collapse, then exit exclusive fullscreen and park path A (`Y >= 25`). Do not snap to a 120×50 hole while the stage is still full-bleed. Do not call `setSimpleFullScreen(false)` before the close has been seen (or reduced-motion skip). Renderer plays close, then persists `onboardingDone` so main can `exitExclusiveOnboardingStage`. Do not leave a 1800×1169 hole or a `y=0` peek.

**Skip only after the permissions step (D-27, G56).** There is no Skip the tour chip, no skip scene and no Skip to the end. Before and during Your setup there is no skip at all. From personalize, the role interview and license, a quiet "Skip setup" text button (top right, beside mute) appears once recording consent is ticked (`canSkipOnboarding`). It opens an in-stage sheet ("Keep going" is the default and Escape); Skip runs one ordered cleanup (`lib/onboarding-skip.ts`: abort the mic request, discard an unfinished interview, the same audio teardown as Ready, the durable save, then exit) and persists `onboardingDone` with consent. Downloads are not cancelled and the appearance choice stays. Replay after a completed tour (Settings) still works and still calls `haltAllOnboardingAudio()` first; it never recreates assistants the interview already made.

**Onboarding flow (Tony 11:52–11:53pm).** Full contract: `docs/design/ONBOARDING-FLOW.md`.

```
hero → problem → reveal → appearance → setup → personalize → [license if enabled] → ready
```

GUIDED_SCENES is problem / reveal / appearance / setup / personalize / interview. Reveal Continue uses `sceneAfterReveal()` → appearance. Appearance Continue → setup. Personalize Continue → the role interview when signed in, else license or Ready (never appearance). Interview → license or Ready. License → Ready. Skip setup only from personalize, interview and license.

**Your setup loading orb.** Downloading / idle transcription and downloading / starting on-device model are `SetupRowState 'loading'`, not `'action'`. They show the Jakub thinking-orb (`InlineOrb` / `AgentStatus` kind=loading). Real progress in (0, 1) becomes a determinate % next to the orb. Empty progress: orb only, no fake 0%. `'action'` / **needed** is user work only (Allow Microphone, disk full, Retry). Continue stays blocked only while ASR is genuinely not ready and the list does not already claim complete. A complete-looking setup with a dead muted Continue is FAIL.

**Act 4 heading on KineticGrid.** Kicker "Last one" and title "How should Métis show up?" must read on `#05010a`: near-white, stronger weight. A soft local light sits behind the heading cluster only. Tell the room stays the bright spotlight (`rgba(255,255,255,0.22)`). No full-stage white wash.

**Onboarding appearance (Tony ask).** Right after the demo (reveal), ask Hidden vs Island vs Bar. Heading stays **Where should Métis live?** (`ONBOARDING_APPEARANCE_HEADING`). Ready stays the terminal act.

- **Hidden** (default, selected on a fresh install). Card title **Hidden**. Caption: "Move to the top, then click to open." Mouse to the top, click to trigger. Not a hover-only demo.
- **Island.** Card title **Island**. Caption stays "A small island stays visible. Hover opens it."
- **Bar.** Card title **Bar**. Caption stays "The bar stays on screen."

Live preview sits at the **top** of the exclusive stage (where the real chrome will live). Picking a card switches the preview on the same tick. No lag: compositor-only (`transform` + `opacity`), same spring as overlay (`--ease-spring`, 320–380ms in / 280–340ms out). No `setBounds`. No real `Bar`. No Listen. No Jarvis orb. No WebGL. No rAF. Reduced-motion: instant swap, still no layout animation.

Hidden preview starts empty (faint top-center hint only). Click the top strip to spring the mock bar. Island preview is the camera / notch **square capsule** at top-center (not a wide bar); hover expands, leave returns to the square. Bar preview is the full mock bar, always on.

Persist the existing overlay setting. Seed from `settings.overlayLayout` (replay / already-chosen island or bar stays selected). Patch `overlayLayout` + `autoHideOverlay` on the click, immediately. `finish()` / `onDone` must not write `overlayLayout`. Replay onboarding must not reset it. Managed `overlayLayout` locks the cards and still previews the locked value.

Do **not** change Hide park **8×2**, Island hover (camera / notch square, `hoverWatchRestRect` at `bounds.y`), cursor-watch, or overlay park leftover (PR 94). After exclusive exit, park the layout they picked using the existing rest surfaces. Windows: no fake notch in the preview either.

Original Métis copy. No em dash. No Vibe Island trademark strings. Continue is `onboard-cta`, always visible, full opacity. Appearance scene mounts the KineticGrid bed (not hero, not the lady+universe video). See `docs/design/ONBOARDING-KINETIC-GRID.md`. No Skip before the permissions step. Starfield / space-with-moving-lights does not mount after the first beat.

Out of scope: Operator, Listen, ClickUp, overlay park PR 94, pack, Goldberg Aria, merge. READY TO MERGE stays no until Tony Mac-shows.

The exclusive window chrome stays opaque hero hold (`#05010A`) so Mac simple-fullscreen is never a solid black void. **No rotating purple stripe wash** — `.onboard-stripes` / `onboard-stripe-spin` are deleted. First paint is the lady+universe hero plus the start CTA, or the matching `#05010A` hold until the clip is ready. Never `#3A0B6B`. After Act 1 the only bed is KineticGrid (`#7F00DA` lines / `#9A2BF0` nodes). No `filter: blur` drifting orbs.

**Motion budget (60fps-class).** Compositor-only: `transform` and `opacity`. Never animate `filter`, `backdrop-filter`, blur, box-shadow, or layout. Scene enter is opacity + translate only, ~300ms ease-out — no scale-down, no `develop-in` filter blur on onboarding. Hover on large surfaces does not scale; CTA hover is brightness or `scale(1.02)` max. Liquid glass (backdrop-filter ≤ 12px) is on small CTAs / chips only — no full-viewport glass, no 50px blur over video.

Act 1 (welcome) plays a full-viewport muted looping video behind the Métis mark (`object-cover`, `object-position: center`, z-0; UI z-10). Clip: CloudFront `hf_20260429_115139_0fc6bd3d` (April 29, lady looking at space). That is the only space shot. Not March 19. Not the July 14 clip. Not the April 11 clip. No CSS `filter` on the `<video>`. A purple Mantu tint sits on the video. A very slight loop-safe Ken Burns (`transform: scale` only) may run on the video. Wordmark, Next, and the Tony Walteur chip ease in (`opacity` / `transform`) and sit on the **darker sky**. Not a Bloom or Axon landing page. If the video fails or motion is reduced, the `#05010A` hero hold stays (drop the video). **Leave Act 1: pause and unmount the hero video.** After that beat the only bed is KineticGrid (`docs/design/ONBOARDING-KINETIC-GRID.md`). **Métis** (mark + wordmark) lands and **stays**. The wordmark is static. **No scramble.** The tagline may fade in once. **Next** and the Tony Walteur byline use liquid glass (capped blur, inset highlight, gradient-border). Steal the technique, not Bloom copy.

Primary CTAs (Next / Continue / Get started) are **large** hit targets (min 52×220), high contrast, bottom-safe, and visible. They must not hitch. Hero primary is **Next**. That click starts the six-act tour (problem scene). Only Ready says Get started.

Act 2 is a scripted **Métis** demo on the real product: meeting / transcript / copilot / Intelligence, fake data only. Not an mp4. Not coding terminals. Not Vibe Island strings. The recap uses the **chosen** built-in role's summary layout. Each `DEMO_STAGE` is one video: the current clip **plays by itself**. **No auto-advance** to the next video. Next is the only way to change clips; it resets the rAF clock to 0 in the same click so the next clip plays immediately (it does not sit frozen at the previous hold). No 1100ms timer that jumps stages. Continue leaves the whole demo act.

**Demo clock.** Do not `setState` every rAF. Drive the synthetic cursor with a ref + DOM `transform`. Commit React state at beat boundaries, or at most ~10 Hz for transcript text. Prefetch Answer / Copilot (Markdown + shiki) during Act 1 so the first Next does not compile on the click.

The Goldberg Aria starts **the same moment** as the portal-open SFX: `bed.start()` / `audio.play()` is the **first** media call in that mount effect, with **no await** before it. Electron usually allows autoplay; if `play()` is rejected, retry on the next user gesture without changing the intended start. **Do not** wait for Next to start the bed. **Next** unmounts the lady+universe video and lands on KineticGrid. Do not auto-skip beats. `prefers-reduced-motion` may drop the video; it must not hide the mute control and must not mute the piano.

Welcome byline: `Tony Walteur` is a real link to his LinkedIn (`https://www.linkedin.com/in/tonywalteur/`). It opens in the system browser. Do not make the whole stage a link.

Onboarding music: a bundled, hardware-decoded `<audio>` of J.S. Bach, Goldberg Variations BWV 988, Aria, performed by Kimiko Ishizaka (Open Goldberg Variations, 2012). Composition is public domain. Recording is CC0 1.0. No Web Audio choir pad, no `synthesizeOnboardingPad` on the production path, no synthesis on the click. File ≤ 4MB (ogg/m4a). Loop quietly with cosine fades. Default gain is present but not a concert (`ONBOARDING_MUSIC_GAIN` ~0.30). The Aria starts with the portal-open SFX on mount (`bed.start()` / `audio.play()` first, no await). Mute control stays: mute zeros the bed and the portal SFX. Reduced-motion does **not** auto-mute. OS mute still applies (system output). LICENSE note: performer, piece, CC0, source URL. Never auto-send. When `onboardingDone` becomes true (Ready finish, abort, exclusive→overlay recreate, relaunch-after-done) `lockOnboardingAudio` stops every bed and refuses `play()` until Replay calls `unlockOnboardingAudio`. Leftover Goldberg after finish is FAIL.

User-facing onboarding copy never uses an em dash (U+2014). Use a comma, period, colon, or parentheses.

**Act 4 light.** Personalize gets a local lighter veil behind the content (soft white/lavender). The bright mass sits at the **top** of the stage (heading), not the floor. Veil core is `rgba(255, 255, 255, 0.48)` at `50% 12%`. Top-edge wash is `rgba(255, 255, 255, 0.36)` at `50% 0%`. Do not bleach the exclusive purple stage or the floor. Headings and body stay high contrast. The "Last one" eyebrow is readable, not an ink-3 whisper. Mode tiles are quiet readable glass, not near-invisible `bg-white/[0.03]`. Cards and copy are not restyled for brightness.

**Tell the room.** After the Act 4 mode cards, before Continue, on the personalize scene: the **primary window**. Wider (~520–560), brighter glass (background white ~0.22, backdrop-filter ≤ 12px), generous padding. Title, spoken quote, why-line, and an ~18px checkbox must be readable at a glance. Mode picks recede. Not a seventh act, not a red legal banner, not a TOS, not a GDPR logo. The required `recordingConsent` checkbox (CMO-QA #1) still gates Continue. Quiet echo on Act 6 Ready (keep the Listen line; add the sample quote under it). There is no Skip path. Do not add a second checkbox. Pin this copy:

- Title: Tell the room
- Lead: Métis captures the meeting so you can keep quality high and actually get things done. People on the call deserve to hear that first.
- Sample quote: I'm using Métis to capture this for notes, follow-ups, and quality.
- Why: Saying it out loud is how we stay transparent and aligned with GDPR.
- Checkbox: I'll tell everyone on the call before I record.

Ready is the only finish of the tour; Skip setup (after the permissions step, with consent) runs the same teardown and save. Role interview (G56): four one-line questions with chip answers and static "2 of 4" dots, then "Here's your team" with three editable cards created only through the G48 confirm path; every step is saved so a quit resumes at the same question. Setup work goes to the setup meter bucket, never a usage meter, and Ready says so. Motion is the existing `.scene-enter` plus a 180 ms sheet fade and 6 px rise, transform and opacity only, off under reduced motion. Incomplete ASR is Retry, not a dead screen.

Act 3 shows on-device model **download/install progress** (weights already fetch via `ensureLocalModel` on app open). Never copy "not installed" as a dead state. If RAM-gated, say so honestly.

## Summaries

Each built-in mode (`BUILTIN_MODE_LABELS`: general, meeting, sales, interview, recruiting, negotiation, presentation, support, cold-call) has its **own** recap section layout via `recapPromptFor` / `MODE_RECAP_LAYOUTS`. Not one generic skeleton plus a footnote. Sales focuses on next steps and what a seller must know. Recruiting is an interview sheet. Meeting is decisions and owners. Ship layouts for all nine.

The Summary / recap body Tony reads after a session (Review inside `Panel`, plus History / Agenda / Brain in that same shell) must **fit or scroll**. Never clip under the overlay Bar, a fixed footer, window chrome, or a parent `overflow: hidden` with no scroller. `Panel` is the one overflow-y surface; its cap leaves room for Bar chrome (including the 64 thinking-orb), root padding, gap, resize quantization, and main's `workArea - 48` ceiling. Last paragraph, actions, and footer chips stay reachable. No "scroll here" hint.

## Transient pointers (D-04)

Persistent UI stays at the **top edge** (bar, island, pill, confirm card, Home, peek). Only a **transient pointer** may sit away from it, and only where it must point at a target: a screen mark (point, box, arrow, numbered step anchor), a walkthrough coach mark, or a dictation caret hint. Never a panel, an answer, a menu or a button beside the cursor.

- **Where.** Marks are drawn by the per-display annotation window (G43): click-through, never focusable, `showInactive` only, content-protected always, so Métis never captures or records its own marks. A mark sits exactly on its target in display points; it is never offset to follow the cursor.
- **What a mark says.** Nothing but a step number (1–15). Instructions and status live in the **coach card** in the sidecar, never on the screen next to the target. A mark never carries text read from the screen.
- **Contrast.** Every mark has a dark halo outside its accent stroke so it reads on white documents and dark apps alike. Fill is at most `--color-accent-soft`; the target under a box stays legible.
- **Motion.** Enter 180 ms (fade + scale 0.94 → 1, `--ease-spring`). One focus pulse on the current step's mark (a single 600 ms ring), then still — no looping animation, no idle CPU. Exit 140 ms fade. A stale mark disappears at once (it never animates onto a different screenshot). `prefers-reduced-motion`: no scale, no pulse, opacity only.
- **Coach card.** In the sidecar with the task cards: "Step 2 of 6", the instruction Métis wrote, one status sentence, and only the controls that work now (I did it / Pause or Resume / Stop). Paused and stopped states say why in one sentence. The 15-step budget is visible only when it matters ("Step 15 of 15 — the last one Métis can guide").

## Home (G51)

Home is the one window that composes the person's assistants, conversations and their main-owned state (selection, read and unread, pins, archive, search). It is an ordinary titled macOS window at the normal level (never always-on-top), so switching to another app puts it behind that app. It follows Hide from screen capture like every visible Métis window.

- **Entry points.** The Island peek click (hover and focus still only reveal the bar), the global shortcut (Control+Command+A on macOS, Alt+Shift+H on Windows, rebindable in Settings, Shortcuts, with the usual conflict and failure handling), the tray item Open Home, and the Dock while Home is open (an activation brings Home forward and leaves the overlay parked). A launch activation never opens Home. Every entry point opens or focuses the same single window, so all of them show the same selection and unread state.
- **Place.** Top edge (D-04): centred, below the bar's idle band so the always-on-top bar never covers Home's title bar. The person's move or resize is remembered per display as fractions of that display's work area. Home always lies wholly inside one work area: on open, after a resolution change, and after a display is unplugged (it returns to that display's remembered place or the default).
- **Look.** The window theme (`--cl-*`, as Settings) with the shared focus, radius and spacing tokens. Header: title, the unread count main derived, and three role state cues as pills, each with its own glyph shape and words (role name or "No role" / "Role unknown"; "Recording" / "No meeting"; "Quiet now" / "Quiet in calls" / "Quiet always" / "Quiet off"). Never colour alone. Sidebar: search, assistant filter chips with unread badges, Show archived, then Pinned and Recent. Detail: the open conversation, newest reply in view, with Mark as Read or Mark as Unread, Pin or Unpin, Archive or Restore.
- **Keyboard and VoiceOver.** The conversation list is one listbox with roving focus (arrow keys, Home, End, Return); every row's name is a full sentence (name, unread replies, pinned, archived, ended, updated time). Command-F finds, Escape clears the search, Command-W closes. A failed action is one sentence in a polite live region.
- **Motion.** One 180 ms settle when a conversation opens (opacity and a 4 px rise, `--ease-spring`). Off under Reduce Motion.
- **Honesty.** Opening a conversation in Home marks it read through its newest reply; following a selection made elsewhere does not. A source Home cannot read is said plainly (sign in, try again), never shown as empty.

## Live coach

Short private cues while the user records a call. The engine is pure and reads the transcript lines the overlay already holds; `src/shared/live-coach/copy.ts` is the single source of every string below.

- **Placement.** Right-edge presentation: a dock panel on the right edge with the cue card, the next question and the follow-ups line. Top presentation: a one-line strip at the top, the chip and the line to say, that expands the same panel below it (`aria-expanded`); Used it and Skip appear once it is expanded. Both live inside the overlay window, so they follow Hide from screen capture. No new window, no new view.
- **Consent.** Once per meeting, before anything else, the panel asks one question with two buttons, Accept and Refuse. They are the same element with the same classes and size, and neither is primary. While the question shows, nothing else renders and the coach does nothing: no tick, no cue, no model check. Refuse keeps the coach silent for that meeting; the next meeting asks again. Main enforces it, so a model check without a recorded Accept answers unavailable. The wording is a placeholder until the owner approves the legal text.
- **Simplicity.** The checklist, the stage, the talk ratio and the captured items are never shown during a call. They pick the next line and feed the scorecard.
- **One cue.** At most one cue card is visible: a chip, the line to say in quotes, and a short why. It lives 20 s, or until Used it or Skip. The gap between two cues depends on the level: Strict 10 s, Standard 30 s, Gentle 60 s. No level goes under 5 s or over 60 s, and a visible cue gives way when the next one is due. The model check runs every 5 s (Strict), 10 s (Standard) or 15 s (Gentle), never while the previous check is still running. Two Skips on one cue type mute that type for the meeting.
- **Next question.** One fixed question for the first item the coach has checked and found still open, never an item it could not check and never the one the visible cue already asks. It shows under Then ask, or under Next question when no cue is visible.
- **Follow-ups.** When a commitment was captured, a quiet line says how many are saved for after the call.
- **States.** On, paused (transcript unavailable), paused (quiet), paused (user), off (setting or organisation). Each state has words and an icon, never colour alone. Pausing keeps what the coach has noted.
- **Quiet.** Cues are allowed during a call. They are held when Quiet mode is Always, when a readable screen share is active, or when text Focus is on.
- **Keyboard.** Card buttons are real buttons. Enter on the focused card means Used it, Escape means Skip. Nothing in the coach is modal and nothing takes focus on its own.
- **Motion.** Reduced motion: no slide, fade only, and the 20 s progress hairline is static.
- **Privacy line.** The panel says it is private while content protection is on, and warns (with a Hide it button) while it is off.
- **Pre-call brief.** Before a call (never during one, never while stopping), in the same right-edge slot: a small Pre-call brief button that opens on a click, or by itself ten minutes before the next meeting. It lists the last meeting, what you promised, what they promised, the people and their roles, the concerns they raised, and up to five questions. Every line ends with `[meeting, date]`, and the card says when it was last refreshed (Refresh rebuilds it). It is built from the owner's own meeting notes with no model. Confidential meetings never appear, and a meeting the calendar marks private or confidential gets no brief. Nothing from document grants or the screen is used. Recent company news is a later round.

Copy, English in this release:

| Key | Text |
|---|---|
| Chips | Hand over (pace) / Keep it short (clarity) / Pin a date (commitment) / Go deeper (discovery) / Wrap up (close) |
| Cue, pace, monologue | Say: What does that look like on your side? Why: You have talked for {n} min. |
| Cue, pace, share | Say: What is your take on this? Why: You are doing most of the talking. |
| Cue, clarity, long | Say: Let me put that more simply. Why: That question ran long. |
| Cue, clarity, check | Say: What is your first reaction? Why: A short question lands better than asking if it was clear. |
| Cue, commitment, you | Say: When do you need that from me? Why: You promised: {text} |
| Cue, commitment, them | Say: When could you get that to me? Why: They promised: {text} |
| Cue, close, timed | Say: Before we wrap up, who does what, and by when? Why: Five minutes left, no next step yet. |
| Cue, close, untimed | Say: Before we wrap up, who does what, and by when? Why: The call is wrapping up, no next step yet. |
| Question, context | Tell me about your team and what you do day to day. (Why: Their context has not come up yet.) |
| Question, pain | What is the hardest part of this today? (Why: No pain point yet.) |
| Question, impact | How many hours a week does this take? (Why: No number yet.) |
| Question, tools | Which tools do you use for this today? (Why: Their current tools have not come up yet.) |
| Question, stakeholders | Who else is involved in this decision? (Why: Nobody else has been named yet.) |
| Question, timeline | When do you need this in place? (Why: No date yet.) |
| Question, next step | What should we each do next, and by when? (Why: No next step yet.) |
| Card buttons | Used it / Skip |
| Question labels | Then ask (a cue is visible) / Next question (no cue) |
| Follow-ups | {n} follow-ups saved for after the call / 1 follow-up saved for after the call |
| Idle | Listening. I will speak up only when it helps. |
| Paused, transcript | Coach paused: transcript unavailable. Cues come back when the transcript does. |
| Paused, quiet | Cues are held while Quiet mode is on. |
| Paused, user | Cues paused. (button: Resume) |
| Consent (placeholder) | Use the live coach for this meeting? (buttons: Accept / Refuse) |
| Pause control | Pause cues |
| Model off | AI checks are off right now. Pace and clarity cues still work. |
| Lock | Only you can see this. |
| Unprotected | Others can see this if you share your screen. (button: Hide it) |
| Organisation off | Your organisation has turned coaching off. |
| Strip | The chip and the line to say, or the idle line (button: Open coach / Close coach) |
| Settings title | Live coach |
| Settings description | Short private cues while you record a call, one at a time. Short parts of the transcript go to your company AI to check things off. Nothing is shown to other people on the call. |
| Settings toggle | Live coach |
| Settings intensity label | How often |
| Gentle | Gentle: a tip about every minute |
| Standard | Standard: a tip about every 30 seconds |
| Strict | Strict: a tip about every 10 seconds |
| Brief | Before the call / Pre-call brief / Close brief / Refresh / Reading your notes. / Last refreshed {time} |
| Brief sections | Last meeting / You promised / They promised / People / Concerns they raised / Questions to ask |
| Brief empty | Nothing on file for this meeting yet. |
| Brief unavailable | The brief is not available right now. |
| Scorecard title | Call scorecard |
| Scorecard dimensions | Framing / Discovery depth / Impact quantified / Listening / Stakeholder map / Next steps |
| Scorecard levels | Strong / OK / Work on this / Not enough evidence |
| Tip heading | One thing to try next time |
| Actions heading | Commitments |
| Action buttons | Draft email / Copy Teams message / Save as action / Copy for agenda (Copy email when Outlook cannot draft) |
| Actions note | Nothing is sent until you click. |
| Action done | Draft created in Outlook. / Copied. / Saved to actions. |
| Action failed | That did not work. Try again. |
| Scorecard row | Label, level as text and icon, the quote, and a time button (mm:ss) that jumps to the line. A row with no evidence says Not enough evidence and shows no quote. |

The say line is set in the serif face, italic, 16 px, between typographic quotes. The chip is a small pill, and the why is 12 px in the secondary ink.

## Copy

Métis voice. Do not clone Vibe Island strings.

## Operator

Cloudflare Access packed ops console plus client prompt cache: `docs/design/OPERATOR.md`. Map geo is `request.cf` only. Not overlay chrome. Not the Fly license-server.

## Auto record (MAS)

Métis starts recording by itself when a timed calendar meeting begins. It is off by default, for new and existing installs, and the owner turns it on in Settings > Calendar > Notifications.

- **Setting row.** Label "Auto record meetings". Description "Start recording when a calendar meeting begins. Needs a connected Microsoft account."
- **Trigger.** A calendar event with attendees or a join link, from 5 seconds before its start to 5 minutes after. All-day events never start it. It never starts while a recording or a dictation is running, and a meeting the owner stopped is not restarted.
- **5 s to cancel.** Every automatic start is announced first, on a surface Métis controls: the overlay is revealed without taking focus and shows "Recording starts in N s" and the meeting subject, with a Cancel button. The subject is shown only while Hide from screen capture (content protection) is on and nothing is shared; otherwise the overlay leaves it out. The OS notification ("Recording starts in 5 s" with no subject; a Cancel button on macOS, "Click to cancel." elsewhere) is a second channel only: it can be off, or hidden by Focus or Do Not Disturb, so it never counts. The recording starts when the 5 s run out, and only if the overlay confirmed within 1 s that it rendered the countdown. The overlay confirms only while its window is visible (a locked screen or a reveal still pending gives no confirmation), and main only counts a countdown whose window it sees visible after the reveal. The end time shown comes from main, not from the overlay's own clock. If Settings is open the countdown shows on it and Settings stays open. Without a confirmation nothing starts, a warning is logged, the meeting is not marked handled (the next poll offers it again while it is inside its 5 minute window) and one quiet notice says "Métis did not record this meeting" (no subject). The meeting is offered once more, after 10 seconds or on the next poll; a second miss marks it handled without another notice. A seat with no keyboard or mouse input for 2 minutes (owner decision) counts as unattended like a locked screen, because a display that powered off without locking still looks visible to the window: no countdown starts for it (the meeting stays eligible), and a countdown ends as a Cancel if the idle time crosses 2 minutes during it. The overlay expands from the pill for a countdown. If the overlay reloads or crashes after confirming, the countdown ends the same way and nothing starts. Cancel (overlay or notification) starts nothing and the meeting counts as handled, so it is not offered again. A manual start, turning Auto record off, signing out, or the countdown running out also ends it, and the OS notification is closed with it, so no stale notice stays in the notification list. Cancel pressed after the 5 s stops that meeting's recording, including a Cancel on the overlay that reaches main just after the 5 s ran out: main keeps the countdown that just ended for 15 seconds, or until the next countdown, and routes that Cancel to it. The record shortcut pressed while an auto start is still coming up is also a Cancel. If the owner signed out, or the meeting is out of its start window when the 5 s end, nothing starts. OS notifications never carry the meeting subject, because screen-share detection is not wired: the countdown notice, the started notice ("Métis started recording", with a Stop button on macOS only) and the not-shown notice are neutral.
- **Needs Microsoft.** While Microsoft is not connected, the Meeting alerts and Auto record switches are disabled and show off, whatever is stored. Each row has its own line "Works once Microsoft is connected." (the row's switch points to it by aria-describedby, and the line is focusable text, so the keyboard and a screen reader reach it although the disabled switch is skipped), and one "Connect Microsoft" button sits with the Auto record line. After connecting, each switch shows its stored value (Meeting alerts defaults on, Auto record off), so Meeting alerts turns on by itself if it was never switched off. The Microsoft section shows only "Connect Microsoft" when the app IDs are managed or already set; otherwise the ID fields sit under an "IT setup" disclosure, collapsed by default. This section says "Connect Microsoft" everywhere (never sign in). On a device with no IT configuration a failed Connect Microsoft says one thing: it needs the organization's app IDs, to enter them under IT setup or to ask IT to deploy the Métis configuration.
- **Never silent.** The same start path as the record shortcut runs, so the consent reminder, the recording dot and the tray show it. One notification follows: title "Métis started recording", body "<meeting subject>. Click to open Métis.", with a Stop button on macOS and Windows. While the screen is being shared the body leaves out the meeting subject.
- **No permission.** If microphone access (or screen access when system audio is on) is missing, nothing starts. One notification per app run: title "Métis could not auto record", body "Allow microphone access in System Settings to record meetings automatically." (Windows Settings on Windows.)
- **Confirmed, not assumed.** The notification appears only once the recording is active. Until then a start is pending: no second auto start runs and a record shortcut toggle cancels it (it is not a second start and it is not swallowed). A start from the record button or a manual shortcut is also latched, from the click or the shortcut until the recording is active, so the auto path never stops a session the owner is starting. A start that is not active after 15 seconds is dropped with a warning and no notification. It is retried once while the meeting is still inside its 5 minute window, unless the shortcut already reached the window or the renderer's own start is under way (it may only be slow); the retry goes through a fresh 5 s countdown, never straight to a start. A slow start that becomes active after the 15 seconds still gets the started notice with Stop, and a late Cancel applies to it. A meeting the auto record path did not take (a countdown or start already running, a dictation, a missing permission) is offered again on the next poll while it is inside its 5 minute window. The Stop button ends only the recording that meeting started; after the owner stops it, or starts another one, it does nothing.
- **Trusted grant.** The start mints the meeting start activation grant without a user gesture. That is deliberate: the grant proves the request came from a trusted source, and the main process is one (the same call the tray and the shortcut make), and the start only runs while the owner has Auto record on.
- **QA trigger.** A QA identity build, packaged, on an isolated profile with METIS_QA_MEETING_COUNTDOWN=1, has one extra channel (meetingCountdown:qaTrigger, reached through the preload method meetingCountdownQaTrigger) that runs the real countdown path with a made-up meeting named "QA test meeting", so testers can see and cancel the countdown. It needs Auto record on and microphone access like any start. Without that guard the channel is never registered; shipping builds drop it.
- **No auto stop.** The owner stops the recording.

## Meeting alerts

A notification one minute before a timed calendar meeting. On by default for a seat that never touched the toggle; an explicit off stays off. It can be turned off in Settings > Calendar > Notifications.

- **Which meetings.** The same test as auto record: a timed event with attendees or a join link. All-day events and solo blocks with no link never alert.
- **Copy.** Title is neutral, "Meeting starting soon", with no meeting subject (an OS notice could land on a shared screen). The "Starting now" alert is skipped only for a meeting the auto record path took. Body "Starts in 1 minute", or "Starting now" when 5 seconds or less remain.
- **Click.** With a join link, the click opens the link (https only) and nothing else. Without one, or when the link does not open, the click reveals the overlay without taking focus. A click never starts a recording. Any https join link opens, the same as clicking it in the calendar app; there is no meeting host allow-list in this version.
- **Quiet while recording.** No alert shows while a recording runs or within 2.5 seconds after it stops. A suppressed alert is dropped, not shown later.
