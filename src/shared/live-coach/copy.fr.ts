/** The French of everything a card says during a call. `coachText` in copy.ts picks by the language being spoken. */
export const LIVE_COACH_FR = {
  chips: {
    pace: 'Laisser parler',
    clarity: 'Faire court',
    commitment: 'Fixer une date',
    discovery: 'Creuser',
    next: 'Ensuite',
    close: 'Conclure',
    reference: 'Référence',
    context: 'De vos sources',
    action: 'Action proposée',
    objection: "Répondre à l'objection",
    answer: 'De mémoire',
    risk: 'Risque',
    'next-move': 'Prochaine étape',
    recap: 'Récapituler'
  },
  ask: {
    context: 'Parlez-moi de votre équipe et de son quotidien.',
    pain: "Qu'est-ce qui est le plus difficile aujourd'hui ?",
    impact: "Combien d'heures par semaine cela prend-il ?",
    tools: 'Quels outils utilisez-vous pour cela ?',
    stakeholders: "Qui d'autre participe à la décision ?",
    timeline: 'Pour quand vous le faut-il ?',
    nextStep: "Que faisons-nous ensuite, et d'ici quand ?"
  },
  discoveryWhy: {
    context: "Leur contexte n'a pas été abordé.",
    pain: 'Aucune difficulté citée.',
    impact: 'Aucun chiffre.',
    tools: "Leurs outils n'ont pas été cités.",
    stakeholders: "Personne d'autre n'a été cité.",
    timeline: 'Aucune date.',
    nextStep: 'Aucune prochaine étape.'
  },
  cue: {
    paceMonologue: { say: "Qu'est-ce que cela donne de votre côté ?", why: 'Vous parlez depuis {n} min.' },
    paceShare: { say: "Qu'en pensez-vous ?", why: "C'est surtout vous qui parlez." },
    clarityLong: { say: 'Je le redis plus simplement.', why: 'La question était longue.' },
    clarityCheck: { say: 'Quelle est votre première réaction ?', why: 'Une question courte passe mieux.' },
    commitmentYou: { say: 'Pour quand vous le faut-il ?', why: 'Vous avez promis : {text}' },
    commitmentThem: { say: "Quand pourriez-vous me l'envoyer ?", why: 'Promis en face : {text}' },
    closeTimed: { say: "Avant de finir, qui fait quoi, et d'ici quand ?", why: 'Cinq minutes, aucune suite fixée.' },
    closeUntimed: {
      say: "Avant de finir, qui fait quoi, et d'ici quand ?",
      why: "L'appel se termine sans suite fixée."
    },
    objection: { say: 'Que faudrait-il pour que cela fonctionne ?', why: 'Une réserve mérite réponse.' },
    answer: { say: 'Voici ce que nous avons déjà sur ce point.', why: "C'est dans vos notes." },
    risk: { say: "Nommons le risque avant d'avancer.", why: 'Cela peut changer la suite.' },
    nextMove: { say: 'La suite utile : un responsable et une date.', why: 'Il faut une action concrète.' },
    recap: { say: 'Je récapitule les engagements et les responsables.', why: 'Un récap évite les oublis.' },
    recapUndatedOne: 'Un engagement n’a pas encore de date.',
    recapUndatedMany: '{n} engagements n’ont pas encore de date.',
    recapUndatedWhy: 'Nommez un responsable et une date avant de finir.'
  },
  reflex: {
    pricing: 'Question de prix entendue',
    competitor: 'Concurrent cité',
    security: 'Question de conformité entendue',
    timeline: 'Question de délai entendue',
    question: 'Question directe entendue'
  },
  context: {
    chip: 'De vos notes',
    you: {
      say: 'Avant de continuer, je reviens sur ce que j’avais promis.',
      why: 'Encore ouvert depuis la dernière fois : {text}'
    },
    them: { say: 'La dernière fois, vous aviez pris un point. Où en est-il ?', why: 'Promis en face : {text}' }
  },
  buttons: { done: 'Utilisé', notUseful: 'Passer' },
  copyCue: { label: 'Copier la phrase', copied: 'Copié' },
  pinCue: { label: 'Épingler', pinned: 'Épinglé' },
  askDeeper: { label: 'Creuser' },
  nudgeNow: 'Conseil maintenant',
  nothingNew: 'Rien à ajouter.',
  thenAsk: 'Puis demander',
  nextLabel: 'Question suivante',
  followUps: '{n} suivis gardés pour après l’appel',
  followUpsOne: '1 suivi gardé pour après l’appel',
  idle: 'À l’écoute. Un conseil apparaît quand il est utile.',
  waiting: 'Rien à ajouter pour le moment.',
  consent: {
    text: 'Utiliser le coach en direct pour cette réunion ?',
    goal: 'Votre objectif pour cet appel (facultatif)',
    accept: 'Accepter',
    refuse: 'Refuser'
  }
}
