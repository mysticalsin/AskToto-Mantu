# Idle and in-meeting motion cost

Status: Implemented

Related: `DESIGN.md`, `docs/design/BAR-PILL.md`, `docs/design/THINKING-ORB.md`.
Replaces the 120 fps resting and waiting cadence described for the orbs in `docs/design/orb-smooth-cadence.md`.

## Problem

The overlay is a transparent window. Every composited frame costs GPU-process CPU, however little it paints.
An orb painting at 120 fps and a few endless CSS animations kept the app busy while nothing happened, and for
the whole length of a meeting.

## Orb frame budget (`lib/decorative-frame-loop.ts`)

| What the app is doing | 8 GB and up | Low tier | 2-core / 4 GB |
| --- | --- | --- | --- |
| At rest (`solving`) | 15 | 8 | 6 (8 focused) |
| Waiting: listening, loading | 20 | 10 | 10 |
| Answering: thinking, searching, speaking | 120 | 60 | 60 |
| Hidden, off screen, reduced motion | 0 | 0 | 0 |

The orb is never frozen while visible: an earlier build that stopped it read as broken.
`METIS_PERF_IDLE_ORB_OFF=1` restores the fast resting cadence.

## CSS

- Ring around the bar while busy: the gradient stands still and the ring breathes in opacity, in held steps.
  Animating the gradient angle repainted on every vsync.
- Rings on the quick-action chips: still. The ring is a background layer of the chip, so animating it would
  repaint or fade the label.
- Recording dot: same pulse, in held steps.
- Low tier: ring, hidden-mode rim and recording dot do not animate at all.
- Reduced motion: ring and dot stand still.

## Known limits

- The orb does not know whether someone is speaking. While a meeting is listening it stays at the waiting rate.
- `thinking-orbs` runs its own uncapped loop for status orbs on 8 GB and up machines. It only shows while an
  answer or a model load is in progress. Low-end machines use the Métis loop.
