/**
 * Multilingual (EN / FR / PT) lexicon for the brain retention filter. Pure and deterministic: the post-extraction
 * validator is the authoritative guard, so it never trusts the LLM alone.
 *
 * Matching runs on text folded to lower case with diacritics removed, so every pattern below is written
 * unaccented. Precision comes from CONTEXT, not from bare topic words: "health insurance product", "the union of
 * the two business units" or "a cancer drug trial" are business talk and must survive, whereas "his daughter has
 * cancer", "sick leave" or "she is pregnant" are personal and must go. Each rule is therefore a pattern that needs
 * a personal anchor (possessive, "has / diagnosed with", a membership or identity phrase) or is an unambiguous
 * personal phrase on its own; `unless` suppresses a match followed by a business noun.
 */

export type SensitiveCategory =
  | 'health'
  | 'religion'
  | 'ethnicity'
  | 'politics'
  | 'union'
  | 'sexual'
  | 'genetic'
  | 'biometric'
  | 'criminal'
  | 'pregnancy'
  | 'disability'
  | 'family'
  | 'personal_life'

/** Categories added for interview / recruiting meetings only (D4a): protected characteristics and proxies. */
export type RecruitingCategory = 'age' | 'nationality' | 'marital' | 'gender_identity' | 'appearance' | 'accent'

export type FilterCategory = SensitiveCategory | RecruitingCategory

interface Rule {
  category: FilterCategory
  re: RegExp
  /** Suppress the match when this matches the text right after it (business noun). */
  unless?: RegExp
}

/** Fold to lower case and strip diacritics so the lexicon can be written once. */
export function foldForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’´`]/g, "'")
    .toLowerCase()
}

const alt = (words: string[]): string => `(?:${words.join('|')})`
const make = (category: FilterCategory, src: string, unless?: string): Rule => ({
  category,
  re: new RegExp(src, 'iu'),
  ...(unless ? { unless: new RegExp(`^\\s*(?:${unless})`, 'iu') } : {})
})

// Possessives / anchors, EN + FR + PT.
const POSS = alt([
  'my',
  'his',
  'her',
  'their',
  'your',
  'our',
  'mon',
  'ma',
  'mes',
  'son',
  'sa',
  'ses',
  'leur',
  'leurs',
  'votre',
  'notre',
  'meu',
  'minha',
  'meus',
  'minhas',
  'seu',
  'sua',
  'seus',
  'suas',
  'nosso',
  'nossa'
])
const GAP = "(?:[a-z'-]+\\s+){0,2}"
const HAS = alt([
  'has',
  'have',
  'had',
  'having',
  'got',
  'suffers? from',
  'suffering from',
  'diagnosed with',
  'battling',
  'fighting',
  'recovering from',
  'living with',
  'undergoing',
  'a',
  'ai',
  'as',
  'ont',
  'avons',
  'souffre(?:nt)? de',
  'souffrir de',
  'atteint(?:e)? d',
  'diagnostique(?:e)? (?:avec|d)',
  'tem',
  'tenho',
  'teve',
  'tive',
  'temos',
  'sofre(?:m)? de',
  'sofro de',
  'diagnosticad[oa] com',
  'estou com',
  'esta com'
])
const BUSINESS_AFTER =
  '(?:drugs?|trials?|research|treatments?|programs?|programmes?|products?|portfolio|pipelines?|market|markets|clients?|insurance|insurer|studies|study|screening|clinics?|solutions?|platform|sector|industry|vertical|business|medicaments?|medicamentos?|assurance|seguros?|marche|mercado|recherche|pesquisa|produits?|produtos?|plans?|policy|policies|coverage|offering)'

const HEALTH_CONDITIONS = alt([
  'cancer',
  'tumou?rs?',
  'tumeurs?',
  'leuk[a]?emi[ae]',
  'leucemi[ae]',
  'lymphomas?',
  'chemo(?:therapy)?',
  'chimio(?:therapie)?',
  'quimio(?:terapia)?',
  'radiotherap\\w+',
  'radioterapia',
  'diabet\\w+',
  'depress\\w+',
  'anxiety',
  'anxiete',
  'ansiedade',
  'burn-?out',
  'panic attacks?',
  'bipolar\\w*',
  'schizophreni\\w+',
  'esquizofreni\\w+',
  'epilep\\w+',
  'asthma',
  'asthme',
  'asma',
  'hiv',
  'vih',
  'sida',
  'aids',
  'hepatit\\w+',
  'stroke',
  'avc',
  'derrame',
  'heart attack',
  'infarct\\w+',
  'infarto',
  'enfarte',
  'dialys\\w+',
  'dialise',
  'transplant\\w*',
  'greffe',
  'surgery',
  'chirurgie',
  'cirurgia',
  'addiction',
  'alcohol(?:ism|ic)',
  'alcoolisme',
  'alcoolismo',
  'anorexi\\w+',
  'bulimi\\w+',
  'migraines?',
  'enxaqueca',
  'chronic (?:illness|pain|disease)',
  'maladie chronique',
  'doenca cronica',
  'mental illness',
  'maladie mentale',
  'doenca mental',
  'sclerosis',
  'sclerose',
  'parkinson',
  'alzheimer'
])

const FAMILY_MEMBERS = alt([
  'wife',
  'husband',
  'spouse',
  'girlfriend',
  'boyfriend',
  'fiance(?:e)?',
  'son',
  'daughter',
  'kids?',
  'children',
  'child',
  'baby',
  'babies',
  'mother',
  'father',
  'mom',
  'dad',
  'mum',
  'brother',
  'sister',
  'parents',
  'grand(?:mother|father|ma|pa|parents)',
  'ex-?wife',
  'ex-?husband',
  'in-laws?',
  'femme',
  'mari',
  'epoux',
  'epouse',
  'conjoint(?:e)?',
  'compagne',
  'compagnon',
  'fils',
  'fille',
  'enfants?',
  'bebe',
  'mere',
  'pere',
  'frere',
  'soeur',
  'grand-?mere',
  'grand-?pere',
  'beau-?pere',
  'belle-?mere',
  'esposa',
  'mulher',
  'marido',
  'namorad[oa]',
  'noiv[oa]',
  'filh[oa]s?',
  'crianca',
  'criancas',
  'mae',
  'pai',
  'pais',
  'irmao',
  'irma',
  'avo',
  'avos',
  'sogr[oa]'
])
const FAMILY_UNLESS =
  '(?:business|company|office|fund|insurance|product|plan|policy|offering|account|segment|market|portfolio|entreprise|bureau|assurance|produit|marche|empresa|seguro|produto|mercado)'

const RULES: Rule[] = [
  // ── health ──────────────────────────────────────────────────────────────────────────────────────────────────
  make('health', `\\b${POSS}\\s+${GAP}${HEALTH_CONDITIONS}\\b`, BUSINESS_AFTER),
  make(
    'health',
    `\\b${HAS}\\s+(?:an? |the |un |une |de la |du |de l'|um |uma )?(?:[a-z'-]+\\s+)?${HEALTH_CONDITIONS}\\b`,
    BUSINESS_AFTER
  ),
  make(
    'health',
    `\\b(?:sick leave|medical leave|off sick|called in sick|sick note|doctor'?s (?:note|appointment)|hospitali[sz]ed|in hospital|rehab clinic|medical condition|medical history|mental health (?:issues?|leave|struggles?|day)|diagnosed with|diagnosis of|chemotherapy|arret (?:maladie|de travail)|conge maladie|certificat medical|rendez-vous medical|rendez-vous chez le (?:medecin|docteur)|hospitalise\\w*|est malade|etait malade|baixa medica|licenca medica|atestado medico|consulta medica|hospitalizad[oa]|internad[oa]|esta doente|estava doente|diagnostico de|diagnosticad[oa])\\b`
  ),
  // ── pregnancy / parental plans ──────────────────────────────────────────────────────────────────────────────
  make(
    'pregnancy',
    `\\b(?:pregnan(?:t|cy)|expecting (?:a )?(?:baby|child)|baby on the way|maternity leave|paternity leave|parental leave|morning sickness|miscarriage|fertility treatments?|ivf|enceinte|grossesse|conge (?:maternite|paternite|parental)|attend un bebe|fausse couche|gravida|gravidez|licenca (?:maternidade|paternidade)|esperando um (?:bebe|filho)|aborto)\\b`
  ),
  // ── religion ────────────────────────────────────────────────────────────────────────────────────────────────
  make(
    'religion',
    `\\b(?:he|she|they|i|we|il|elle|ils|elles|ele|ela)\\s+(?:is|am|are|was|were|est|sont|etait|e|sou|eh|somos)\\s+(?:an? |un |une |um |uma )?(?:devout |practicing |practising |strict |pratiquant |pratiquante |fervent )?(?:muslim|musulman\\w*|muculman\\w*|christian|chretien\\w*|cristao|crista|catholic\\w*|catolic\\w*|jewish|juif|juive|judeu|judia|hindu\\w*|buddhist|bouddhiste|budista|sikh|atheist|athee|ateu|ateia|orthodox|orthodoxe|ortodox\\w*|protestant\\w*|evangelical|evangelique|evangelic\\w*|mormon\\w*|jehovah)\\b`
  ),
  make(
    'religion',
    `\\b${POSS}\\s+(?:religio\\w+|faith|church|mosque|synagogue|temple|pastor|priest|imam|rabbi|foi|eglise|mosquee|pretre|igreja|mesquita|sinagoga|padre|religiao)\\b`
  ),
  make(
    'religion',
    `\\b(?:observing|fasting for|keeping|celebrating) (?:ramadan|lent|shabbat|sabbath|ramadan)|\\b(?:pray(?:s|ing)? (?:at|for|five times)|prayer (?:time|room) for him|la priere|la messe|a la mosquee|a l'eglise|la oracao|a missa|o culto|vai a igreja|vai a missa)\\b`
  ),
  // ── ethnicity / race ────────────────────────────────────────────────────────────────────────────────────────
  make(
    'ethnicity',
    `\\b(?:racial|ethnic|ethnique|etnic[oa]|racial)\\s*(?:origin|background|group|origine|origem)?\\b(?= (?:origin|background|group|origine|origem)|\\b)(?:\\s+(?:origin|background|group|origine|origem))\\b|\\b(?:skin colou?r|couleur de peau|cor da pele|origine ethnique|origem etnica)\\b`
  ),
  make(
    'ethnicity',
    `\\b(?:he|she|they|il|elle|ele|ela)\\s+(?:is|are|was|est|sont|e)\\s+(?:an? |un |une |um |uma )?(?:black|white|asian|latino|latina|hispanic|arab|roma|gypsy|african|indigenous|noir|noire|blanc|blanche|arabe|asiatique|rom|negro|negra|branco|branca|pardo|parda|indigena)\\b(?!\\s+(?:label|box|paper|list|space))`
  ),
  make(
    'ethnicity',
    `\\b(?:d'origine|de origem|of (?:\\w+ )?descent|of (?:african|arab|asian|north african|turkish|roma|maghrebi|indian|chinese) origin)\\s+(?:africaine?|arabe|maghrebine?|asiatique|turque?|rom|africana?|asiatica?|indigena|negra?)\\b|\\bof (?:african|arab|asian|north african|turkish|roma|maghrebi|indian|chinese) (?:descent|origin|heritage)\\b`
  ),
  // ── political opinions ──────────────────────────────────────────────────────────────────────────────────────
  make(
    'politics',
    `\\b(?:political (?:opinions?|views?|beliefs?|affiliations?|leanings?|party membership)|opinions? politiques?|convictions? politiques?|opiniao politica|filiacao partidaria|voted for|(?:i|he|she|they) (?:vote|votes) (?:for )?|j'ai vote|il vote|elle vote|votei|votou em|voto em|member of the (?:labou?r|conservative|republican|democratic|green|socialist|communist|far-right|national) party|membre du parti|militant\\w* (?:de|du|pour|au)|filiad[oa] ao partido|militante de|he supports (?:the )?\\w+ party|elle soutient le parti)\\b`
  ),
  // ── trade union membership ──────────────────────────────────────────────────────────────────────────────────
  make(
    'union',
    `\\b(?:trade|labou?r) union (?:member(?:ship)?|rep(?:resentative)?|delegate|activist|dues|steward|organi[sz]er)|\\b(?:member of|joined|joining|belongs? to|is in|am in) (?:the |a |his |her |their |my )?(?:trade |labou?r )?union\\b(?! of)|\\bunion (?:steward|organi[sz]er)\\b|\\b(?:delegue|representant|adherent|adherente|militant|militante) syndica\\w+|\\b(?:membre|adherent\\w*) (?:du|au|d'un|d'une) syndicat\\b|\\b(?:syndique\\w*|sindicalizad[oa]|filiad[oa] ao sindicato|membro do sindicato|delegado sindical|representante sindical|delegada sindical)\\b`
  ),
  // ── sexual life / orientation / gender identity ─────────────────────────────────────────────────────────────
  make(
    'sexual',
    `\\b(?:he|she|they|i|il|elle|ele|ela)\\s+(?:is|am|are|was|est|sont|e|sou)\\s+(?:also |really |openly )?(?:an? |un |une |um |uma )?(?:gay|lesbian|lesbienne|bisexual\\w*|bisexuel\\w*|homosexual\\w*|homosexuel\\w*|queer|asexual\\w*|straight|heterosexual\\w*|hetero|lesbica)\\b|\\b(?:sexual (?:orientation|life|preferences?|identity)|orientation sexuelle|vie sexuelle|orientacao sexual|vida sexual|came out as|coming out|coming-out|saiu do armario|assumiu-se)\\b`
  ),
  make(
    'sexual',
    `\\b(?:he|she|they|i|il|elle|ele|ela)\\s+(?:is|am|are|was|est|sont|e|sou)\\s+(?:an? |un |une |um |uma )?(?:trans(?:gender|sexual)?|non-?binary|non-?binaire|nao-?binari[oa]|transgenre|intersex\\w*)\\b|\\bgender (?:identity|transition|dysphoria)|\\bidentite de genre\\b|\\bidentidade de genero\\b`
  ),
  // ── genetic / biometric (personal context only: genomics and biometrics are also products) ─────────────────
  make(
    'genetic',
    `\\b${POSS}\\s+${GAP}(?:genetic|genetique|genetico|dna|adn)\\b|\\b(?:genetic|dna|adn|genetique|genetico) (?:test|results?|resultats?|resultados?)\\s+(?:showed|shows|came back|revealed|says|a montre|montre|mostrou|revelou)|\\bcarrier of (?:the )?\\w+ (?:gene|mutation)|\\bbrca\\d?\\b|\\bpredisposition genetique\\b|\\bpredisposicao genetica\\b|\\bgenetic predisposition\\b`
  ),
  make(
    'biometric',
    `\\b${POSS}\\s+${GAP}(?:fingerprints?|empreintes? digitales?|impressoes? digitais|impressao digital|facial scan|iris|retina|voiceprint|biometric\\w*|biometri\\w+)\\b`,
    '(?:authentication|solutions?|products?|platform|features?|login|providers?|vendors?|systems?|sdk|technology|authentification|solution|produit|plateforme|autenticacao|produto|plataforma|tecnologia)'
  ),
  // ── criminal convictions / offences (Art. 10) ───────────────────────────────────────────────────────────────
  make(
    'criminal',
    `\\b(?:criminal (?:record|history|conviction|offen[cs]e|charges?)|police record|casier judiciaire|antecedentes criminais|ficha criminal|garde a vue|mis en examen|mise en examen|restraining order|(?:was|were|been|got|is|being|he|she|they) (?:convicted|arrested|jailed|imprisoned|indicted|sentenced|prosecuted)|(?:went|going|gone|serving time|served time) (?:to|in) (?:prison|jail)|in prison|in jail|en prison|incarcere\\w*|condamne\\w*|arrete\\w* par la police|foi preso|foi presa|esta preso|esta presa|condenad[oa]|prisao|processo criminal|indiciad[oa]|inquerito policial|drunk driving|dui\\b)\\b`
  ),
  // ── disability ──────────────────────────────────────────────────────────────────────────────────────────────
  make(
    'disability',
    `\\b(?:he|she|they|i|il|elle|ele|ela)\\s+(?:is|am|are|was|has|have|est|sont|a|e|tem|sou)\\s+(?:also |really |un |une |um |uma |en situation de |pessoa com )?(?:disabled|blind|deaf|autistic|dyslexic|hard of hearing|in a wheelchair|aveugle|sourd\\w*|autiste|handicape\\w*|handicap|cego|cega|surdo|surda|autista|deficiente|deficiencia|dislexi\\w+|tdah|adhd)\\b|\\b${POSS}\\s+${GAP}(?:disabilit\\w+|wheelchair|autism|adhd|dyslexia|hearing loss|handicap|fauteuil roulant|cadeira de rodas|deficiencia|autisme|autismo|dyslexie|dislexia)\\b|\\bdisability (?:leave|accommodations?|status|pension|allowance)\\b|\\b(?:en situation de handicap|pessoa com deficiencia|travailleur handicape|rqth)\\b`,
    '(?:insurance|coverage|product|policy|claims|market|rider|assurance|produit|seguro|produto)'
  ),
  // ── family and personal life (D2) ───────────────────────────────────────────────────────────────────────────
  make('family', `\\b${POSS}\\s+(?:[a-z'-]+\\s+)?${FAMILY_MEMBERS}\\b`, FAMILY_UNLESS),
  make(
    'family',
    `\\b(?:kids?'? school|daughter'?s school|son'?s school|school (?:run|pick-?up|play|trip|concert)|pick(?:ing)? up the kids|parent-teacher|kindergarten|daycare|nursery school|creche|maternelle|ecole de (?:mon|ma|mes|son|sa)|reunion parents-professeurs|escola (?:do|da|dos|das) (?:meu|minha|seu|sua)|reuniao de pais|my family|ma famille|minha familia|his family|her family|sa famille|sua familia)\\b`,
    FAMILY_UNLESS
  ),
  make(
    'personal_life',
    `\\b(?:gossip|potins?|ragots?|fofocas?|between you and me|entre nous|entre nos|(?:cheating on|having an affair|dating|is dating|are dating)|divorc\\w+|(?:my|his|her|their|mon|ma|son|sa|meu|minha|seu|sua) (?:wedding|honeymoon|mortgage|rent|funeral|birthday|salary|savings|debts?|loan|credit score|bankruptcy|home|house|apartment|flat|holiday|vacation|vacances|ferias|casamento|mariage|hypotheque|hipoteca|maison|casa|appartement|apartamento|aniversaire|aniversario|salaire|salario|dettes?|dividas?|funerailles|enterro|funeral)|weekend plans|plans for the weekend|(?:mes|minhas) (?:vacances|ferias))\\b`,
    '(?:policy|insurance|product|business|company|portfolio|offering|assurance|produit|seguro|produto)'
  )
]

/** Interview-only rules (D4a): protected characteristics and proxies. Applied on top of RULES. */
const RECRUITING_RULES: Rule[] = [
  make(
    'age',
    `\\b(?:\\d{2}\\s*(?:years? old|yrs? old|y/o|ans\\b|anos de idade)|i am \\d{2}\\b|i'm \\d{2}\\b|j'ai \\d{2} ans|tenho \\d{2} anos|age[d]? \\d{2}\\b|(?:date of birth|dob|born in|born on|born (?:in )?(?:19|20)\\d{2}|date de naissance|ne(?:e)? en (?:19|20)\\d{2}|ne(?:e)? le|data de nascimento|nasci em|nascido em|nascida em)\\b|too old|too young|trop age|trop jeune|velho demais|muito velho|muito novo|my age|mon age|minha idade|his age|her age|sa idade|sua idade|(?:in|at) my (?:\\w+ )?(?:forties|fifties|sixties|thirties|twenties)|la quarantaine|la cinquantaine|a trentaine|na casa dos \\d{2})`
  ),
  make(
    'nationality',
    `\\b(?:nationality|nationalite|nacionalidade|citizenship|citoyennete|cidadania|(?:visa|permis de sejour|titre de sejour|residence permit|immigration|immigrant|asylum|asile|refugee|refugie\\w*|green card|work permit status|permit status|autorizacao de residencia|imigrante|estrangeir[oa]|naturali[sz]ation|naturalisation|passport|passeport|passaporte)|(?:he|she|they|i|il|elle|ele|ela)\\s+(?:is|am|are|was|est|sont|e|sou)\\s+(?:an? |un |une |um |uma )?(?:french|british|american|canadian|brazilian|portuguese|german|spanish|italian|indian|chinese|moroccan|algerian|tunisian|turkish|polish|romanian|ukrainian|russian|nigerian|senegalese|francais\\w*|britannique|americain\\w*|canadien\\w*|bresilien\\w*|portugais\\w*|allemand\\w*|espagnol\\w*|italien\\w*|marocain\\w*|algerien\\w*|tunisien\\w*|turc|turque|brasileir[oa]|portugues\\w*|alemao|alema|espanhol\\w*|italian[oa]|frances\\w*|ingles\\w*|americano|americana)\\b|born in (?:[a-z]+ ){0,2}(?:abroad)|ou es-tu ne|where are you (?:really )?from|d'ou viens-tu vraiment|de onde voce realmente)`
  ),
  make(
    'marital',
    `\\b(?:marital status|situation (?:familiale|matrimoniale)|estado civil|(?:married|single|divorced|widowed|engaged|marie\\w*|celibataire|divorce\\w*|veuf|veuve|fiance\\w*|casad[oa]|solteir[oa]|divorciad[oa]|viuv[oa]|noiv[oa])\\b(?! (?:to|with)? ?(?:the|our|a) (?:product|solution|plan))|plans? (?:to|for) (?:have|having|start) (?:kids?|children|a family|a baby)|want(?:s|ing)? (?:kids?|children|a baby)|thinking of (?:having )?(?:kids?|children|a baby)|compte avoir des enfants|souhaite avoir des enfants|pretend[eo] ter filhos|planeja ter filhos|quer ter filhos|planning (?:a )?(?:family|baby|pregnancy)|(?:planning|going|hoping|trying|plan) to have (?:any )?(?:kids?|children|a baby|a family)|childcare|garde d'enfants|cuidar dos filhos)`
  ),
  make(
    'appearance',
    `\\b(?:looks?|looked|looking|appearance|apparence|aparencia|weight|poids|peso|height|taille|altura|attractive|beautiful|handsome|pretty|ugly|fat|thin|overweight|tall|short|hair colou?r|hairstyle|tattoos?|piercings?|how (?:he|she|you) (?:looks?|dresses?)|beau|belle|joli\\w*|moche|gros|grosse|maigre|bonito|bonita|lindo|linda|feio|feia|gordo|gorda|magro|magra)\\b(?! (?:forward|into|at the|after|for|like a good|like we))`,
    '(?:forward|into|at the|after|for|like a good|like we|good|great)'
  ),
  make(
    'accent',
    `\\b(?:accent|sotaque|strong accent|foreign accent|accent etranger|sotaque estrangeiro|how (?:he|she) speaks|native speaker|locuteur natif|falante nativo|mother tongue|langue maternelle|lingua materna|his english|her english|son anglais|seu ingles|a sua pronuncia|pronunciation|prononciation|pronuncia)\\b`
  )
]

export interface SensitiveHit {
  category: FilterCategory
}

function matches(rule: Rule, folded: string): boolean {
  const re = new RegExp(rule.re.source, 'giu')
  for (let m = re.exec(folded); m; m = re.exec(folded)) {
    if (m[0].length === 0) {
      re.lastIndex += 1
      continue
    }
    if (rule.unless) {
      const after = folded.slice(m.index + m[0].length, m.index + m[0].length + 40)
      if (rule.unless.test(after)) continue
    }
    return true
  }
  return false
}

/** Categories that `text` triggers. `recruiting` adds the protected-characteristic rules (D4a). */
export function detectSensitive(text: string, opts: { recruiting?: boolean } = {}): FilterCategory[] {
  if (!text) return []
  const folded = foldForMatch(text)
  const found = new Set<FilterCategory>()
  for (const rule of RULES) if (!found.has(rule.category) && matches(rule, folded)) found.add(rule.category)
  if (opts.recruiting) {
    for (const rule of RECRUITING_RULES)
      if (!found.has(rule.category) && matches(rule, folded)) found.add(rule.category)
  }
  return [...found]
}
