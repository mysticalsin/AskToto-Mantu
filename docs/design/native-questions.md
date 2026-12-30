# Questions and save panels that the system draws

Some questions of Métis are not part of its own page: the system draws them. They must be seen, they must not stop the
app, and they must not keep Métis from being quit.

| Part | Behaviour |
|---|---|
| A question of the app itself, on a Mac | It hangs on a window of its own: one transparent pixel on the display of the pointer, a little below the bar, above every other Métis window (`src/main/windows/question-host-window.ts`). |
| Where that holds | The key of an earlier version, a damaged settings file, speech that is lost by quitting, taking control of another app, and "Export my data" with its save panel. |
| Why not without a window | A message box without a window stops the whole main process of a Mac app until somebody answers: no timer runs, no speech is transcribed, Métis cannot be quit. It and the panels also open below the bar and the set-up page. |
| Why not on the bar | The bar folds when it loses the keyboard, hides, and is made anew after the set-up. The question would go with it. A question that a press in the page asks for, such as "Delete this meeting?", may hang on the bar: the person is there. |
| While it is open | Métis goes on. It can be quit, except for the question about speech that would be lost, which holds the quit until it is answered. |
| A time limit, or Stop, while it is open | The question about taking control closes by itself. Nothing would come of a later answer. |
| That question ends without a yes | The app the person was in when it opened gets the keyboard back. When it closed by itself, only if they are not in another app or typing in Métis by then. |
| Windows and Linux | The Métis window with the keyboard steps down from its level while the question is open, and owns it when it is at least 400 by 300. |

## The keyboard

A click into the Ask field makes the bar the window that gets the keys. Only the bar is that window. The live coach, the
confirm window and the dictation pill are pinned to every desktop in the same way, and must not take its place.

## Screen sharing

The system draws these questions, so "Hide from screen capture" does not cover them. What a question names, such as the
title of a meeting that is about to be deleted, can be seen in a screen share while it is open. Questions that Métis
draws in its own page are covered.
