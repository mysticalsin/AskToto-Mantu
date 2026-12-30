# TinyASR: a fifth on-device speech engine

Status: built (2026-12-30) and tried in the app on an Apple Silicon Mac set to report two processors and 4 GB. The
packaged Windows app is checked by the job "Windows weak-PC proof" of the build workflow.

TinyASR is a speech model by Telegram, Apache License 2.0, models included. It does the same job as the other
on-device engines: live meetings, dictation, voice commands, voice memos and imports. Its audio stays on the computer.

## What a person sees

- Settings, Speech & dictation: a card **TinyASR** beside the other speech models, saying that it is made by Telegram and under
  which licence, with the states and actions of the other cards ([SPEECH-MODEL-CHOICE.md](SPEECH-MODEL-CHOICE.md)).
- Settings, speech engine list: TinyASR is one of the engines a person can choose.
- A new installation on a weak computer that works in English or French gets TinyASR without being asked.
- An existing installation keeps the engine it has.
- A company can lock `asrEngine` to `tinyasr`, or to any other value to rule it out. The cards then say "Your
  organization manages this".
- Where TinyASR cannot run (no addon, or it or a file did not load), its cards say "Cannot run on this computer.",
  with "Whisper does the meetings." when it is the chosen engine. Nothing is downloaded for it, its engine button is
  off, and only Remove is offered.

## Who gets it by itself

A new installation on a computer that would get Whisper Base gets TinyASR instead, when the computer's language is
English, French or unknown. These are the two languages that were measured. Every other computer and language keeps what
it had before. Computers that can carry Cohere or Parakeet keep them: both make fewer errors in a real meeting (below). One exception, on
new and existing installations: an engine Métis chose itself (Parakeet or Cohere) that is measured too slow can step
down to TinyASR where it stepped down to Whisper Base before.

## How it runs

- In the speech process (`src/main/parakeet-asr-host.ts`), as a small Node-API addon, `native/tinyasr-core`, built from
  the library's source at one pinned commit. The app's noise front, filter for faint audio and
  correction of terms are used as for the other engines. Custom vocabulary goes to the library as context phrases.
- One finished window at a time, as the app already cuts them, beam 4, no silence added. A window that passed the app's
  silence check and came back empty is tried once more with beam 1. These numbers stand together in `TINYASR_TUNING`
  (`src/main/tiny-asr-host-engine.ts`). If it is still empty, it is tried a last time with half a second of silence
  before and after it: in the app, a window that began inside a sentence came back empty without it, and the last
  sentence of a turn was missing from the transcript.

## Language

The library needs exactly one language for each window, and no model file holds both English and French.

| Setting | What Métis does |
|---|---|
| A fixed meeting language that TinyASR knows | Its file, that language |
| Automatic | The files for English and French, the file for the computer's language when TinyASR knows it, and the language detector. Only these languages are candidates |
| A language TinyASR does not know | Whisper does the meeting, by the path Cohere uses for such a language |

With "Automatic", the language is detected on finished windows and on interim windows of 1.8 s or more. A shorter
window, and one the detector does not answer for, keeps the last language of the same side of the call ("you" and "them"
are kept apart). Before the first answer it is the computer's language when that is a candidate, else English. An empty
language never reaches the library, and an error is never turned into an empty text, which the transcript would read as
silence.

## Files

Downloaded, never part of an installer, from `huggingface.co`, repository `TelegramMessenger/TinyASR`, at a pinned
commit, each with a pinned size and SHA-256 (`src/shared/tinyasr-packs.ts`). The packed `.gz` file stays on disk as it
was downloaded and is unpacked in memory by the speech process. Folder: `<userData>/tinyasr/tinyasr-v1/`.

"Automatic" on an English or French computer is four files, 70,291,291 bytes:

| File | Bytes | What it is |
|---|---|---|
| `en-es-it-pt.tzf.gz` | 32,201,841 | English (with Spanish, Italian, Portuguese) |
| `fr-de.tzf.gz` | 32,274,593 | French (with German) |
| `silero_vad.onnx.gz` | 1,936,861 | Finds speech (Silero, MIT) |
| `tinylid.bin.gz` | 3,877,996 | Tells languages apart |

One fixed language needs its file and the speech finder. Another language file is 30 to 40 MB.

## Measured

Measured on 2026-12-30 on three hosted Windows PCs limited to two processors, in the speech process of the app. The
windows were cut, and an empty one tried again, as the app does it (GitHub run 52808731052). Read speech is FLEURS, ten
minutes per language and machine, other sentences on each. The meeting is ten minutes of a real English one (AMI
ES2004a) with non-native and overlapping speech, the same on each machine. All figures are sums over the three.

| | TinyASR | Whisper Base | Parakeet |
|---|---|---|---|
| Wrong words, read English / French | 13.6 / 12.7 % | 17.6 / 40.4 % | 13.1 / 11.4 % |
| Wrong words, real English meeting | 33.4 % | 39.3 % | 22.1 % |
| Words in lost passages (ten or more, mostly in a row): read English, read French, meeting | 12 of 3,763, 41 of 4,408, 462 of 3,576 | 0, 227, 382 | 83, 32, 132 |
| Speech windows that came back empty: read English, read French, meeting | 34 of 391, 23 of 365, 72 of 357 | 0, 0, 0 | 32, 13, 7 |
| Seconds of work for a second of speech, English / French, slowest machine | 0.05 / 0.06 | 0.18 / 0.23 | 0.21 / 0.16 |
| Longest single window | 0.8 s | 1.9 s | 5.3 s |
| Highest memory of the speech process | 301 MB | 548 MB | 950 MB |

- On "Automatic", with the detector choosing between English and French, TinyASR had 13.6 / 12.9 % wrong words, 33.5 % in
  the meeting, and 337 MB. It took 3 of 391 English windows for French and 11 of 365 French ones for English.
- Trying an empty window again brought text back for 29 of 158.
- Silence, soft noise and a tone gave no text in any of 540 windows.
- With AVX switched off TinyASR needed 0.20 / 0.27 s for a second of speech, at most 2.9 s for one window, with the same
  accuracy.

Limits of these figures:

- The processors were server processors, faster than a weak laptop. Read the ratios, not the seconds.
- TinyASR still leaves a piece of speech without text now and then: about 9 % of the English windows and 6 % of the
  French ones, nearly all shorter than 2.5 seconds, and 20 % in the meeting. In that meeting it lost more words in long
  passages than Whisper Base, with fewer wrong words in all. On 37 seconds of clear English speech Whisper Base had 2 wrong words of 122 and TinyASR 3.
- Cohere was not measured again. In an earlier, smaller run of the same kind (52760166767) it had 7.4 / 8.2 % wrong
  words and 25.9 % in the meeting.
- A real old processor, a real weak laptop, macOS, mixed languages in one sentence, a French meeting and vocabulary
  biasing were not measured.

## When it cannot run

| What happens | What the person gets |
|---|---|
| The addon is missing | The cards say that it cannot run; the meeting runs on Whisper |
| The addon is blocked from loading, or a file is damaged | Métis loads the files once after start and after a download. When that fails, TinyASR counts as unable to run until the app ends or the model is removed: the cards say so, Whisper Base is fetched, and meetings and dictation run on it |
| The meeting language is one TinyASR does not know | Whisper |
| The meeting language is changed during a meeting | The speech waits while the files of the new language are downloaded and loaded. When they cannot be had, the meeting goes on with Whisper |
| Not all files are here when a meeting starts | It runs on the lighter model already here, says that the chosen one was not ready, and the download starts |
| A download fails or a checksum is wrong | The file is not used; the card says that the download failed |
| The company blocks speech downloads or `huggingface.co` | Nothing is downloaded |

The addon is a native library and is not signed on its own, also in a signed release: an application control rule for
unsigned libraries can block it. A library failure is turned into a rejected call and must never end the speech process.
