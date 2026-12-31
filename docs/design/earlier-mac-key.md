# The one question after updating from 2.21 on a Mac

2.21 locked the key of a person's saved chats, memory and personal settings with an entry of the Mac's login keychain.
To the keychain, each update of a build without a Developer ID is another program. So macOS asked for the login password
in the middle of the start, before any window was there, and Métis stood still until somebody answered. People did not
know what was being asked.

Nothing in the start touches that entry any more. The key moves once, and only like this:

| Part | Behaviour |
|---|---|
| When | After the window is on screen, never during a meeting. A meeting that runs is waited for, also one that begins while the question is open. |
| Who sees it | Only a Mac on which 2.21 or an earlier version saved such a key. A new install, Windows and later starts see nothing. |
| While it is open | It is in front of every Métis window, also when another app is active. Métis goes on and can be quit: [native-questions.md](native-questions.md). |
| Title | "Your saved chats, memory and personal settings are still locked" |
| Text | Who locked them, that macOS will ask for the password of this Mac, twice in a row, that Métis never sees it, and that the next starts do not ask. |
| "Continue" | macOS asks twice, for the entry and for its key. After the right password the key is sealed with the app's own key and read back before the old file is replaced. |
| "Later" | Métis listens, answers and saves meetings. Chats, memory and personal settings (profile, prompts, corrections, team folders) stay locked and changes to them are refused with the reason. The question comes at the next start. |
| Password refused, or the entry is gone | As with Later. The file is never overwritten. |
| A meeting that was cut off before the update | It is saved after the answer: only the opened key finds the lines spoken after its last autosave. After Later it is saved without those lines. |
| "Create new local profile" while the key is locked | The locked file goes into the recovery folder with everything it opens, and a new key is made. The question does not come again. |

The question is a normal macOS message, not a page in the bar: it comes at most once and needs no design of its own.
