# When the window dies during a meeting

The window's own process can end while Métis keeps running: too little memory, a driver fault. Métis opens a new window by itself. What was said until then was only in the draft on disk, and it stayed there until the next start of the app.

## What the person sees now

1. The bar is back (measured: 0.4 s).
2. The meeting is in History as "Recovered meeting", with every line that had been written (measured: 0.6 s after the crash).
3. A small notice says "1 interrupted meeting recovered. Review it in History."
4. A new meeting can be started, stopped and saved right away.

No question is asked and no window comes to the front. The person decides when to read it.

## When the notice waits

No system tells Métis whether the screen is shared, so the quiet rule `toast` is held on every computer. Three notices followed that rule and were therefore never shown: a recovered meeting, an update that is ready, a keyboard shortcut that another program uses. They hold no meeting content and stay inside Métis' own window.

| State | The three notices |
|---|---|
| A meeting or a dictation is being recorded | wait until it ends |
| Quiet mode "Always", Focus, or a share the system reports | wait |
| The only doubt is that a share cannot be read | shown |
| Quiet mode "Off" | shown |

A notice that waits takes no room next to the small pill.

## What stays as it was

Suggestions and answer cards still wait while a share cannot be read: they can hold meeting content. Meeting reminders and import notices already followed the rule of the table.
