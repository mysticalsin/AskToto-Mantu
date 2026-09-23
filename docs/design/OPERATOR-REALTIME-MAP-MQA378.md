# MQA-378 — Operator Realtime map legibility

Status: source implementation and automated visual checks complete; production visual, manual keyboard/VoiceOver, and owner acceptance pending.

## User and job

- Named operator: Tony, checking the Métis fleet in Operator Realtime.
- When Tony opens Realtime, he wants to distinguish seats that are currently checking in from places seats last reported, so he can act on live usage without mistaking historical geography for presence.
- Evidence: Tony reported that the portal map looked poor; the current ~1000 px screenshot has barely visible geography, one tiny Longueuil marker, and a large flat dark field despite LIVE 0. A source preview exposed the underlying cause: the generated Brunei (`BN`) SVG includes a 961×961 projection clipping frame that obscured all country shapes. No separate user interview or analytics was available for this pass.

## Journey and information architecture

| Stage | Current | Intended |
| --- | --- | --- |
| Entry | Open `#realtime`; read LIVE count above the world map. | Keep the existing route and page order. |
| Orient | Low-contrast land and a small marker make the map hard to parse. | Read the world silhouette and a static, labelled recorded-location marker without zooming. |
| Decide | LIVE 0 can appear alongside a historical map point. | See the two-minute live count as a separate measure; map legend explicitly says last reported. |
| Drill down | Use map zoom or GeoTable. | Keep zoom controls, keyboard focus, and GeoTable; no new data or navigation. |

The existing `Realtime → WorldMap → 30m/Live/Live events → GeoTable → People` hierarchy is unchanged. The map is a geographic orientation aid, not a live-tracking claim. No coordinates, heartbeat windows, rollups, storage, or telemetry change.

## Design handoff

- Reuse the Operator card, typography, spacing and map tokens. Realtime-only palette values increase land/ocean separation to at least 3:1 without altering the Overview choropleth.
- Keep dark and light themes in sync between server-rendered SVG and client theme repaint. Marker is static: no pulse, ping, or implied live movement.
- Keep a visible `Last reported` legend and mapped-place count. The count describes plotted places, not active seats.
- At world scale, prefer city names over country badges and suppress text that would cover another label or location marker. Pin coordinates are unchanged; every pin keeps its complete keyboard-readable name, and a suppressed city name reappears on hover or focus. The GeoTable retains the complete location listing.
- On 390 px layouts, the map must not reserve 480 px of empty height or overflow horizontally. Keep zoom controls operable and text legible.
- WCAG 2.2 AA baseline: land/ocean silhouette aims for at least 3:1 non-text contrast; text at least 4.5:1; zoom controls at least 24×24 CSS px; visible focus; no motion required for meaning; forced-colours and reduced-motion remain readable.

## Decisions and QA gate

- Retain the existing SVG projection and data hooks. A color/marker/layout pass is lower risk than automatic zoom that might hide the fleet's world context.
- No new animation. The only map interaction is the existing immediate zoom/pan; historical locations stay static. The full projection-frame ring is removed during map generation, not masked with CSS.
- Source checks: MQA-378 regressions cover the generated shape, live-versus-recorded semantics, palette contrast, label collision/focus recovery, forced colours, and layout at desktop and 390 px. Source preview screenshots are `/private/tmp/mqa378-operator-map-shots/mqa378-one-place.png`, `mqa378-one-place-light.png`, `mqa378-1000.png`, and `mqa378-390.png` (temporary QA artifacts, not deployed output).
- Gate 1: implementation brief recorded here; independent design-owner approval was not obtained.
- Gate 2: **blocked** until a deployed screenshot at desktop/mobile, keyboard-only traversal, VoiceOver/NVDA, forced-colours, and owner visual acceptance. A source test is not production sign-off.

## Review checklist

- [x] Source preview: world silhouette discernible at desktop and 390 px, dark and light. Production review pending.
- [x] Source preview: recorded pin and legend visible without implying live location.
- [x] Source preview: LIVE 0 and a last-reported point coexist without ambiguity.
- [x] Automated map/zoom focus and 390 px no-overflow checks. Manual full keyboard/GeoTable walk pending.
- [x] Source screenshot and regression check: no world-scale text overlap at 1000 px; focus reveals a suppressed city label without moving its pin.
- [x] Automated reduced-motion and forced-colours smoke checks. Screen-reader smoke test pending.
- [ ] Owner and independent design QA accept deployed appearance.
