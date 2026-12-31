# Controls that promised something and did nothing

Rule: a control works, or it is not shown. Values a person saved earlier stay on disk.

- **Auto-detect calls** (Settings, Meetings): now notifies when a call window opens. It never starts Listen. The row says so, and says a Mac needs Screen Recording permission.
- **Recap templates**: "Match the meeting mode" is the default chip. A picked template sets the sections of new recaps, after the title and tags, with action items added when the template has none. A choice made in an older version is not carried over, so no recap changes until the person picks again. A template that cannot be stored (empty, name over 80 characters, more than 16 sections, a section over 100 characters, a name already taken, or a failed save) keeps the form open with what was typed and says why; a failed choice or deletion is said too.
- **Auto-match keywords, pre-meeting "Template:" and "Files to:" lines, Smart auto-filing**: removed. Nothing applied them.
- **Webhooks and voice routes**: removed. Nothing fired them, and there was no per-hook switch to agree to sending meeting data. Stored hooks and secrets are untouched.
- **Delete all my data**: the description names conversations, assistants and remembered preferences, which it now removes.
- **Smart auto-stop**: the row no longer says "audio ends".
- **Recover interrupted clips** (Settings, Speak to Text, Smart dictation): removed. No screen used it. Métis keeps no recording of a finished dictation. A saved or company value of `clipRecovery` is still accepted and does nothing.
- **Import audio command**: a failure opens History and shows why.
