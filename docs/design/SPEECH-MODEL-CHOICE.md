# Speech model choice: the screen

Status: built (2026-12-23).

## Automatic choice

| This computer | Model |
|---|---|
| 2 cores or 4 GB, or below 4 cores or 8 GB | TinyASR, for English, French or an unknown language; otherwise Whisper Base |
| 4 cores and 8 GB or more | Cohere 2.0 Nano, for English and French; otherwise Whisper Base |
| 6 cores and 16 GB or more | Parakeet v3 |
| Existing installation | Keeps the engine it has |
| Speed check too slow | one step down, never up, and only for a choice Métis made itself |

TinyASR and the reasons for it: [TINYASR-ENGINE.md](TINYASR-ENGINE.md). When it cannot run, Whisper takes the meeting over
as it does for Cohere.

Cohere has no language detection. Measured on 2026-12-23 with the wrong language forced (English on French
speech, French on English speech, one to three word answers, mixed speech; synthetic voices): every output
stayed in the spoken language and word errors stayed below Whisper Base in each group.

## When cloud speech fails

A weak PC never downloads Parakeet as a backup. The selected engine's own model takes the meeting over; when Cohere
cannot run (free memory or disk), Whisper Base is downloaded and takes it over. A PC that already has Parakeet keeps
using it.

## Spanish, Portuguese and German meetings on an English or French computer

Measured on 2026-12-23 (one synthetic voice per language, about 180 words and 8 short answers each). Word errors,
Cohere told English / told French / told the right language, against Whisper Base detecting it:

| Speech | Long text | Short answers |
|---|---|---|
| Spanish | 1.1 / 1.1 / 1.1 %, Whisper 6.5 % | 0 / 0 / 0 %, Whisper 38 % |
| Portuguese | 2.2 / 3.3 / 2.2 %, Whisper 12.6 % | 20 / 33 / 0 %, Whisper 93 % |
| German | 0.6 / 0.6 / 0.6 %, Whisper 4.5 % | 8 / 0 / 0 %, Whisper 38 % |

Cohere told the wrong language stayed in the spoken language on long text and beat Whisper Base in every group, so the
automatic choice stays. Short Portuguese answers slip a little; setting the language removes it.

## A download that failed

Tried again while Métis runs after 1, 5, 15, then every 30 minutes, and at once when the network returns. Never during
a meeting on a weak computer. The card's Try again stays.

## Where

Settings, AI Models: one card group "Speech on this computer". "Speech & dictation" keeps the live controls and links to it. One card per row of `src/shared/speech-model-table.ts`, plus one summary line.

## Card

Name, download size, languages, then one state and its actions. The chosen model carries the "Picked for this computer" badge.

| State | Actions | EN | FR |
|---|---|---|---|
| Not downloaded | Download | Not on this computer (161 MB) | Pas sur cet ordinateur (161 Mo) |
| Downloading | Cancel | Downloading, 42 % | Téléchargement, 42 % |
| Failed | Try again | Download failed: {reason} | Échec du téléchargement : {raison} |
| Downloaded | Use, Remove | Ready to use | Prêt à l'emploi |
| In use | Remove (asks first) | In use | Utilisé |
| Blocked by company | none | Your organization manages this | Géré par votre organisation |

Summary line: EN "Métis picked {model} for this computer." FR "Métis a choisi {model} pour cet ordinateur."

## Warnings

A model that does not fit can still be downloaded. The card says why, in one line. No space on disk also disables Download.

| Problem | EN | FR |
|---|---|---|
| slow | Too slow here for live meetings | Trop lent ici pour les réunions en direct |
| memory, cores, free-memory | May slow this computer down | Peut ralentir cet ordinateur |
| disk | Not enough free disk space | Espace disque insuffisant |
| language-detection | Choose a language: this model cannot detect it | Choisissez une langue : ce modèle ne la détecte pas |
| language | Does not cover your language | Ne couvre pas votre langue |

## Meeting falls behind

One notice in the transcript, once per meeting. EN "The transcript is running behind. A lighter model is available in Settings, AI Models." FR "La transcription prend du retard. Un modèle plus léger est disponible dans Réglages, Modèles d'IA." No automatic switch during a meeting.

The app has no French interface today. The French texts are ready for when it does.
