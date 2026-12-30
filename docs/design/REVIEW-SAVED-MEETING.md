# Review of a saved meeting

What a person sees when they open a meeting from History, and what must not move or mislead.

## Order

1. The summary with its toolbar. The toolbar wraps onto a second row in a narrow window (440 px); no button leaves the panel.
2. The transcript, closed: one button, "Show Transcript".
3. The meeting record (decisions, open questions, actions), below that button.

The record is read from disk and lands a moment later. Above the closed transcript it pushed "Show Transcript" away
under the pointer (817 px in a test run), so it stands below while the transcript is closed.

Opening the transcript puts the record above it, or it would end up under hundreds of lines. Whatever was pressed is
scrolled back into view: the head of the transcript after "Show Transcript", the button after closing it again. React
moves both blocks, so the record is not read a second time and an edit in progress stays.

The record is read again when the file gains something it is built from: a summary, a renamed speaker, an action saved
by the coach. An edit in progress stays.

A box that opens with text in it (the meeting notes, a record item) has the caret after the last word.

## A summary that is still being written

A person can leave a meeting while its summary is being written and come back to it. Until the summary is on disk:

- the line "This summary is still being written." is shown, also over an earlier, finished summary;
- there is no edit button, because an edit of the half summary would be overwritten or would overwrite the rest;
- the page reads the meeting again by itself when the summary lands.

## Rows that say nothing

"N/A", "None", "Aucune", "s/o" and the like are not tasks, decisions or questions, and "Owner: N/A" names nobody.
"Nil" and "Ras" are first names, so they stay owners.

## Speaker names

The rename box opens with the old name selected. A click on a name chip or a typed name renames at once, unless another
voice of the meeting already has that name: then Métis asks, naming both, because the two become one voice and there is
no undo. The chips have a light background, so they do not read as part of the label.

The file renames the voice in its summary too where the summary used its number ("Speaker 2"). The page shows that
saved text at once, so the summary, the record and the transcript agree. An open summary editor takes the new name too,
also on the lines the person has changed, so Save does not write the old one back.

## A confidential meeting

The "In this meeting" strip (people, company, deal) is not shown. It goes as soon as the mark is set, and comes back
when the mark is taken off and the meeting has been read again.

## Your own sections in the file

Scratchpad notes and marked moments are the person's own. A summary Métis writes (again, another mode, late) replaces
the summary only and leaves them. They go only when the person removes them while editing the notes.

## What is sent or exported

The CRM record, a task, the mail subject, the PDF name and the follow-up footer carry the title and date of the saved
meeting, also right after a call. Before the meeting is saved they use the summary's own title, and "Untitled meeting"
only when it has none. The page itself stays the page of the meeting just ended (Resume, Save and Discard).

A push is remembered by the meeting's start and the text sent, so it still shows as pushed after a restart or a rename.
An edited summary can be pushed again.
## Own notes right after a call

The page right after a call shows the scratchpad notes and marked moments from the saved file as soon as the meeting is
saved, as the page from History does. Until then, and where the saved file keeps the marked moments inside its summary,
the marked moments of the call are shown. A marked moment opens the transcript at its line in both.

## A saved typed chat

It is no meeting. It has its own page: its title, then each question (to the right, as typed) and each answer
(formatted as in the answer window), and "Back to history". No speakers line, summary heading, "Generate recap", notes
editing or "Resume session", which starts a recording; no way leads from a chat to one.
