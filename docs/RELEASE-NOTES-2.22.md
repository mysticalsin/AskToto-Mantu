# Métis 2.22 release notes (draft)

Status: not released. This page describes what is on `main` since 2.21.3: the merged pull requests from 699 on, since
December 17, 2026. The figures come from the packaged Windows app; how they are measured is in
[ENTERPRISE-READINESS.md](ENTERPRISE-READINESS.md).

## Meetings
- The first and the last words are kept: what is said right after Start, just before Pause and just before Stop is in the
  transcript. What is said during a pause is not.
- Names come from what is said and shown. A calendar invitation is only a hint, and a meeting without one works the same.
- The transcript shows one paragraph for each speaker turn, and it follows the talk only while you are at its end.
- The "Métis is listening" notice has a button "Don't show again". Settings, Privacy brings it back. A company rule wins.
- When somebody objects to being recorded, recording stops at once. After an objection that was spoken, Métis asks whether
  to delete or keep the recording. After one in the meeting chat, or with the button, the draft is deleted.
- A new meeting can start while the last one is still being saved, and a quick restart is a new meeting.
- Review shows "Saved" once a meeting is saved, not a grey Save button. Save is there only until then, as a retry.
- If the window dies, the meeting is in History at once with what was said, without a restart.
- A summary is written into the file of its meeting even if you leave the page or start the next meeting. If you stop it
  or sign out, the part written so far stays, marked as incomplete. A question asked right before Stop keeps its answer.
- "Email recap" opens a ready email in your mail app. A text too long for that is copied in full, and the email says where
  to paste it.
- Speech recognition that gets stuck on one word, and long runs of blanks in a summary or a translation, no longer hold
  the app up.
- The small installer tells voices apart in an imported recording, also when no meeting was recorded since the app was
  started, and on the weakest PCs it tells the voices of a meeting apart after Stop.
- Ticked action items stay ticked. Imported transcripts, also those next to local Zoom recordings, are in History like
  any other meeting, and the import says which files were empty or could not be read.

## Answers
- Every question starts on the cheapest model that can answer it and goes up only when it has to. A model chosen by you or
  by your company always wins.
- The answer to a general question is kept on this computer, encrypted, for seven days. An answer built on your meetings is
  kept too, and used again only while those meetings are unchanged and none is confidential. "Ask again" gets a fresh one.
- Text on the screen is read on this computer. AI answers through Cloudflare and remote screen reading are gone.
- An error says whether the fault is the provider's or the connection's, and offers Retry.
- When an AI does not answer and another one takes over, your meeting notes get a wait of their own again. Before, they
  were left out when the first AI had taken longer than that wait, 10 seconds at most.
- The live coach speaks only when what was said supports the hint.
- With "Let Métis see your screen on request" off, by you or by your company, the Capture button and its shortcut, quick
  actions, Enter on an empty box and Retry do not look at your screen, no screen text goes with your questions, and the
  answer page says why. "Preload screen context (on-device)" is a separate switch and keeps reading on this computer.
- Fact-check names the sentence it checks, and Retry checks that same sentence.
- A second Enter on the empty box no longer replaces the question that is still being answered.
- An answer from your meetings cites them by title and date, not by file name, where Métis knows the title. A title
  with commas, brackets or dots also reaches the live coach whole.
- When the AI is rate-limited, the message offers Retry.
- When an answer went out without your screen, the note says to use Capture screen, not to ask again.
- Answers in Hebrew or Arabic read from right to left, with the punctuation at the correct end of the sentence.

## Mantu Intelligence
- Every statement needs a meeting behind it. A guess is shown as a guess.
- Deleting a meeting or forgetting a person takes out what was taken from it, and leaves the rest in place.
- Names, merges, outcomes and accepted suggestions last through later meetings and restarts. The last merge can be undone.
- Answers and lists name the day you lived. For an evening meeting in the Americas they named the next day.
- What was covered in a meeting is shown with the calendar event it was recorded as, and with no other. Before, it could
  end up with the event of another week, or an unplanned call could take the place of the planned meeting.
- After a meeting is deleted or marked confidential, its name also leaves the memory of past calendar events.
- With 2,000 saved meetings the first figures show at once, the tab is complete after 2 to 5 seconds, and each page of the
  full dashboard opens within a second as a rule.
- The Relationships page no longer stops the window while it places its dots. With 150 of them the longest stop went from
  0.68 to 0.06 seconds, measured on a Mac slowed down six times, not in the Windows app.

## Weak PCs and Windows
- Métis picks the speech model this computer can run. An installer without speech models downloads that one by itself. The
  others stay available in Settings, AI Models.
- On 2 processors and 4 GB the first words appear about 4 seconds after Start, the whole app needs about 1.3 GB while it
  listens, and no passage was lost in the measured speech.
- With 2 processors the app could stand still for up to 6 seconds about a minute into a meeting, while the engine tidied
  the memory of the two sound threads. That no longer waits for other threads. PCs with 3 processors get the same repair.
- At rest the app uses about 3 % of one processor core. It was more than 50 % on the same weak PC before.
- On the weakest PCs the program that reads the screen leaves the memory when a meeting starts, also when it is just at
  work. It holds about 250 MB.
- One small program takes over five background jobs that each started PowerShell. It answers in 5 to 8 ms instead of 224 to
  285 ms. PowerShell stays as the second way where a company blocks the program.
- The small installer shows its window first and checks its own files after that. It used to read about 2,000 files before.
- A disk or a folder that does not answer no longer stops the app. A meetings folder that cannot be reached is said to be
  unreachable, never shown as empty.
- Changing a setting and ending a meeting no longer make the app wait for the disk. A changed setting counts at once.
- History, search and Mantu Intelligence answer completely with thousands of meetings.
- When a virus scanner holds a file for a moment, the second brain tries again. The check of the app's own files no longer
  takes two files for one on large Windows disks.

## Settings, accounts and administration
- Settings open with the basics; the rest is in an Advanced group. Fields for administrators appear only after a switch in
  Settings, About.
- Each account on a computer keeps its own meetings and personal settings. When another person signs in, the AI keys of the
  one before are removed.
- A damaged settings file is said on screen, kept, and replaced by working defaults.
- On Windows an installed app finds the company's policy file, and where people sign in, without asking variables of the
  person at the PC.
- On Windows a local tool program that the company approved also starts when it is installed under Program Files. Most of
  them were refused there.
- Tool servers that the company approved have a Connect button in Settings, Connections. When the company has a rule for
  tool servers, it also counts for the ones people added themselves. Those can now be removed from the list.
- A tool switched on with Use for Ask is now also asked when a typed question is about your own work, such as "Which
  reference do we have in the energy sector?". Before, only general questions reached it. The question behind a coach
  card no longer goes there, because its words come from the meeting. At most three tools are asked; the page says so when
  a fourth is switched on. When one of them is slow, the answer goes out with what the others found.
- The company's knowledge server says, before it is turned on and afterwards, that it gets each question typed in Ask. A
  search in History stays on this computer.
- There is an [administrator guide](ADMIN-GUIDE.md). The list of [policy keys](POLICY-KEYS.md) and the list of
  [contacted hosts](NETWORK-EGRESS.md) are checked against the code on every build.

## Security updates
Electron 43.10.1, Vite, react-router and streamdown, stricter permissions on files and on the channels between window and
app, and a [threat model](security/THREAT-MODEL.md).

## Known limits
- Not checked by the automatic runs: real Teams, Zoom or Meet sound on a real PC, a company-managed PC (application control,
  Intune, a proxy with sign-in, endpoint protection), and a signed installer.
- A person who appears only in delivery or recruiting calls has no record, on purpose, so there is no "Forget this person"
  button for them.
- The first search after a start waits until every meeting was read once.
