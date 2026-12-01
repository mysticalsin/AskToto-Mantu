/**
 * Synthetic lines for the accuracy corpus. Voices are macOS speech synthesis.
 * No person, no meeting, and no customer name appears here.
 */

const EN_CLEAN =
  'The team will meet on Monday morning to review the plan for the week. ' +
  'Please bring the latest notes and the list of open questions. ' +
  'We will decide what to finish first and what can wait until Friday. ' +
  'After the meeting, send a short summary to the group so everyone can see the same next steps. ' +
  'Leave time for questions at the end.'

const EN_UK =
  'Good morning. The workshop starts at nine and runs until noon. ' +
  'We will walk through the agenda, answer questions, and agree the actions before lunch. ' +
  'Please arrive a few minutes early so we can begin on time. ' +
  'Tea and coffee will be ready in the room next door. ' +
  'Bring a pen if you want to mark the printed agenda.'

const EN_AU =
  'Thanks for joining the working session this afternoon. ' +
  'We will look at the schedule, the open risks, and the handoff for next week. ' +
  'Please keep the update short and name the one thing you need from the group. ' +
  'We will stop on time so the next room can set up. ' +
  'A written note will follow before the end of the day.'

const EN_IN =
  'Welcome. Today we will check the status of each work item and the plan for the release. ' +
  'Please say if a date has moved and what the new date is. ' +
  'We will note the decisions in the shared board and read them back before we close. ' +
  'If a topic needs more time, we will park it and return tomorrow morning.'

const FR_CLEAN =
  'Bonjour. Notre équipe se réunit lundi matin pour revoir le plan de la semaine. ' +
  'Apportez les notes récentes et la liste des questions ouvertes. ' +
  'Nous déciderons ce qui doit finir en premier et ce qui peut attendre vendredi. ' +
  'Après la réunion, envoyez un court résumé au groupe afin que tout le monde voie les mêmes étapes. ' +
  'Gardez un moment pour les questions à la fin.'

const FR_CA =
  'Bonjour. La rencontre commence à neuf heures et se termine à midi. ' +
  "Nous allons passer l'ordre du jour, répondre aux questions et choisir les prochaines étapes avant le repas. " +
  "Arrivez quelques minutes en avance pour que nous puissions commencer à l'heure. " +
  'Le café est prêt dans la pièce à côté. ' +
  'Un court compte rendu suivra dans la journée.'

export const BASE_CLIPS = [
  {
    id: 'en-us-clean',
    voice: 'Samantha (English (US))',
    rate: 170,
    category: 'clean-en',
    lang: 'en',
    smoke: true,
    spoken: EN_CLEAN,
    reference: EN_CLEAN
  },
  {
    id: 'en-uk-clean',
    voice: 'Daniel (English (UK))',
    rate: 170,
    category: 'clean-en',
    lang: 'en',
    smoke: true,
    spoken: EN_UK,
    reference: EN_UK
  },
  {
    id: 'en-au-clean',
    voice: 'Karen',
    rate: 170,
    category: 'clean-en',
    lang: 'en',
    smoke: false,
    spoken: EN_AU,
    reference: EN_AU
  },
  {
    id: 'en-in-clean',
    voice: 'Tara',
    rate: 165,
    category: 'clean-en',
    lang: 'en',
    smoke: false,
    spoken: EN_IN,
    reference: EN_IN
  },
  {
    id: 'fr-fr-clean',
    voice: 'Thomas (French (France))',
    rate: 165,
    category: 'clean-fr',
    lang: 'fr',
    smoke: true,
    spoken: FR_CLEAN,
    reference: FR_CLEAN
  },
  {
    id: 'fr-ca-clean',
    voice: 'Amélie (French (Canada))',
    rate: 165,
    category: 'clean-fr',
    lang: 'fr',
    smoke: true,
    spoken: FR_CA,
    reference: FR_CA
  },
  {
    id: 'en-us-numbers',
    voice: 'Samantha (English (US))',
    rate: 165,
    category: 'numbers-dates',
    lang: 'en',
    smoke: false,
    spoken:
      'The invoice is number four thousand two hundred and eighteen. ' +
      'Please pay twenty three thousand five hundred dollars by the twenty third of March ' +
      'twenty twenty six. ' +
      'The first reminder went out on the fifth of January, and the second on the twelfth of February. ' +
      'Call extension four zero two if the line is busy. The late fee is three point five percent.',
    reference:
      'The invoice is number 4218. ' +
      'Please pay 23500 dollars by the 23rd of March 2026. ' +
      'The first reminder went out on the 5th of January, and the second on the 12th of February. ' +
      'Call extension 402 if the line is busy. The late fee is 3.5 percent.'
  },
  {
    id: 'en-uk-dates',
    voice: 'Daniel (English (UK))',
    rate: 165,
    category: 'numbers-dates',
    lang: 'en',
    smoke: false,
    spoken:
      'The workshop is booked for the fourteenth of April twenty twenty six, from nine until twelve. ' +
      'We need twenty two chairs and three spare tables. ' +
      'The deposit of one hundred and fifty pounds is due on the second of March. ' +
      'Please confirm the room number four zero eight before Friday.',
    reference:
      'The workshop is booked for the 14th of April 2026, from 9 until 12. ' +
      'We need 22 chairs and 3 spare tables. ' +
      'The deposit of 150 pounds is due on the 2nd of March. ' +
      'Please confirm the room number 408 before Friday.'
  },
  {
    id: 'fr-fr-numbers',
    voice: 'Thomas (French (France))',
    rate: 160,
    category: 'numbers-dates',
    lang: 'fr',
    smoke: false,
    spoken:
      'La facture porte le numéro quatre mille deux cent dix huit. ' +
      'Merci de payer vingt trois mille cinq cents euros avant le vingt trois mars deux mille vingt six. ' +
      'Le premier rappel est parti le cinq janvier et le second le douze février. ' +
      'Le poste est le quatre zero deux. Les frais font trois virgule cinq pour cent.',
    reference:
      'La facture porte le numéro 4218. ' +
      'Merci de payer 23500 euros avant le 23 mars 2026. ' +
      'Le premier rappel est parti le 5 janvier et le second le 12 février. ' +
      'Le poste est le 402. Les frais font 3.5 pour cent.'
  },
  {
    id: 'fr-ca-numbers',
    voice: 'Amélie (French (Canada))',
    rate: 160,
    category: 'numbers-dates',
    lang: 'fr',
    smoke: false,
    spoken:
      'La rencontre du quatorze avril deux mille vingt six dure de neuf heures à midi. ' +
      'Il nous faut vingt deux chaises et trois tables de plus. ' +
      "L'acompte de cent cinquante dollars est dû le deux mars. " +
      'Confirmez la salle quatre zero huit avant vendredi.',
    reference:
      'La rencontre du 14 avril 2026 dure de 9 heures à midi. ' +
      'Il nous faut 22 chaises et 3 tables de plus. ' +
      "L'acompte de 150 dollars est dû le 2 mars. " +
      'Confirmez la salle 408 avant vendredi.'
  },
  {
    id: 'en-us-email',
    voice: 'Samantha (English (US))',
    rate: 165,
    category: 'emails-acronyms',
    lang: 'en',
    smoke: false,
    spoken:
      'Send the file to notes at mantu dot example before the Teams call. ' +
      'The project name is Métis and the workspace is Dust. ' +
      'The board lives in Azure DevOps under the same team. ' +
      'Copy the Mantu channel when the summary is ready, and keep the subject line short.',
    reference:
      'Send the file to notes@mantu.example before the Teams call. ' +
      'The project name is Métis and the workspace is Dust. ' +
      'The board lives in Azure DevOps under the same team. ' +
      'Copy the Mantu channel when the summary is ready, and keep the subject line short.'
  },
  {
    id: 'fr-fr-email',
    voice: 'Thomas (French (France))',
    rate: 160,
    category: 'emails-acronyms',
    lang: 'fr',
    smoke: false,
    spoken:
      "Envoyez le fichier à notes arobase mantu point example avant l'appel Teams. " +
      "Le projet s'appelle Métis et l'espace de travail s'appelle Dust. " +
      'Le tableau est dans Azure DevOps pour la même équipe. ' +
      'Mettez le canal Mantu en copie quand le résumé est prêt.',
    reference:
      "Envoyez le fichier à notes@mantu.example avant l'appel Teams. " +
      "Le projet s'appelle Métis et l'espace de travail s'appelle Dust. " +
      'Le tableau est dans Azure DevOps pour la même équipe. ' +
      'Mettez le canal Mantu en copie quand le résumé est prêt.'
  },
  {
    id: 'en-in-jargon',
    voice: 'Rishi (English (India))',
    rate: 165,
    category: 'jargon',
    lang: 'en',
    smoke: false,
    spoken:
      'The sprint review covers the backlog, the pull request, and the deployment pipeline. ' +
      'We will check the latency budget, the offline cache, and the retry ladder before we ship the build. ' +
      'Please flag any blocker on the board so the squad can pick it up today. ' +
      'The hotfix branch stays frozen until the smoke test is green.',
    reference:
      'The sprint review covers the backlog, the pull request, and the deployment pipeline. ' +
      'We will check the latency budget, the offline cache, and the retry ladder before we ship the build. ' +
      'Please flag any blocker on the board so the squad can pick it up today. ' +
      'The hotfix branch stays frozen until the smoke test is green.'
  },
  {
    id: 'en-uk-jargon',
    voice: 'Daniel (English (UK))',
    rate: 170,
    category: 'jargon',
    lang: 'en',
    smoke: false,
    spoken:
      'Please rebase the branch, rerun the contract tests, and attach the bench report to the ticket. ' +
      'The feature flag stays off in production until the rollout note is approved. ' +
      'We will watch the error budget during the canary and roll back if the curve moves. ' +
      'Write the decision in the log so the next shift can see it.',
    reference:
      'Please rebase the branch, rerun the contract tests, and attach the bench report to the ticket. ' +
      'The feature flag stays off in production until the rollout note is approved. ' +
      'We will watch the error budget during the canary and roll back if the curve moves. ' +
      'Write the decision in the log so the next shift can see it.'
  },
  {
    id: 'fr-fr-jargon',
    voice: 'Jacques',
    rate: 160,
    category: 'jargon',
    lang: 'fr',
    smoke: false,
    spoken:
      'La revue de sprint couvre le backlog, la demande de fusion, et le pipeline de déploiement. ' +
      "Nous vérifierons le budget de latence, le cache hors ligne, et l'échelle de reprise avant la livraison. " +
      "Signalez tout blocage sur le tableau pour que l'équipe le prenne aujourd'hui. " +
      "La branche de correctif reste gelée tant que le test de fumée n'est pas vert.",
    reference:
      'La revue de sprint couvre le backlog, la demande de fusion, et le pipeline de déploiement. ' +
      "Nous vérifierons le budget de latence, le cache hors ligne, et l'échelle de reprise avant la livraison. " +
      "Signalez tout blocage sur le tableau pour que l'équipe le prenne aujourd'hui. " +
      "La branche de correctif reste gelée tant que le test de fumée n'est pas vert."
  },
  {
    id: 'fr-ca-jargon',
    voice: 'Amélie (French (Canada))',
    rate: 160,
    category: 'jargon',
    lang: 'fr',
    smoke: false,
    spoken:
      'On va rebaser la branche, relancer les tests de contrat, et joindre le rapport au billet. ' +
      "Le drapeau de fonction reste fermé en production tant que la note de déploiement n'est pas acceptée. " +
      "On surveille le budget d'erreurs pendant le canari et on revient en arrière si la courbe bouge. " +
      'Écrivez la décision dans le journal pour la prochaine équipe.',
    reference:
      'On va rebaser la branche, relancer les tests de contrat, et joindre le rapport au billet. ' +
      "Le drapeau de fonction reste fermé en production tant que la note de déploiement n'est pas acceptée. " +
      "On surveille le budget d'erreurs pendant le canari et on revient en arrière si la courbe bouge. " +
      'Écrivez la décision dans le journal pour la prochaine équipe.'
  },
  {
    id: 'en-us-fast',
    voice: 'Flo (English (US))',
    rate: 230,
    category: 'fast',
    lang: 'en',
    smoke: false,
    spoken:
      'Quick update before we switch rooms. The draft is done, the figures are in, and the summary is two pages. ' +
      'Please read the first page only, mark the line you disagree with, and send that line back today. ' +
      'We will not reopen the whole document in the next meeting. ' +
      'If a number looks wrong, say which table it came from so we can fix that cell and nothing else.',
    reference:
      'Quick update before we switch rooms. The draft is done, the figures are in, and the summary is two pages. ' +
      'Please read the first page only, mark the line you disagree with, and send that line back today. ' +
      'We will not reopen the whole document in the next meeting. ' +
      'If a number looks wrong, say which table it came from so we can fix that cell and nothing else.'
  },
  {
    id: 'en-au-fast',
    voice: 'Karen',
    rate: 230,
    category: 'fast',
    lang: 'en',
    smoke: false,
    spoken:
      'Short version. The build is green, the notes are filed, and the handoff is on the shared drive. ' +
      'Please check your own section, fix the typos you see, and leave the structure alone. ' +
      'We ship tomorrow morning if nobody raises a blocker by six tonight. ' +
      'Reply on the thread, not in a new chat, so the decision stays in one place.',
    reference:
      'Short version. The build is green, the notes are filed, and the handoff is on the shared drive. ' +
      'Please check your own section, fix the typos you see, and leave the structure alone. ' +
      'We ship tomorrow morning if nobody raises a blocker by six tonight. ' +
      'Reply on the thread, not in a new chat, so the decision stays in one place.'
  },
  {
    id: 'fr-fr-fast',
    voice: 'Thomas (French (France))',
    rate: 220,
    category: 'fast',
    lang: 'fr',
    smoke: false,
    spoken:
      'Version courte. Le brouillon est prêt, les chiffres sont dedans, et le résumé tient sur deux pages. ' +
      "Lisez seulement la première page, marquez la ligne qui ne va pas, et renvoyez cette ligne aujourd'hui. " +
      'Nous ne rouvrirons pas tout le document à la prochaine réunion. ' +
      "Si un nombre semble faux, dites de quel tableau il vient pour corriger cette cellule et rien d'autre.",
    reference:
      'Version courte. Le brouillon est prêt, les chiffres sont dedans, et le résumé tient sur deux pages. ' +
      "Lisez seulement la première page, marquez la ligne qui ne va pas, et renvoyez cette ligne aujourd'hui. " +
      'Nous ne rouvrirons pas tout le document à la prochaine réunion. ' +
      "Si un nombre semble faux, dites de quel tableau il vient pour corriger cette cellule et rien d'autre."
  },
  {
    id: 'fr-ca-fast',
    voice: 'Eddy (French (Canada))',
    rate: 220,
    category: 'fast',
    lang: 'fr',
    smoke: false,
    spoken:
      'En bref. La version est verte, les notes sont rangées, et le relais est sur le disque partagé. ' +
      'Vérifiez votre partie, corrigez les fautes que vous voyez, et laissez la structure tranquille. ' +
      "On livre demain matin si personne ne signale un blocage d'ici six heures. " +
      'Répondez dans le fil, pas dans une nouvelle discussion, pour garder la décision au même endroit.',
    reference:
      'En bref. La version est verte, les notes sont rangées, et le relais est sur le disque partagé. ' +
      'Vérifiez votre partie, corrigez les fautes que vous voyez, et laissez la structure tranquille. ' +
      "On livre demain matin si personne ne signale un blocage d'ici six heures. " +
      'Répondez dans le fil, pas dans une nouvelle discussion, pour garder la décision au même endroit.'
  },
  {
    id: 'mixed-en-fr',
    voice: 'Samantha (English (US))',
    rate: 170,
    category: 'code-switch',
    lang: 'mix',
    smoke: false,
    parts: [
      {
        voice: 'Samantha (English (US))',
        rate: 170,
        spoken: 'The summary is ready for the group. Please read it before Monday and send your edits in one note.'
      },
      {
        voice: 'Thomas (French (France))',
        rate: 165,
        spoken:
          "Le résumé est prêt pour le groupe. " +
          "Merci de le lire avant lundi et d'envoyer vos corrections dans une seule note."
      }
    ],
    reference:
      'The summary is ready for the group. Please read it before Monday and send your edits in one note. ' +
      "Le résumé est prêt pour le groupe. Merci de le lire avant lundi et " +
      "d'envoyer vos corrections dans une seule note."
  },
  {
    id: 'mixed-fr-en',
    voice: 'Amélie (French (Canada))',
    rate: 165,
    category: 'code-switch',
    lang: 'mix',
    smoke: false,
    parts: [
      {
        voice: 'Amélie (French (Canada))',
        rate: 165,
        spoken: 'La note de décision est courte. Elle dit ce qui change, qui le fait, et pour quelle date.'
      },
      {
        voice: 'Daniel (English (UK))',
        rate: 170,
        spoken: 'The decision note is short. It says what changes, who does it, and by which date.'
      }
    ],
    reference:
      'La note de décision est courte. Elle dit ce qui change, qui le fait, et pour quelle date. ' +
      'The decision note is short. It says what changes, who does it, and by which date.'
  },
  {
    id: 'en-us-acronyms',
    voice: 'Eddy (English (US))',
    rate: 165,
    category: 'emails-acronyms',
    lang: 'en',
    smoke: false,
    spoken:
      'Métis keeps the notes, Mantu owns the program, and Dust holds the workspace. ' +
      'The work items sit in Azure DevOps, and the call itself is on Teams. ' +
      'Say those names the same way each time so the transcript can match them. ' +
      'If a name comes back wrong, leave the audio as it is and fix the term list later.',
    reference:
      'Métis keeps the notes, Mantu owns the program, and Dust holds the workspace. ' +
      'The work items sit in Azure DevOps, and the call itself is on Teams. ' +
      'Say those names the same way each time so the transcript can match them. ' +
      'If a name comes back wrong, leave the audio as it is and fix the term list later.'
  },
  {
    id: 'mixed-en-fr-fast',
    voice: 'Flo (English (US))',
    rate: 220,
    category: 'code-switch',
    lang: 'mix',
    smoke: false,
    parts: [
      {
        voice: 'Flo (English (US))',
        rate: 220,
        spoken: 'We are out of time. Please close your point in one sentence and send the rest in writing.'
      },
      {
        voice: 'Jacques',
        rate: 210,
        spoken: "Nous n'avons plus le temps. Fermez votre point en une phrase et envoyez le reste par écrit."
      }
    ],
    reference:
      'We are out of time. Please close your point in one sentence and send the rest in writing. ' +
      "Nous n'avons plus le temps. Fermez votre point en une phrase et envoyez le reste par écrit."
  }
]

export const NOISE_VARIANTS = [
  { suffix: 'pink-10', kind: 'pink', snrDb: 10, category: 'noise-pink-10', seed: 1101 },
  { suffix: 'pink-0', kind: 'pink', snrDb: 0, category: 'noise-pink-0', seed: 1102 },
  { suffix: 'cafe-10', kind: 'cafe', snrDb: 10, category: 'noise-cafe-10', seed: 1201 },
  { suffix: 'cafe-0', kind: 'cafe', snrDb: 0, category: 'noise-cafe-0', seed: 1202 }
]

export const NOISE_SOURCES = ['en-us-clean', 'fr-fr-clean']
