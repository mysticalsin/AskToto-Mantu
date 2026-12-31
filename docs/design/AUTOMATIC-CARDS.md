# Automatic cards

What can appear in a meeting without a press, which setting decides, and what happens while Quiet mode is on.

| Card | When it comes | Settings |
|---|---|---|
| Answer to a question | The other side asks a complete question, at most 6 times in 10 minutes | Auto-answer, Automatic cards |
| Wrap-up reminder | Once per meeting, from minute 10 on, when people say goodbye and nobody took a next step; never while the live coach is on | Auto-answer, Automatic cards |
| Prepared suggestion | Never by itself. It is written unseen after the other side spoke, so "What to say next" can show it at once; an answer to a question may use it too | Instant suggestions |

## Rules

1. **"Only when I ask"** shows no automatic card: no answer, no reminder, and none after a quiet period. A prepared
   suggestion waits for the press.
2. **Quiet mode** holds back all three, and nothing is prepared, during a call ("During calls and screen sharing", the
   default) or at any time ("Always"). A card the person asks for always shows. The live coach has its own rule
   ([DESIGN.md](../../DESIGN.md)).
3. **Settings says so.** While Quiet mode holds cards back, the texts of "Automatic cards", "Auto-answer" and "Instant
   suggestions" end with "Quiet mode holds this back during calls." ("Quiet mode holds this back." on "Always"), so a
   switch that is on does not look broken. On "Only when I ask" the first two leave it out: there is no automatic card
   to hold back.
4. **A card that was held** is asked for again when quiet ends during the call. If a question and the reminder both
   waited, only the reminder is asked for. A late card never takes the place of one the person asked for. It goes with
   the call: no page shows it after Stop, so Métis does not ask the AI for it any more. A suggestion that was being
   prepared unseen was not going to show, so nothing is owed for it at any time.
5. A suggestion is prepared from finished lines only, never from a line that is still being heard.
6. **A prepared suggestion that was taken over** is a card like any other. It stays while the others talk on and goes
   when the person closes it or a newer card comes. The next one is prepared unseen again.

## Where it lives

| Part | File |
|---|---|
| Question, prepared card, "Only when I ask" | `src/renderer/src/lib/intervention-flow.ts` |
| Reminder, taking over a prepared suggestion | `src/renderer/src/features/answer/useAskController.ts`, `src/shared/wrapup.ts` |
| The card on the page | `src/renderer/src/state.ts` (`useAsk`) |
| Quiet mode | `src/main/quiet-policy.ts`, `src/main/quiet-output.ts` |
| The card that waits | `src/main/features/session-context/deferred-quiet-card.ts`, `src/renderer/src/lib/quiet-release.ts` |
| Settings | `src/renderer/src/features/settings/ProactiveControlsSection.tsx`, `AudioTab.tsx` |
