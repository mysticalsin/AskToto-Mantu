# History and Mantu Intelligence with thousands of meetings

Status: Implemented

## Problem

With about 700 saved meetings and more, three readers at once (History, search, the dashboard) filled the shared
storage queue. The third one was refused and showed its rows as "Unavailable". With 2,000 meetings the Intelligence
tab showed only a spinner until everything was read.

## What a person sees now

- **History** shows the newest 100 meetings first, then the whole list. Until the whole list is in, nothing counts
  the rows or calls the list empty. A whole list on screen stays there while it is read again.
- **Intelligence** shows each part as soon as it is in: the tiles, the time-saved card, attention, meetings per week.
  A part that is not in yet is left out, never shown as zero. Rows that open a person, an account or a deal are off
  until the record can be shown. Nothing is drawn for a brain that may turn out to be empty.
- **Back from a meeting** opened in the list returns to the same place, with the search text, the "Needs a call type"
  filter and "Show all" as they were. History opened any other way starts empty and at the top.
- **History lists again when the window comes back to the front**, so a meeting synced from another device shows up.
- **"Upcoming"** shows the next three events of today: what is over is left out, also while History stays open, and
  whole-day events come after the meetings with a time. After midnight an open list is read again, every half minute
  while the calendar does not answer. Only a calendar that is not connected asks to be connected. For one that does not
  answer the list says so, with a button to try again, and asks once more when the computer is back online or the window
  comes back to the front.

## Rules behind it

- One request puts at most 64 files into the shared storage queue, so no reader can crowd out another.
- A slow folder is asked again in smaller steps, newest meetings first, for 12 seconds at most. What has not
  answered by then is shown as unavailable, as before.
- The cloud-file check gets all files in one question, not one question per file.
- The dashboard's data is built in slices of 16 ms, so the main process keeps answering the windows in between.
