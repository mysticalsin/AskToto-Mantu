# Speech model choice: the screen

Status: the chooser and the speed check are built. The download behaviour and this screen are not built yet.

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
