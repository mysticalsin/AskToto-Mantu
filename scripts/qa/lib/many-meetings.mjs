// Invented meetings for the long-use check: two years of daily use, byte for byte as the app saves a meeting with
// encryption off (saveMeeting, meeting-save-document.ts). Pure and repeatable: the same arguments give the same text.
// windows-long-use.test.ts holds it against the app's own writer and readers.
import { createHash } from 'node:crypto'

const YOU = null
const PEOPLE = [
  'Maya Thornbury',
  'Julien Aubertin',
  'Noémie Valcourt',
  'Tobias Lindqvist',
  'Inès Marchetti',
  'Rafael Ocampo',
  'Zoë Hartigan'
]

const LANGUAGES = {
  en: {
    topics: [
      'Warehouse scanner rollout',
      'Supplier portal migration',
      'Quarterly budget review',
      'Support queue backlog',
      'Data retention policy',
      'Mobile release planning',
      'Office network upgrade',
      'Onboarding checklist refresh',
      'Invoice matching errors',
      'Field service schedule',
      'Reporting dashboard redesign',
      'Vendor access review'
    ],
    things: (
      'budget sheet,test plan,rollout calendar,risk list,migration script,training deck,supplier list,access matrix,' +
      'status report,pilot scope,cost estimate,support guide,release note,data map,floor plan,meeting notes,' +
      'load figures,contract draft,site survey,error log'
    ).split(','),
    verbs: 'check,update,send,review,prepare,share,rewrite,confirm,simplify,publish'.split(','),
    words: (
      'we,the,pilot,site,team,depot,branch,customer,figures,numbers,delay,order,license,server,tablet,label,' +
      'shipment,ticket,queue,audit,sponsor,milestone,quarter,month,deadline,handover,feedback,workshop,survey,' +
      'integration,spreadsheet,checklist,roadmap,estimate,capacity,shortage,holiday,carrier,warehouse,counter,' +
      'still,already,probably,really,almost,mostly,roughly,clearly,again,later,earlier,together,' +
      'works,slips,waits,changes,grows,drops,fails,holds,needs,covers,starts,ends,moves,looks,sounds,' +
      'slow,stable,late,ready,open,closed,shared,manual,weekly,daily,local,central,new,old,small,large'
    ).split(','),
    starts: ['So', 'Right', 'On that point', 'To be fair', 'From our side', 'As far as I know', 'Honestly', 'Okay'],
    questions: (thing) => `Can we get the ${thing} before the next review?`,
    answers: (day) => `Yes, a first version is expected on ${day}.`,
    days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    promise: (task) => `I will ${task}.`,
    task: (verb, thing, n) => `${verb} the ${thing} for site ${n}`,
    code: (word) => `The code name we gave this one is ${word}.`,
    title: (topic, n) => `${topic} ${n}`,
    overview: (topic) =>
      `The team went through ${topic.toLowerCase()} and agreed what has to be ready before the next step.`,
    point: (thing) => `The ${thing} was discussed and one open risk was noted.`,
    decision: (thing, day) => `Keep the current ${thing} until ${day}.`,
    open: (thing) => `Who signs off the ${thing} after the pilot?`
  },
  fr: {
    topics: [
      'Déploiement des lecteurs à l’entrepôt',
      'Migration du portail fournisseurs',
      'Revue budgétaire trimestrielle',
      'Retard de la file d’assistance',
      'Politique de conservation des données',
      'Préparation de la version mobile',
      'Mise à niveau du réseau du siège',
      'Refonte de la liste d’arrivée'
    ],
    things: (
      'fiche budget,feuille de route,liste des risques,note de version,grille d’accès,étude de coûts,' +
      'synthèse hebdomadaire,maquette détaillée,procédure de reprise,enquête terrain,clause de sécurité,' +
      'matrice des données'
    ).split(','),
    verbs: 'vérifier,mettre à jour,envoyer,relire,préparer,partager,réécrire,confirmer,simplifier,publier'.split(','),
    words: (
      'on,le,la,les,équipe,dépôt,agence,client,chiffres,délai,commande,licence,serveur,étiquette,livraison,' +
      'demande,contrôle,échéance,trimestre,passation,atelier,sondage,intégration,tableau,capacité,pénurie,' +
      'congés,transporteur,entrepôt,déjà,encore,plutôt,vraiment,presque,surtout,ensuite,ensemble,bientôt,' +
      'avance,glisse,attend,change,augmente,baisse,échoue,tient,demande,couvre,commence,termine,' +
      'lent,stable,prêt,ouvert,fermé,partagé,manuel,hebdomadaire,quotidien,local,central,nouveau,récent'
    ).split(','),
    starts: [
      'Alors',
      'D’accord',
      'Sur ce point',
      'Pour être honnête',
      'De notre côté',
      'À ma connaissance',
      'Très bien'
    ],
    questions: (thing) => `Est-ce qu’on peut avoir la ${thing} avant la prochaine revue ?`,
    answers: (day) => `Oui, une première version est attendue ${day}.`,
    days: ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'],
    promise: (task) => `Je vais ${task}.`,
    task: (verb, thing, n) => `${verb} la ${thing} du site ${n}`,
    code: (word) => `Le nom de code retenu pour ce sujet est ${word}.`,
    title: (topic, n) => `${topic} ${n}`,
    overview: (topic) =>
      `L’équipe a passé en revue le sujet « ${topic} » et a fixé ce qui doit être prêt avant la suite.`,
    point: (thing) => `La ${thing} a été discutée et un risque reste ouvert.`,
    decision: (thing, day) => `Garder la ${thing} actuelle jusqu’à ${day}.`,
    open: (thing) => `Qui valide la ${thing} après le pilote ?`
  }
}

/** mulberry32: small, fast and the same on every computer. */
function random(seed) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (low, high) => low + Math.floor(next() * (high - low + 1))
  return { next, int, pick: (list) => list[int(0, list.length - 1)] }
}

// Fixed length, so no rare word is part of another one: History search matches parts of words.
function rareWordOf(seed, index) {
  const syllables = (value, count) =>
    Array.from({ length: count }, (_, i) => {
      const n = Math.floor(value / 100 ** i) % 100
      return 'bcdfghjklmnprstvwxyz'[Math.floor(n / 5)] + 'aeiou'[n % 5]
    }).join('')
  return `qv${syllables(seed >>> 0, 2)}${syllables(index, 3)}`
}

// The app's own small formatters (transcript-document-format.ts, meeting-save-document.ts, transcript-format.ts).
const pad = (n) => String(n).padStart(2, '0')
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
const stamp = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
const slug = (s) =>
  s
    .normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+/, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'meeting'
const offsetOf = (d) => d.getHours() * 3_600_000 + d.getMinutes() * 60_000 + d.getSeconds() * 1000 + d.getMilliseconds()

const DAYS = 730

function meeting(index, count, from, seed) {
  const r = random(Math.imul(seed >>> 0, 0x9e3779b1) ^ (index + 1))
  const french = index % 3 === 2
  const L = LANGUAGES[french ? 'fr' : 'en']
  const long = index % 20 === 19
  const minutes = long ? 60 : r.int(10, 55)
  const lineCount = long ? 400 : Math.max(40, Math.min(380, Math.round(minutes * (5 + r.next() * 3))))
  const day = Math.floor((index * DAYS) / count)
  // Meetings of one day start two hours apart, so none runs into the next.
  const slot = index - Math.ceil((day * count) / DAYS)
  const start = new Date(from)
  start.setDate(start.getDate() + day)
  start.setHours(8 + ((slot * 2) % 12), r.int(0, 25), r.int(0, 59), r.int(0, 999))
  const started = start.getTime()
  const durationMs = minutes * 60_000 + r.int(-20_000, 20_000)

  const others = [...PEOPLE].sort(() => r.next() - 0.5).slice(0, r.int(1, 3))
  const topic = r.pick(L.topics)
  const title = L.title(topic, index + 1)
  const rareWord = rareWordOf(seed, index)

  const sentence = () => {
    const words = Array.from({ length: r.int(6, 16) }, () => r.pick(L.words))
    if (r.next() < 0.25) words.push(String(r.int(2, 900)))
    if (r.next() < 0.3) words.push(r.pick(L.things))
    return `${r.pick(L.starts)}, ${words.join(' ')}.`
  }
  const spoken = Array.from({ length: lineCount }, (_, i) => ({
    name: i === 0 ? YOU : i <= others.length ? others[i - 1] : r.pick([YOU, ...others]),
    text: r.next() < 0.06 ? L.questions(r.pick(L.things)) : sentence()
  }))

  // Each task is promised aloud by its owner, so the app keeps the owner when it checks the summary.
  const tasks = Array.from({ length: r.int(2, 4) }, (_, i) => ({
    text: L.task(r.pick(L.verbs), r.pick(L.things), r.int(2, 40)),
    owner: others[i % others.length],
    due: r.pick(L.days)
  }))
  tasks.forEach((task, i) => {
    spoken[Math.floor(((i + 1) * lineCount) / (tasks.length + 2))] = { name: task.owner, text: L.promise(task.text) }
  })
  spoken[lineCount - 2] = { name: YOU, text: L.code(rareWord) }

  const times = spoken.map((_, i) => new Date(started + Math.floor(((i + r.next() * 0.8) * durationMs) / lineCount)))
  const labels = spoken.map((line) => (line.name ? `Them (${line.name})` : 'You'))
  const transcript = spoken.map((line, i) => `**[${clock(times[i])}] ${labels[i]}:** ${line.text}`).join('\n\n')

  const thing = () => r.pick(L.things)
  const tags = [...new Set([topic.split(' ')[0].toLowerCase(), thing(), thing()])]
  const rows = tasks.map((task) => `- ${task.text} | Owner: ${task.owner} | Due: ${task.due}`)
  const recap = [
    `## Title: ${title}`,
    `## Tags: ${tags.join(', ')}`,
    `## Overview\n${L.overview(topic)}`,
    `## Topics\n${Array.from({ length: r.int(3, 6) }, () => `- ${L.point(thing())}`).join('\n')}`,
    `## Key Q&A\n${Array.from({ length: r.int(1, 3) }, () => `- Q: ${L.questions(thing())} | A: ${L.answers(r.pick(L.days))}`).join('\n')}`,
    `## Decisions\n- ${L.decision(thing(), r.pick(L.days))}`,
    `## Action items\n${rows.join('\n')}`,
    `## Open questions\n- ${L.open(thing())}`
  ].join('\n\n')

  const offsets = times.map(offsetOf)
  const marks = [...new Set(rows.map((row) => createHash('sha256').update(row).digest('hex').slice(0, 12)))]
  const markdown =
    [
      '---',
      'type: meeting-transcript',
      'source: Métis',
      'mode: "meeting"',
      `date: ${start.toISOString()}`,
      `title: "${title}"`,
      `participants: [${[...new Set(labels)].join(', ')}]`,
      `duration_min: ${minutes}`,
      `duration_ms: ${durationMs}`,
      ...(offsets.some((ms) => ms % 1000) ? [`offset_ms: [${offsets.join(',')}]`] : []),
      `lines: ${lineCount}`,
      'recap_status: complete',
      `topics: [${tags.join(', ')}]`,
      `task_lines: "${marks.join(',')}"`,
      'status: ready-for-followup',
      '---',
      ''
    ].join('\n') +
    `# ${title}\n\n_${start.toLocaleString()} · meeting · ${minutes} min · Métis_\n\n` +
    `## Notes & follow-ups\n\n${recap}\n\n## Full transcript\n\n${transcript}\n`

  return { name: `${stamp(start)}-${slug(title)}.md`, markdown, title, minutes, rareWord }
}

/**
 * `count` meetings, oldest first, spread over the 24 months that follow `from` (epoch ms). Every twentieth lasts an
 * hour with 400 lines. `rareWord` is said in that one meeting only. Pass `from` as two years before now to have a
 * history that ends today.
 */
export function manyMeetings({ count = 2000, from = Date.UTC(2024, 11, 23), seed = 1 } = {}) {
  return Array.from({ length: count }, (_, index) => meeting(index, count, from, seed))
}

const SURNAMES = 'Vell,Ostry,Marrow,Quint,Harlow,Brisk,Dunmore,Fenwick,Garnet,Ilsley,Jarrow,Kestrel'.split(',')
const SECTORS = ['retail', 'banking', 'insurance', 'energy', 'logistics', 'manufacturing', 'telecom', 'technology']

/**
 * The knowledge store (`.brain/`) that those meetings leave once a model has read them, which is what Mantu
 * Intelligence opens: [{ path, value }] to write as JSON under it. `meetings` carry the names their files have on disk.
 * The newest `unread` ones are left for the dashboard's list of meetings not read yet.
 */
export function manyKnowledgeItems(meetings, { unread = 100 } = {}) {
  const ingested = {}
  const files = new Map()
  const nodes = new Map()
  const edges = []
  const entity = (kind, id, empty) => {
    const path = `entities/${kind}/${id}.json`
    if (!files.has(path)) files.set(path, { schema_version: 2, id, ...empty })
    nodes.set(`${kind}:${id}`, { id: `${kind}:${id}`, type: kind, label: empty.name })
    return files.get(path)
  }
  const edge = (from, to, rel) => edges.push({ from, to, rel, confidence: 'EXTRACTED' })
  meetings.forEach(({ name, title }, i) => {
    const read = i < meetings.length - unread
    ingested[name] = { at: Date.UTC(2026, 0, 1) + i, ok: read, sourceVersion: String(i) }
    if (!read) return
    const r = random(i + 7)
    const id = name.replace(/\.md$/, '').toLowerCase()
    const date = name.slice(0, 10)
    const ref = { file: name, date, title }
    const account = `Client Larkspur ${i % 40}`
    const deal = `Larkspur ${i % 40} phase ${i % 2}`
    const sector = SECTORS[i % SECTORS.length]
    const people = [0, 1, 2].map((k) => `${PEOPLE[(i + k) % 7].split(' ')[0]} ${SURNAMES[(i + k * 5) % 12]}`)
    const said = () =>
      `We can ${r.pick(LANGUAGES.en.verbs)} the ${r.pick(LANGUAGES.en.things)} before ${r.pick(LANGUAGES.en.days)}.`
    const signals = [0, 1, 2].map(() => ({
      kind: r.pick(['positive', 'objection', 'neutral']),
      statement: said(),
      quote: said(),
      confidence: 'EXTRACTED'
    }))
    const commitments = people.map((by) => ({
      text: said(),
      by,
      due_hint: 'by Friday',
      quote: said(),
      confidence: 'EXTRACTED'
    }))
    const feedback = [{ note: said(), quote: said(), confidence: 'INFERRED' }]
    const ledger = commitments.map((c) => ({ ...c, meeting: name, date, status: 'open' }))
    files.set(`meetings/${id}.json`, {
      schema_version: 2,
      title24: title.slice(0, 24),
      topics: [r.pick(LANGUAGES.en.topics), r.pick(LANGUAGES.en.topics)],
      sentiment: r.pick(['good', 'mixed', 'concerning']),
      account: { name: account, sector },
      people: people.map((person) => ({ name: person, role: 'Lead', org: account })),
      deal: { name: deal, stage: 'proposal', win_likelihood_band: 'mixed' },
      signals,
      commitments,
      feedback,
      source_file: name,
      date
    })
    const company = entity('account', `client-larkspur-${i % 40}`, {
      name: account,
      sector,
      people: [],
      deals: [],
      meetings: [],
      win_reasons: [],
      loss_reasons: []
    })
    company.meetings.push(ref)
    const sale = entity('deal', `larkspur-${i % 40}-phase-${i % 2}`, {
      name: deal,
      account,
      stage: 'proposal',
      meetings: [],
      signals: [],
      commitments: [],
      feedback: []
    })
    sale.meetings.push(ref)
    sale.signals.push(...signals.map((s) => ({ ...s, meeting: name })))
    sale.commitments.push(...ledger)
    sale.feedback.push({ ...feedback[0], meeting: name })
    if (!company.deals.includes(deal)) company.deals.push(deal)
    nodes.set(`meeting:${id}`, { id: `meeting:${id}`, type: 'meeting', label: title })
    nodes.set(`sector:${sector}`, { id: `sector:${sector}`, type: 'sector', label: sector })
    edge(`account:${company.id}`, `meeting:${id}`, 'discussed-in')
    edge(`account:${company.id}`, `sector:${sector}`, 'in-sector')
    edge(`deal:${sale.id}`, `meeting:${id}`, 'discussed-in')
    people.forEach((person, k) => {
      const who = entity('person', person.toLowerCase().replace(' ', '-'), {
        name: person,
        role: 'Lead',
        account,
        meetings: [],
        quotes: [],
        stance_trail: [],
        commitments: []
      })
      who.meetings.push(ref)
      who.quotes.push({ quote: signals[k].quote, meeting: name })
      who.stance_trail.push({ meeting: name, kind: signals[k].kind, statement: signals[k].statement, said: true })
      who.commitments.push(ledger[k])
      if (!company.people.includes(person)) company.people.push(person)
      edge(`person:${who.id}`, `meeting:${id}`, 'attends')
      edge(`person:${who.id}`, `account:${company.id}`, 'works-at')
    })
  })
  files.set('graph.json', {
    nodes: [...nodes.values()],
    edges: [...new Map(edges.map((e) => [`${e.from}|${e.to}`, e])).values()]
  })
  files.set('index.json', { schema_version: 2, revision: 1, ingested })
  return [...files].map(([path, value]) => ({ path, value }))
}
