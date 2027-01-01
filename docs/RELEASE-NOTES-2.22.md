# Métis 2.22.0 (unsigned lean)

Unsigned lean packages for manual install. They do not auto-update. This is the next customer set after
`metis-unsigned-v2.12.1` (29 October 2026). Check each file against `SHA256SUMS.txt` from the same GitHub release.

## First launch

This is not a signed customer release. The macOS app is ad-hoc signed and not notarized. After installing, grant Screen
Recording and Microphone again once in System Settings > Privacy & Security, because macOS treats an ad-hoc build as a
new app (Métis Settings > Repair helps). The Windows installers carry no Authenticode signature.

On macOS, Gatekeeper blocks the first launch until you allow it in System Settings → Privacy & Security → Open Anyway.
On Windows, SmartScreen blocks the first launch until you choose More info → Run anyway. In-app update does not offer
this build, so install it by hand.

## Installers

- macOS Apple Silicon: `Metis-2.22.0-arm64.dmg`
- Windows per-user: `Metis-Setup-2.22.0.exe` (no admin rights)
- Windows per-machine: `Metis-2.22.0.msi` (`msiexec /i`, Program Files, admin). Later versions keep the UpgradeCode
  electron-builder derives from appId, the same code Azure MSIs already ship, so an upgrade replaces this copy. An MSI
  install does not auto-update.

The portable Windows EXE is QA-only and is not a customer file.

## Since 2.12.1

2.12.1 was a full-profile package: speech models and runtimes inside, about 1.8 GB DMG and 1.5 GB Setup EXE, and no MSI.
2.22.0 is the lean product: a small installer, speech models downloaded on this computer with consent, and a real MSI for
IT.

### 2.12.1 to 2.21.3

Between 29 October 2026 and 17 December 2026 the product on `main` became the lean installer: speech models are downloaded
on this computer with consent instead of sitting inside the package. Windows gained a per-user Setup EXE that needs no
admin rights. Meetings can import WebCodecs recordings and pull Teams transcripts. Mantu Intelligence grew (people,
accounts, deals, forget a person, confidential meetings). The live coach, History, Settings and weak-PC Windows behaviour
were repaired in many small ways. Electron moved to 43.10.1. 2.22.0 adds the per-machine MSI and is the first unsigned
GitHub set after 2.12.1.

### Since 2.21.3

What follows is the product change on `main` since 2.21.3: the merged pull requests from 699 on, since 17 December 2026.
The figures come from the packaged Windows app; how they are measured is in
[ENTERPRISE-READINESS.md](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/ENTERPRISE-READINESS.md).

## Speech
- TinyASR, a new speech model by Telegram (Apache-2.0), can be chosen in Settings, Speech & dictation. It runs on your
  computer and is downloaded (about 70 MB for English and French).
- A new installation on a weak computer that works in English or French now gets TinyASR instead of Whisper Base.
  An existing installation keeps its engine, with one exception: when Métis chose Parakeet or Cohere itself and finds
  the computer too slow for it, it can now step down to TinyASR for English and French, where it stepped to Whisper.
- Holding the key to dictate or to speak a command loads only the speech model you chose. Before, Parakeet was loaded at
  every press where it was on the computer, and pushed the chosen one out of memory.
- Stopping a dictation while Métis still works on the live text no longer hands that piece to the other speech models.

## Meetings
- The page right after a call names only the people invited to the meeting you recorded, or nobody, never those of the
  next meeting in your calendar.
- With cloud speech chosen on a computer that has no account for it, Start listening now goes on with speech
  recognition on this computer and says so, or says what to do. A company that allows cloud speech only never does.
- On the computer's audio, a person heard far more faintly than the one before is picked up when they start after a
  short silence. A single short word, an answer that comes at once, or one after a cough or a click can still be
  missing. Your microphone works as before.
- The page right after a call shows your scratchpad notes, as the page from History does.
- "Back" from a meeting opened in History brings back the searched text and the "Needs a call type" filter.
- After a numbered speaker such as "Speaker 2" is renamed on the page of a saved meeting, the summary on that page, also
  in an open editor, shows the new name at once.
- "Prep a meeting" shows past conversations as meetings, with their title, date and notes, also when meetings are saved
  encrypted. It uses the meetings the Second Brain has read into its memory, never a recruiting call.
- A name button on the live transcript shows only where pressing it names a voice, never on your own lines.
- The eye on the bar says whether Métis is hidden or visible in a screen share, also when your organization manages the
  setting.
- Words typed on a marked moment are kept like scratchpad notes, also when nothing was transcribed. The page after Stop
  then says that your notes are saved.
- "Keep, it was not about the recording" saves the meeting and writes its summary, as Stop does.
- After an objection, Métis says at once that recording stopped, and no longer says that the meeting will be saved while
  it finishes.
- A recording thrown away by an objection (button or meeting chat), or by Disregard while the transcript was still
  finishing, no longer comes back after a restart, and the rest of its audio is not transcribed.
- "Draft with AI": the subject line the AI writes is now the subject of the Outlook draft and of the mail Métis opens, and
  it is no longer repeated in the body or in what Copy puts on the clipboard.
- "Record" on the "Record this call?" card, "Start Listen" on the pre-meeting card and "Start listening" under Settings,
  Commands now start listening. Before, they asked you to click Start.
- The card "Record this call?" no longer shows the title of a private or confidential event, and neither does the line
  that offers to post the recording notice in a Teams chat.
- The quick voice memo button says "Transcribing…" after Stop, until the memo is saved.
- The first and the last words are kept: what is said right after Start, just before Pause and just before Stop is in the
  transcript. What is said during a pause is not.
- Names come from what is said and shown. A calendar invitation is only a hint, and a meeting without one works the same.
- The transcript shows one paragraph for each speaker turn, and it follows the talk only while you are at its end.
- The "Métis is listening" notice has a button "Don't show again". Settings, Privacy brings it back. A company rule wins.
- When somebody objects to being recorded, recording stops at once. After an objection that was spoken, Métis asks whether
  to delete or keep the recording. After one in the meeting chat, or with the button, the draft is deleted.
- A new meeting can start while the last one is still being saved, and a quick restart is a new meeting.
- Quitting or logging out while a new meeting waits for the last words no longer starts that meeting.
- "Disregard" removes a finished meeting's file at once, without waiting for the knowledge graph to be rebuilt.
- Closing the summary, or starting a new meeting, while the transcript is still finishing keeps the meeting whole: one
  entry in History, with its real length and its summary.
- The shortcut for a new chat during a meeting saves it once, with its real length, and no second "Recovered meeting"
  appears after a restart.
- A meeting with nothing to transcribe says afterwards why, and what to do. With no microphone it has a button for the
  microphone settings.
- Stopping right after Start no longer also says that Métis could not start listening.
- With Métis minimized, a notice or a question from Métis stands above the small circle instead of covering it, so the
  circle can always be opened.
- The mode menu under the bar has a solid background: the action chips behind it no longer show through.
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
- Today's Digest counts the words said in each meeting. It showed 0 for every meeting. It opens only the meetings of
  the day asked for, so an older day shows its meetings too, and a meeting that cannot be opened just now says "not
  read".
- An imported VTT or SRT transcript keeps the times of its lines, and the meeting its length.
- A Zoom recording with audio only no longer becomes a meeting with a made-up line. The import says it has no
  transcript.
- "Save note" under an answer says "Note saved", also when transcripts are encrypted.
- A dictation archive that cannot be read is named in a plain sentence.
- Imported dictations keep the date they were dictated, and a `flow.sqlite` database can now be imported.
- A file that is not a recording is named as that when you pick it, and the other files still import.
- The app keeps running while a picked cloud recording downloads, and Import meetings stays off until it has started.
- Meeting file names, and the name an exported copy suggests, keep accented words whole and other alphabets readable.
- A decision, question or action you added to a meeting yourself can be deleted.
- Renaming a speaker of a saved meeting: the box opens with the old name selected, and a name another speaker already
  has is asked about before the two become one.
- A name corrected under "In this meeting" is still the corrected one when the meeting is opened again.
- Decisions, open questions and actions fill in as soon as the summary is made, and show an action the coach saved.
- Editing a decision, a question, an action or the meeting notes starts with the caret after the text.
- Back from a meeting returns to the same place in History, with "Show all" as it was.
- On a Mac, the line about voice names says "this Mac".
- A meeting pushed to the CRM or to a task list still shows as pushed after a restart or a rename. One pushed with an
  earlier version may be offered once more.
- Right after a call, what goes to the CRM, a task list, mail or PDF carries the saved meeting's title and date.
- A saved import paused because Métis closed says so on its row. Only an import your organization holds says "policy".
- History opened right after a restart now lists the saved imports as soon as they are found.

## Answers
- A question can name a saved meeting by its title, its week or its date ("last week's", "on December 16"), and its
  notes go with the question.
- A passing remark such as "I'm working on it" is no longer remembered as your project. A name is, as in "I'm working on
  Project Atlas".
- The "most recent" meeting of a person, company or deal is the one with the latest date, also when an older recording was
  read after it. The same holds for the date on a deal in Intelligence.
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
- Deleting a saved chat in History also erases this computer's stored original: the chat does not come back after a
  restart, and nothing of it goes with your next question. If another computer shares the meetings folder and holds its
  own original, it can copy the chat back.
- A saved chat has no "Resume session" button, which started a recording.
- History no longer lists empty entries called "Ask".
- A saved chat opens as questions and formatted answers, without the parts of a meeting page.
- With saved chats on, the first follow-up after a restart knows the chat on screen, within the 10 idle minutes. Older
  turns of that chat are no longer sent with the second question either.
- A remark such as "my project is late" is no longer remembered as the name of a project. A name is still remembered
  when it starts with a capital or follows "called" or "named".
- Asked about a past meeting that was not looked up, the answer is told to say it did not find it.
- A typed question about the last, latest, previous or recent meeting or call, or yesterday's (English and French),
  takes along the notes of up to three of your newest meetings. Confidential meetings, interviews and team folder
  meetings are left out, and the answer is told that the latest one may be missing.
- Naming a company also takes along the latest requests recorded on its deals and the open questions of its latest
  meetings.
- With encryption on and publishing off, "Show connections" says why there are none and what to turn on, or that your
  organization turned it off, not to build a graph first.
- With a Dust agent, an answer no longer says it left your meeting notes out when they were added before the question
  was sent.

## Live coach
- The coach and its scratchpad say "Only you can see this" only while Hide from screen capture is on. While it is off
  they warn that others can see them, with a Hide it button.
- A card that claims something about a person nobody named is not shown, also when the name opens the sentence.
- Scratchpad notes belong to the meeting they were written in: they are saved with it and survive a crash, and the pad
  is empty for the next one. Notes that earlier versions left in the pad stay there, under a heading of their own, until
  you remove them.
- A meeting in which you wrote notes is saved even when no speech was transcribed.
- With the coach window open on a Mac, a click into Ask gives the keyboard to Ask, not to the coach window.
- The coach no longer stays paused for the rest of a meeting after some audio was skipped.
- The coach keeps working while the transcript is only running behind or uses a fallback speech model.
- A meeting that is not a sales or cold call no longer opens with a sales question.
- A command that needs the Live Coach asks before it turns the coach on, the demo too.
- A paused coach no longer says twice that there is nothing to add.
- Live assistance now names the right Settings tab for adding a connection.
- Marked moments are no longer lost when the app stops in the middle of a meeting.
- Marked moments stay in a saved meeting when its summary is written again, and when you edit the notes after that.

## Company prep and voice notes
- Prep a meeting lists only real conversations, each dated by the day on this computer. The app's own log is not one of them.
- A voice memo can be read in full and deleted in History, Today's Digest, also an earlier one under "Earlier memos".
- With the news sources off, Prep a meeting says they are off. It no longer says that no headlines were found.
- When no source could be asked about a company, Prep a meeting and "Show the brief" say so.
- When news sources cannot be reached, Prep a meeting and "Show the brief" name them instead of reporting that nothing
  was found.
- Métis keeps no recording of a finished dictation. The words stay only if "Remember what I dictate" is on. The switch
  "Recover interrupted clips" is gone.
- The text under "Use Speak to Text (Dictation)" says that the switch governs the shortcut, and that the Mic button in
  the bar records when you press it.
- Holding the key for a spoken command or a dictation records. It no longer stops with "you signed out" when nobody
  signed out, and both shortcuts stay on.
- Quick voice memos, and the notes you send from your phone, are saved encrypted. Earlier ones are encrypted after the next start.
  If the memo file cannot be opened, a new memo is not saved and the file is left as it is.

## Mantu Intelligence
- Every statement needs a meeting behind it. A guess is shown as a guess.
- Marking a meeting confidential also takes "In this meeting" off its page at once.
- Deleting a meeting or forgetting a person takes out what was taken from it, and leaves the rest in place.
- A meeting marked confidential leaves an open dashboard by itself, with its people, accounts and deals. The number of
  indexed meetings stays.
- Forget this person also removes what names them by first name alone, in meetings they took part in where nobody else has
  that word in their name. A promise that does is removed whole. A first name that is also an ordinary word, such as Will
  or Mark, is left where it opens a sentence.
- After two people are merged, or one is renamed, their promises carry the kept name. Undo puts the earlier name back.
- Renaming to a name another person, account or deal already has is refused, and points to Merge.
- Names, merges, outcomes and accepted suggestions last through later meetings and restarts. The last merge can be undone.
- Answers and lists name the day you lived. For an evening meeting in the Americas they named the next day. The same goes
  for company research, meeting prep notes and the date of a settings backup.
- "Upcoming" in History shows the next meetings of the day, not its first three. A cancelled or declined event is left
  out wherever Métis lists your day, and the circle does not count down to it. When the calendar cannot be reached,
  "Upcoming" says so. It no longer asks you to connect a calendar that is connected. It looks again by itself when the
  computer is back online or you come back to the Métis window.
- What Ask and the coach know of your calendar follows the calendar, 90 days back. An event that was called off, moved
  or made private after Métis had read it stayed there as if it had taken place, and a person taken off the invitation
  still counted as invited. This is put right the next time Métis looks at the calendar, for example when you open Mantu
  Intelligence. The event of a meeting you recorded stays once Métis has read the meeting, unless it is private now.
- What was covered in a meeting is shown with the calendar event it was recorded as, and with no other. Before, it could
  end up with the event of another week, or an unplanned call could take the place of the planned meeting.
- After a meeting is deleted, its name also leaves the memory of past calendar events. The event of a confidential meeting
  is shown nowhere, also after the meeting was deleted or the event got a new title. It shows again as soon as you take
  the mark off. Update every computer that uses the same meetings folder: an earlier version does not know this rule.
- Rebuilding the brain keeps the past calendar events. Before, they were gone until the calendar was read again, and a
  person you had forgotten could come back with them. The title of an event no longer brings a forgotten name back either.
- The readable pages Reorganize writes follow their record: after a delete, a forgotten person, a confidential mark, a
  rename or a merge they say only what is kept. They exist only while publishing is on, and a saved meeting no longer
  writes a page with its title.
- A delete, a confidential mark or a forgotten person also removes the copy Reorganize made of the brain. Restore
  previous layout then moves the files back without it.
- The optional graphify map keeps its cache, which names every note, in Métis's own folder. What an earlier version
  left in the meetings folder is removed at the next start.
- Reorganize, Restore and Share work with the default meetings folder too, and Share says what to do when a record has no
  page yet.
- The full dashboard keeps two companies with similar names apart, each with its own people, deals and dates.
- On the Meetings page of the full dashboard, the call type word is shown whole.
- A meeting with the number 11 in its title is no longer taken for a one-on-one. One already
  read that way stays Internal until you change its call type in History, which reads it again.
- The full dashboard shows each date as your own calendar day, also for an evening meeting.
- An account page no longer lists somebody who has since moved to another company.
- An account without decisions names the real place where one is recorded.
- Numbers shows a monthly meeting rate for an account only after 30 days of history, and the count before that.
- Relationships names each group by its most connected account, so groups can be told apart.
- Time saved: the smallest and the largest time per meeting can no longer contradict each other.
- With 2,000 saved meetings the first figures show at once, the tab is complete after 2 to 5 seconds, and each page of the
  full dashboard opens within a second as a rule.
- The Relationships page no longer stops the window while it places its dots. With 150 of them the longest stop went from
  0.68 to 0.06 seconds, measured on a Mac slowed down six times, not in the Windows app.

## Connections
- The confirm card names the account once.
- The card you confirm before a calendar event is created says its day, start time and length.
- A connection key is sent only to an https address, or over http to a server on this computer. A saved Polo Pre-Sales
  connection with another http address stays, and sends nothing until it is saved again with https.

## Weak PCs and Windows
- Métis picks the speech model this computer can run. An installer without speech models downloads that one by itself. The
  others stay available in Settings, AI Models.
- On 2 processors and 4 GB, with TinyASR, the first words appear 3 to 4 seconds after Start and the whole app needs about
  1 GB while it listens. With Whisper Base, for the other languages, it is about 4 seconds and 1.3 GB. No passage was lost
  in the measured speech.
- With 2 processors the app could stand still for up to 6 seconds about a minute into a meeting, while the engine tidied
  the memory of the two sound threads. That no longer waits for other threads. PCs with 3 processors get the same repair.
- At rest the app uses 1 to 4 % of one processor core. It was more than 50 % on the same weak PC before.
- On the weakest PCs the program that reads the screen leaves the memory when a meeting starts, also when it is just at
  work. It holds about 250 MB.
- One small program takes over five background jobs that each started PowerShell. It answers in 5 to 8 ms instead of 224 to
  285 ms. PowerShell stays as the second way where a company blocks the program.
- The small installer shows its window first and checks its own files after that. It used to read about 2,000 files before.
- A disk or a folder that does not answer no longer stops the app. A meetings folder that cannot be reached is said to be
  unreachable, never shown as empty.
- Changing a setting and ending a meeting no longer make the app wait for the disk. A changed setting counts at once.
- History, search and Mantu Intelligence answer completely with thousands of meetings.
- When a virus scanner holds a file for a moment, Métis tries again in these places, where giving up at once cost
  something:
  - the second brain's own files;
  - the key of your profile at the first start. Chats, assistants and Mantu Intelligence stayed unavailable until the
    next start;
  - the record of who signed in last. The keys a new person had added were removed again at their next sign-in;
  - a quick voice memo. Its words were lost;
  - the list of imported Teams transcripts. The same meeting came in twice;
  - the old voice memos after "Create new local profile". No new memo could be saved;
  - the first step of "Delete all my data". Nothing was deleted, yet older meetings were left out until the next start.
- A meeting that waits on this computer because its folder refused it comes back with its newest words, also when the
  folder refuses it once more at the next start or nobody is signed in then. Before, an older version could take its
  place.
- A half-written copy of the readable map of your meetings no longer stays on the disk for good. The next map replaces
  it, and it is removed together with the map.
- The check of the app's own files no longer takes two files for one on large Windows disks.

## Settings, accounts and administration
- When Microsoft sign-in is set up on a computer that was used without it, the first account that signs in keeps the
  chats, assistants, coach choices and tool servers made there. Before, saved chats and assistants could no longer be
  opened or saved.
- On a Mac, macOS no longer asks for the login password when Métis starts after an update. When 2.21 was used before,
  Métis asks once, with its window open, whether it may unlock the saved chats, the memory and the personal settings of
  that version. macOS then asks for the login password twice in a row.
- On a Mac, the questions about the saved chats of 2.21, a damaged settings file and taking control of another app are
  in front of every window of Métis, also when another app is active, and Métis goes on and can be quit while they are
  open. Before, they could open behind Métis, which stood still until they were answered. The question about speech that
  would be lost by quitting is in front too, and that speech is still transcribed while it is open.
- On a Mac, Métis's own checks and downloads use no cookies, so they no longer make macOS ask for the login password
  after an update.
- On a Mac, Cmd+Q, logging out, restarting and shutting down end Métis. Before, its window closed and the app stayed
  running; started again, it came back without speech recognition until it was ended by force.
- The speech model cards count sizes the same way, so Whisper Base reads 161 MB on the model card, on the
  "Optional components" card and in "On-device speech model".
- "Optional components" shows at once that a speech model was removed or downloaded further down the same page.
- The button that downloads the optional model for imported recordings shows its whole label.
- "Create new local profile", for a profile whose key is gone, gives a working one. Before, the locked chats, assistants,
  memory and voice memos stayed in place and kept the new profile from saving its own. Everything that only the old key
  opens now goes into a recovery folder, and "Delete all my data" removes that folder too, with what it holds of every
  account on this computer. A recovery that was cut off can be finished by pressing the button again. The set-up, which
  such a profile goes through again, offers the button too. Before, it only said that the set-up could not be saved.
- A Mac whose keychain gave no answer at the start no longer loses its profile to "Create new local profile": Métis says
  that the key may still be there and changes nothing.
- When Mantu Intelligence was saved under another key, its page says so and shows the button that rebuilds it. Before, it
  only said that its status could not be refreshed. Meetings that cannot be read on this computer are no longer reported
  as a failing AI provider.
- Report issue says "Sent" only when Métis delivered the report itself. When it opened a mail draft, it says the report is
  not sent until you press Send there.
- Report issue shows whether the logs and the screenshot are switched on.
- The Report issue window is no longer see-through.
- A recap template that cannot be saved stays in the form and says why. Two templates cannot have the same name.
- Settings search finds a section, row or switch by the name on the screen, and words like "dark" or "audit log".
- The shortcut recorder no longer keeps an old refusal after another key is pressed.
- The receipt after an erase names a memory server or an organisation's records only when there can be some.
- A smart link is saved only with a web or mail address. Anything else is refused with a sentence.
- The Obsidian vault folder is saved only when the folder exists. Otherwise the field says it can't find it.
- Meeting Prep 360 says a Monid key is saved, not connected, until a check succeeds, and says when Monid rejects one. A rejected new key is not saved and stays in the field.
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
- Your own OpenAI-compatible endpoint can be set up in Settings, AI Models: paste the key, choose Custom, enter the
  address. A short key is taken too.
- Changing the address of your own endpoint asks before the saved key is removed, and the address field stays.
- A key pasted for your own endpoint is not tried against any provider: the card asks you to choose first.
- "Backups & limits" lists a provider's limit as soon as it is hit.
- The speech engine list no longer offers Cohere Transcribe on a computer that cannot run it.
- A speech model download that finds no network says to check the connection, not a network error code.
- With no network, connecting an app through Pipedream or setting up Dust says to check the connection, without
  error codes.
- The setup forms for HubSpot and Spotlight Ref no longer show the Polo note about a write scope.
- The Phone Companion card counts a phone as soon as it pairs, while the page is open.
- The phone page no longer says that a voice memo was sent when nothing was kept. It says that nothing was saved, because
  Métis cannot turn a recording into text yet.
- There is an [administrator guide](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/ADMIN-GUIDE.md). The list of [policy keys](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/POLICY-KEYS.md) and the list of
  [contacted hosts](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/NETWORK-EGRESS.md) are checked against the code on every build.
- Settings, Shortcuts no longer records a combination that typing or other programs need, such as Shift with a letter or
  Cmd or Ctrl with C, and says what to add. Shortcuts already set keep working.
- The microphone list in Settings shows the device names while the level meter runs or after "Show device names", so a
  microphone can be chosen.
- A replayed set-up shows the Coach as on when it is on, and "Turn on later" switches it off. A Coach the company
  locked cannot be changed there, and the step says so.
- A replayed set-up can be left with "Back to Métis", also after a restart, once any required sign-in is done.
- At the end of set-up, a stopped speech download is no longer headed "Finishing your setup…".
- The screen capture check says what it does: it reads one frame on this device and asks no AI.
- A shorter auto-delete window deletes the old meetings as soon as it is confirmed.
- A setting the company locked says "Managed by your organization" also on the profile, custom instructions, microphone,
  appearance, vocabulary, Cloudflare id and Operator address controls.
- Settings search finds every section title and the usual actions, such as deleting everything, exporting your data,
  importing existing history or finding the job description and CV fields.
- The receipt after "Erase my Métis data" says that settings, your profile and CV and your context documents stay, and
  where to remove them.

- Programs set up under Local AI Tools get the new key when the server is turned on. While the server is off, or when
  one could not be updated, a program reads "Install again" instead of "Installed".

- A failed "Rebuild now" of the knowledge graph says so, also when an older graph is still shown, and it says why in a
  plain sentence instead of the command line. While your settings allow no graph, the card says what to turn on.

- The time-saved log no longer holds the names of meetings and notes. Older entries are converted after a start.

- A damaged corrections file is said in a plain sentence that leads to "Reset corrections lock".

- In Relationships, groups shown together have different colours, as long as there are at most ten.

- "Backups & limits" also lists a limit hit in the first seconds after a start.
- An order of backups you set yourself is followed as you wrote it, also when your company pays for another provider.
  The switch "Prefer a free backup when a paid provider runs out" is gone, because it changed nothing. Without an order
  of your own, Métis tries a connected command-line tool, then a provider your company pays for, then free providers,
  then the cheapest.

- The buttons of a saved note's file row wrap onto a second line instead of being cut off.

- On a computer enrolled with the Operator service, a report that was sent or queued no longer also opens a mail draft.
  A queued report that the service later does not take opens its draft then.

- "Export my data" includes the voice memos, and names their file when it cannot be opened.

- Signed out, "Erase my Métis data" names an organisation's records only on a computer that reports to one.

- The problem report form says what its button does on this computer, and names no person.
- On a computer whose Operator enrolment was revoked, the report form offers to save the report instead of a Send
  button that did nothing.

- Searching Settings for "screen reading" finds the pages that switch it.

- A program under Local AI Tools that cannot be set up is told with its file and the reason.

- A locked model, provider, endpoint address, second brain folder or time-saved number says "Managed by your
  organization".

## Set-up and the bar
- After the four questions of the first start, set-up says that your answers are saved. It no longer speaks of
  assistants, which no screen shows yet.
- In the set-up, allowing the screen on a Mac now makes the full-screen page a normal window first, so that System
  Settings can be reached.
- With Pill chosen, a click elsewhere folds the open bar back into the pill, as it already did with Hidden.
- A command-line tool installed with npm while Métis is open, such as the Dust CLI, shows as installed when you come back
  to Métis, if it is in one of the usual folders (nodenv and n now count among them).
- The small globe you put against an edge of the screen comes back to that very spot after you open and fold the bar.
- The button that folds the bar now says that it shrinks Métis to a small globe, and that a click on the globe opens it again.
- Settings now says what the see-through slider changes (the background, not the text), and the screen choice reads "Whichever screen my mouse is on".

## Security updates
Electron 43.10.1, Vite, react-router, streamdown, ws, js-yaml and parse5, stricter permissions on files and on the
channels between window and app, and a [threat model](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/security/THREAT-MODEL.md). A question that carries the text of your
screen starts with the same safety instruction as live suggestions and recaps.

## Known limits
- Going back from 2.22 to 2.21 on a Mac: saved chats and the memory stay locked there until 2.22 is back. Nothing is lost.
- After "Create new local profile", the old chats, assistants and memory do not come along. They stay in the recovery
  folder, and only the old key opens them. Mantu Intelligence starts again from the meetings that can still be read, after
  one press on "Preserve & Rebuild Index" on its page. A second account on the same computer presses "Update Intelligence"
  instead. That account's earlier Mantu Intelligence folder stays in the meetings folder, and "Delete all my data" does not
  remove it.
- Not checked by the automatic runs: real Teams, Zoom or Meet sound on a real PC, a company-managed PC (application control,
  Intune, a proxy with sign-in, endpoint protection), and a signed installer.
- A person who appears only in delivery or recruiting calls has no record, on purpose, so there is no "Forget this person"
  button for them.
- The first search after a start waits until every meeting was read once.
