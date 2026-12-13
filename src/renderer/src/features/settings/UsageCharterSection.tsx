import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'

interface CharterRow {
  readonly col1: string
  readonly col2: string
  readonly col3?: string
  readonly col4?: string
}

interface CharterBlock {
  readonly id: string
  readonly title: string
  readonly intro?: string
  readonly bullets?: readonly string[]
  readonly headers?: readonly string[]
  readonly rows?: readonly CharterRow[]
  readonly calloutLabel?: string
  readonly calloutCopy?: string
  readonly footnote?: string
}

export const USAGE_CHARTER_TITLE = "Métis : Charte d'usage et cadre de conformité"
export const USAGE_CHARTER_DATE = '3 décembre 2026'
export const USAGE_CHARTER_ORAL_PHRASE =
  "Cette réunion sera transcrite par Métis, l'assistant de prise de notes d'Amaris, pour mon usage personnel. Vous pouvez refuser à tout moment, sans justification : l'enregistrement s'arrêtera."

export const USAGE_CHARTER_SUMMARY =
  'Métis peut être déployé si six prérequis sont en place avant tout enregistrement de réunion réelle : base légale documentée, information et droit de refus de chaque participant, AIPD et registre, durées de conservation, contrats fournisseurs, validation humaine avant toute écriture dans le CRM. Le juridique Mantu (Manuel Hierry) a validé le principe le 18/11 ; la France attend la consultation du CSE du 16/12.'

export const USAGE_CHARTER_STATUS =
  "Statut : projet de charte rédigé à partir de l'avis juridique du 18/11, du plan de déploiement du 27/11 et des échanges RH du 03/12. À valider par Manuel Hierry (juridique / DPO), Saïda Kriem (CSE France), Claire Raynaud (RH groupe) et Tony Walteur (propriétaire de la solution)."

export const USAGE_CHARTER_BLOCKS: readonly CharterBlock[] = [
  {
    id: 'scope',
    title: '1. Objet et périmètre',
    intro:
      "Métis est un assistant de réunion interne : il enregistre et transcrit les réunions Teams où l'utilisateur l'invite, constitue une base personnelle et privée de ses réunions, interrogeable comme un LLM, et propose des comptes rendus et, à terme, des mises à jour du CRM validées par l'utilisateur. C'est ce qui le distingue de la transcription Teams.",
    headers: ['Élément', 'Dans le périmètre', 'Hors périmètre'],
    rows: [
      {
        col1: 'Utilisateurs',
        col2: 'Business staff Amaris de Manager à Directeur, Account / Sales, Presales & Bid, Delivery (Amaris uniquement), environ 433 personnes',
        col3: 'Autres marques Mantu, fonctions support, consultants en mission'
      },
      {
        col1: 'Réunions',
        col2: "Réunions Teams auxquelles l'utilisateur participe (internes et externes, impliquant réunions client, candidats)",
        col3: "Réunions où l'utilisateur est absent, ou où l'utilisateur a refusé que la solution se connecte."
      },
      {
        col1: 'Fonctions',
        col2: 'Actuelles : Transcription, résumé, recherche dans son propre historique. Futures : Proposition de complétion dans les champs du CRM',
        col3: "Analyse d'émotions, évaluation de personnes, enregistrement hors Teams."
      },
      {
        col1: 'Version couverte',
        col2: 'Fonctions décrites au juridique le 13/10 et revues le 18/11',
        col3: 'Toute nouvelle fonction, tout nouveau fournisseur ou hébergement : nouvelle revue juridique'
      }
    ],
    footnote: "La charte s'applique dès la phase de test (panel d'environ 20 personnes depuis le 03/12)."
  },
  {
    id: 'roles',
    title: '2. Qui : rôles et responsabilités',
    intro:
      "Chaque obligation a un porteur nommé ; l'utilisateur reste responsable de chaque enregistrement qu'il déclenche.",
    headers: ['Rôle', 'Qui', 'Responsabilités'],
    rows: [
      {
        col1: 'Responsable de traitement',
        col2: "Entité employeur Amaris de l'utilisateur",
        col3: 'Porte la conformité RGPD du traitement dans son pays'
      },
      {
        col1: 'Pilotage déploiement',
        col2: 'Sarah Martinage (Chief of Staff)',
        col3: "Charte, note d'information, coordination, pilotage"
      },
      {
        col1: 'Propriétaire de la solution',
        col2: 'Mantu',
        col3: 'Gouvernance produit'
      },
      {
        col1: 'Référent technique et sécurité',
        col2: 'Thomas Berbessou (AI Officer)',
        col3: 'Revue cyber, accès, hébergement, accès du juridique au code, fonctions, paramétrage, fournisseurs, journalisation, support utilisateurs'
      },
      {
        col1: 'Juridique',
        col2: 'Manuel Hierry (juridique Mantu)',
        col3: 'Base légale, AIPD, registre, contrats fournisseurs (DPA), droits des personnes'
      },
      {
        col1: 'RH et relations sociales',
        col2: 'Saïda Kriem (DRH, interlocuteur pour CSE France)',
        col3: 'Consultation du CSE, cohérence avec les règles RH, note aux salariés'
      },
      {
        col1: 'Managers',
        col2: 'Tous les managers du périmètre',
        col3: "Faire respecter la charte ; ne jamais exiger l'accès aux bases de leurs équipes"
      },
      {
        col1: 'Utilisateurs',
        col2: 'Chaque personne du périmètre',
        col3: "Annoncer l'enregistrement, respecter les refus, valider avant diffusion ou CRM"
      },
      {
        col1: 'Participant enregistré',
        col2: 'Collaborateur interne, client, partenaire',
        col3: 'Est informé ; peut refuser à tout moment, sans justification ni conséquence'
      }
    ]
  },
  {
    id: 'allowed',
    title: '3. Usages autorisés',
    intro:
      'Ces usages sont ouverts à tout utilisateur du périmètre, dès lors que les règles de la section 6 sont respectées.',
    headers: ['Usage', 'Qui', 'Comment', 'Finalité'],
    rows: [
      {
        col1: 'Transcrire et résumer ses réunions internes de travail',
        col2: 'Tout utilisateur du périmètre',
        col3: 'Métis visible, annonce au démarrage, aucun refus exprimé',
        col4: 'Ne plus prendre de notes à la main, ne rien perdre des décisions'
      },
      {
        col1: 'Transcrire ses réunions clients ou prospects',
        col2: 'Sales, Account, Presales & Bid, Delivery, Managers',
        col3: "Information du client à l'oral et dans le chat au démarrage ; arrêt immédiat en cas de refus",
        col4: 'Suivi commercial, préparation de propositions'
      },
      {
        col1: 'Interroger son historique de réunions',
        col2: "L'utilisateur, sur ses seules réunions",
        col3: 'Interface Métis, base personnelle et privée',
        col4: 'Retrouver un engagement, une décision, un besoin client'
      },
      {
        col1: 'Préparer un compte rendu ou un mail de suivi',
        col2: "L'utilisateur, sur ses seules réunions",
        col3: 'Relu et corrigé par lui avant tout envoi',
        col4: 'Accélérer le suivi après réunion'
      },
      {
        col1: 'Proposer des mises à jour du CRM',
        col2: "L'utilisateur, sur ses seules réunions",
        col3: 'Validation humaine requise',
        col4: 'Fiabiliser le CRM et éviter les ressaisies'
      },
      {
        col1: 'Tester la solution',
        col2: 'Panel pilote (AI Ambassadors)',
        col3: 'Mêmes règles que le déploiement',
        col4: 'Valider avant chaque vague'
      }
    ]
  },
  {
    id: 'framed',
    title: "4. Usages encadrés, à s'approprier",
    intro: 'Ces usages sont possibles, mais seulement si la condition est remplie ; à défaut, ils sont interdits.',
    headers: ['Usage', 'Condition', 'Garde-fou'],
    rows: [
      {
        col1: 'Partager un compte rendu ou un extrait',
        col2: 'Destinataires limités aux participants ou aux personnes qui travaillent sur le dossier',
        col3: 'Jamais la transcription brute intégrale hors participants'
      },
      {
        col1: 'Réunions avec des externes non clients (candidats, partenaires, freelances, fournisseurs)',
        col2: 'Même information et même droit de refus que pour un client',
        col3: "Ne pas enregistrer si un accord de confidentialité l'exclut"
      },
      {
        col1: 'Connexion aux outils internes (CRM, ABC, Atlas)',
        col2: 'Prévue dans une version ultérieure',
        col3: "Nouvelle revue juridique et mise à jour de l'AIPD avant activation"
      }
    ]
  },
  {
    id: 'prohibited',
    title: '5. Usages interdits',
    intro: "Ces usages sont exclus sans exception ; leur constat déclenche la procédure d'incident de la section 8.",
    headers: ['Interdit', 'Raison'],
    rows: [
      {
        col1: 'Enregistrer malgré un refus',
        col2: "Obligation d'information (RGPD art. 13) ; enregistrement à l'insu sanctionné pénalement en France"
      },
      {
        col1: 'Évaluer, noter, surveiller ou sanctionner un salarié à partir de Métis',
        col2: 'Un outil d’évaluation devient « à haut risque » (AI Act) ; information préalable des salariés obligatoire (Code du travail)'
      },
      {
        col1: 'Analyser les émotions, le ton ou la voix des participants',
        col2: 'Interdit sur le lieu de travail (AI Act, art. 5)'
      },
      {
        col1: "Accéder aux transcriptions d'un collègue ou de son équipe, y compris pour un manager",
        col2: "La base est personnelle et privée ; finalité limitée à l'utilisateur"
      },
      {
        col1: 'Enregistrer entretiens annuels, disciplinaires, de recrutement, réunions avec le CSE ou les syndicats, échanges sur la santé ou la vie privée',
        col2: 'Données sensibles (RGPD art. 9) et protection des représentants du personnel'
      },
      {
        col1: 'Saisir dans le CRM des données sensibles (santé, opinions, appartenance syndicale)',
        col2: "Interdit par le RGPD (art. 9) ; filtrage prévu par l'avis juridique"
      },
      {
        col1: "Enregistrer une réunion dont le client a refusé l'enregistrement ou qui relève d'un accord de confidentialité",
        col2: 'Engagement contractuel client'
      },
      {
        col1: "Copier des transcriptions vers un outil d'IA non autorisé ou un compte personnel",
        col2: 'Perte de maîtrise des données ; contrats fournisseurs contournés'
      },
      {
        col1: 'Utiliser les données pour entraîner un modèle',
        col2: 'Exclu par les contrats fournisseurs (DPA)'
      },
      {
        col1: "Enregistrer hors Teams (téléphone, réunion physique captée à l'insu)",
        col2: "Hors périmètre de l'avis juridique"
      }
    ]
  },
  {
    id: 'process',
    title: '6. Comment : information, droit de refus, déroulé en réunion',
    intro:
      "La base légale retenue par le juridique est l'intérêt légitime, documenté par un test de mise en balance, et non le consentement des salariés, qui n'est pas considéré comme libre dans une relation de travail. Ce qui est obligatoire, c'est l'information de chaque participant et un droit de refus simple, journalisé.",
    bullets: [
      "Avant la réunion : l'organisateur ajoute Métis ; l'invitation le mentionne (phrase type ci-dessous).",
      "Au démarrage : Métis apparaît comme participant visible ; un message propose « accepter / refuser » ; l'utilisateur l'annonce aussi à l'oral, en particulier aux externes.",
      "En cas de refus : Métis s'arrête ou quitte la réunion, sans justification demandée ni conséquence pour la personne ; le refus est journalisé.",
      "Pendant la réunion : l'utilisateur met Métis en pause dès qu'un sujet sensible est abordé (RH, santé).",
      "Après la réunion : la transcription n'est visible que par l'utilisateur ; tout compte rendu est relu avant diffusion ; toute donnée CRM est validée avant écriture.",
      "Information des salariés : une note d'information et la présente charte sont diffusées avant chaque vague. En France, le CSE de chaque entité concernée est informé et consulté avant tout déploiement au-delà du pilote."
    ],
    calloutLabel: "Phrase type pour l'invitation et l'annonce orale",
    calloutCopy: USAGE_CHARTER_ORAL_PHRASE
  },
  {
    id: 'retention',
    title: '7. Données : conservation, accès, sécurité',
    intro:
      "Les durées ci-dessous sont celles proposées par le juridique le 18/11 ; elles sont définitives une fois validées dans l'AIPD.",
    headers: ['Donnée', 'Durée de conservation', 'Accès'],
    rows: [
      {
        col1: 'Audio',
        col2: 'Supprimé après validation de la transcription, au plus tard sous 30 jours',
        col3: 'Aucun accès humain hors incident'
      },
      { col1: 'Transcriptions et résumés', col2: '6 mois', col3: "L'utilisateur seul" },
      {
        col1: 'Données CRM prospects et clients',
        col2: '3 ans après le dernier contact',
        col3: 'Habilitations CRM habituelles'
      },
      {
        col1: 'Données CRM candidats',
        col2: '2 ans (politique groupe : 4 ans, à aligner ou justifier)',
        col3: 'Habilitations CRM habituelles'
      },
      {
        col1: 'Journal des informations et des refus',
        col2: "Durée à fixer dans l'AIPD",
        col3: 'Propriétaire de la solution, DPO'
      }
    ],
    bullets: [
      "Fournisseurs de modèles : contrat de traitement (DPA) signé avec chaque fournisseur, interdisant l'entraînement sur nos données ; hébergement dans l'Union européenne privilégié. Le choix du modèle est DeepSeek ; un modèle hébergé hors UE impose une analyse de transfert avant usage.",
      "Traçabilité : chaque entrée CRM renvoie à la réunion d'origine, pour répondre aux demandes d'accès ou d'effacement.",
      'Filtrage : les données sensibles sont filtrées et jamais transférées vers le CRM.',
      "Droits des personnes : toute demande (accès, effacement, opposition) est transmise au DPO, qui répond dans le délai légal d'un mois."
    ]
  },
  {
    id: 'governance',
    title: '8. Gouvernance, contrôle et incidents',
    intro:
      'La charte est revue à chaque nouvelle fonction ou nouveau fournisseur, et au plus tard trois mois après la dernière vague de déploiement.',
    bullets: [
      "Incident (enregistrement sans information, refus ignoré, fuite de transcription) : l'utilisateur ou le témoin le signale sous 24 h à Tony Walteur et au DPO ; le DPO décide d'une notification à la CNIL, obligatoire sous 72 h en cas de violation de données à risque.",
      "Mesures immédiates : suppression des enregistrements concernés, suspension de l'accès de l'utilisateur si nécessaire.",
      "Sanctions : un manquement à la charte relève du règlement intérieur de l'entité employeur.",
      'Évolutions : toute nouvelle fonction, connexion ou fournisseur passe par le juridique avant le développement, comme demandé par Manuel Hierry le 12/11.'
    ]
  }
]

/**
 * Settings > Privacy > Data handling: full official "Métis : Charte d'usage et cadre de conformité"
 * with collapsible sections and one-click copy for the meeting notice phrase.
 */
export function UsageCharterSection(): JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [copiedPhrase, setCopiedPhrase] = useState(false)

  const toggle = (id: string): void => {
    setExpanded((cur) => (cur === id ? null : id))
  }

  const copyPhrase = (): void => {
    try {
      void navigator.clipboard?.writeText(USAGE_CHARTER_ORAL_PHRASE)
      setCopiedPhrase(true)
      window.setTimeout(() => setCopiedPhrase(false), 1800)
    } catch {
      /* clipboard unavailable in headless render */
    }
  }

  return (
    <div className="flex flex-col gap-2.5" data-usage-charter>
      <div className="rounded-[var(--cl-radius)] border border-[var(--cl-border)] bg-[var(--color-chip-wash-quiet)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">{USAGE_CHARTER_TITLE}</div>
          <span className="rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
            {USAGE_CHARTER_DATE}
          </span>
        </div>
        <p className="mt-1.5 mb-0 text-[12px] leading-relaxed text-[color:var(--cl-foreground)]">
          {USAGE_CHARTER_SUMMARY}
        </p>
        <p className="mt-1.5 mb-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {USAGE_CHARTER_STATUS}
        </p>
      </div>

      <div className="flex flex-col gap-1.5" role="region" aria-label="Charte d'usage sections">
        {USAGE_CHARTER_BLOCKS.map((block) => {
          const open = expanded === block.id
          return (
            <div
              key={block.id}
              className="rounded-[var(--cl-radius)] border border-[var(--cl-border)] bg-[var(--color-chip-wash-quiet)]"
            >
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(block.id)}
                className="no-drag cl-focus flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-[color:var(--cl-foreground)] hover:bg-[var(--color-chip-wash)]"
              >
                <span>{block.title}</span>
                {open ? (
                  <ChevronDown size={13} aria-hidden className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                ) : (
                  <ChevronRight size={13} aria-hidden className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
                )}
              </button>
              {open ? (
                <div className="flex flex-col gap-2 border-t border-[var(--color-hair-soft)] px-3 py-2.5">
                  {block.intro ? (
                    <p className="m-0 text-[12px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
                      {block.intro}
                    </p>
                  ) : null}
                  {block.headers && block.rows ? (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-[var(--color-hair)] text-[color:var(--cl-muted-foreground)]">
                            {block.headers.map((h) => (
                              <th key={h} className="py-1.5 pr-2 font-semibold">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {block.rows.map((row, idx) => (
                            <tr
                              key={`${block.id}-${idx}`}
                              className="border-b border-[var(--color-hair-soft)] last:border-b-0"
                            >
                              <td className="py-1.5 pr-2 align-top font-medium text-[color:var(--cl-foreground)]">
                                {row.col1}
                              </td>
                              <td className="py-1.5 pr-2 align-top text-[color:var(--cl-muted-foreground)]">
                                {row.col2}
                              </td>
                              {block.headers && block.headers.length >= 3 ? (
                                <td className="py-1.5 pr-2 align-top text-[color:var(--cl-muted-foreground)]">
                                  {row.col3 ?? ''}
                                </td>
                              ) : null}
                              {block.headers && block.headers.length >= 4 ? (
                                <td className="py-1.5 align-top text-[color:var(--cl-muted-foreground)]">
                                  {row.col4 ?? ''}
                                </td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  {block.bullets ? (
                    <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[11px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
                      {block.bullets.map((line, idx) => (
                        <li key={`${block.id}-b-${idx}`}>{line}</li>
                      ))}
                    </ul>
                  ) : null}
                  {block.calloutLabel && block.calloutCopy ? (
                    <div className="rounded-md border border-[var(--color-hair)] bg-[var(--color-chip-wash)] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[color:var(--cl-foreground)]">
                          {block.calloutLabel}
                        </span>
                        <button
                          type="button"
                          onClick={copyPhrase}
                          className="no-drag cl-focus inline-flex items-center gap-1 rounded-md border border-[var(--cl-border)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]"
                        >
                          {copiedPhrase ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
                          {copiedPhrase ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <p className="mt-1 mb-0 text-[12px] italic leading-relaxed text-[color:var(--cl-foreground)]">
                        « {block.calloutCopy} »
                      </p>
                    </div>
                  ) : null}
                  {block.footnote ? (
                    <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">{block.footnote}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
