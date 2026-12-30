# Speech engine list: the settings page

Status: built (2026-12-24). The model cards and their states are in `SPEECH-MODEL-CHOICE.md`.

## What the page shows

"Speech & Audio models": one summary line naming the computer and the engine Métis picks for it, one card per speech
engine (Parakeet, Whisper, Cohere, TinyASR, Apple Speech) with "Device default" and "Selected" or "In use", and "Use device
default" when the selected engine differs. Apple Speech is built into macOS and is disabled on Windows. The other
four are downloaded at onboarding, when a person picks one, or when one is needed; a full installer ships Parakeet.
The "Speech on this computer" cards on the same page download and remove them.

Summary line: "{class} device ({RAM} GB RAM · {cores} cores) · Default: {engine}".

## What each card says

"Device default" and the summary line follow the model marked "Picked for this computer" (before main answers, the
hardware rule). A switched-off card never carries the mark and is not offered. Under a company lock only the card in
use can carry it.

| Card | State | What it says |
|---|---|---|
| The card of the engine a meeting would run | its model is on this computer, cloud speech off | In use |
| The selected card | cloud speech, its model is not on this computer, or a pinned language it lacks | Selected |
| Parakeet | main has not answered yet, or says it is not downloaded | never In use |
| Parakeet | main warns about this computer | the same warning line as its card below |
| Whisper | downloading / installed / not installed | Downloading (%) / Installed offline / Auto-sized to your computer |
| Cohere | cannot run here | switched off, with the reason |
| Cohere | downloading / installed / not installed | Downloading (%) / Installed offline / Downloads when you choose it |
| TinyASR | the card says who makes it and its licence | Telegram, Apache-2.0 ([TINYASR-ENGINE.md](TINYASR-ENGINE.md)) |
| Apple Speech | Windows | switched off, Only on a Mac |
| "Transcription engine" list | Cohere cannot run here | the Cohere entry is switched off, "not available on this computer" |
| "Speech on this computer" | the model a meeting would run | In use |
| "Speech on this computer" | the chosen model, on this computer, but not run now (cloud speech or pinned language) | Selected |

"A meeting would run" is one rule in all three places: nothing under cloud speech, Whisper when Parakeet is chosen
and the pinned language is one it lacks, otherwise the chosen engine. The cards ask main again as soon as one of those
settings changes, so the places never disagree on screen.

Sizes are written in one way everywhere on the page (1 MB = 1,000,000 bytes). The Whisper "Optional components" card
names the size of the Whisper Base that the model cards download, unless the files are the speech pack's own. The
"On-device speech model" panel names that size too when the pack is not installed and it is Ready, or its download is turned off.

## What a choice does

- A change of engine applies from the next meeting. Another Whisper size, a finished download and a removal reach
  live speech at once: a running meeting loads the model on its next window, and later speech waits in the queue.
- Moving the transcription source to Cloud and back leaves the on-device engine as it was.
- The "Optional components" cards on the page are read again when a model card changes (removed, downloaded).
- The import-only model is not offered for download on a computer with less than 16 GB of memory in total. Imports
  use it only while Whisper or Apple Speech is selected, no Whisper model under "Speech on this computer" is on the
  computer and 5 GB is free. With Parakeet or Cohere selected the row says so.

## Why the on-device audio and cleanup model group is gone

Local AI is removed from the product (`src/shared/ipc.ts`, `localLlm`). Main refuses to fetch a local model and every
flag that could use one reads false. The page still offered "Superwhisper S1-mini" as the device default and named it in
the summary line, so it offered a model nobody could download.

## What stays

- The five engine cards, the summary line and "Use device default".
- The Voxtral card, only for files already on the computer, so they can be removed.
- The S1 model facts in `src/shared/speech-hardware-tier.ts`. No screen reads them.
- The `localLlm` settings shape, so an old `settings.json` still parses.
