/**
 * multilingual-speaker-patterns.ts — Universal multilingual speaker name extraction & normalization
 * shared by live real-time speaker naming (`live-speaker-clues.ts`) and post-save/import fusion
 * (`speaker-name-resolver.ts`).
 *
 * Covers ALL 72 Métis languages via two layers:
 *   1. Explicit high-precision self-introduction & direct-address handoff rules across 24+ major
 *      business languages (EN, FR, ES, DE, IT, PT, NL, PL, SV, NO, DA, TR, RU, UK, AR, ZH, JA,
 *      KO, HI, EL, CS, SK, RO, HU, FI, ID, MS, VI, HE), handling Title Case, lowercase ASR,
 *      ALL CAPS, CJK/Arabic/Cyrillic/Indic/Hebrew scripts, code-switching, and honorifics.
 *   2. Universal script-agnostic roster vocative extraction (`extractRosterMentions`) with Slavic,
 *      Greek, and Baltic morphological vocative matching (Marku/Marek, Aniu/Anna, Petre/Petros,
 *      Niko/Nikos, Piotrze/Piotr) and strict turn-boundary / vocative position guards so third-party
 *      mentions ("We should ask Sarah about the budget") never misfire as handoffs.
 */
import { isReservedSpeakerName } from './speaker-names'
import { isAnonymousSpeakerName } from './speaker-screen-names'

/** Unicode-aware sentence terminators (Latin, CJK, Arabic/Urdu/Persian, Devanagari/Indic). */
export const UNICODE_SENTENCE_END_RE = /[.!?。！？؟।۔]["'”’»)\]}]*$/u
export const UNICODE_SENTENCE_SPLIT_RE =
  /(?<=[.!?。！？؟।۔]["'”’»)\]}]*)(?:\s+|(?=[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0600-\u06ff\u0900-\u097f]))/u

/** Any-case Unicode letter token for Latin, Polish, Turkish, Nordic, Cyrillic, Greek, Armenian (handles lowercase ASR & ALL CAPS). */
const NAME_WORD = `[\\p{L}][\\p{L}\\p{M}'’-]{1,22}`
const ANY_CASE_NAME = `(${NAME_WORD}(?:\\s+${NAME_WORD})?)`
const ARABIC_WORD = `[\\u0621-\\u064A\\u064B-\\u0652\\u0671-\\u06D3]{2,18}`
const ARABIC_NAME = `(${ARABIC_WORD}(?:\\s+${ARABIC_WORD}){0,2})`
const HEBREW_NAME = `([\\u05D0-\\u05EA]{2,16}(?:\\s+[\\u05D0-\\u05EA]{2,16})?)`
/** Exclude Devanagari danda (U+0964, U+0965) so sentence terminators never enter a captured name. */
const DEVANAGARI_WORD = `[\\u0900-\\u0963\\u0966-\\u097F]{2,18}`
const DEVANAGARI_NAME = `(${DEVANAGARI_WORD}(?:\\s+${DEVANAGARI_WORD})?)`
const CJK_ZH_NAME = `([\\u4E00-\\u9FFF]{2,4})`
const CJK_JA_NAME = `([\\u4E00-\\u9FFF\\u30A0-\\u30FF\\u3041-\\u3096]{1,6})`
const KOREAN_NAME = `([\\uAC00-\\uD7AF]{2,4})`
/** Cross-script name token for code-switching handoffs ("thanks 张伟", "谢谢 Sarah"). */
const CROSS_SCRIPT_NAME = `(${CJK_ZH_NAME.slice(1, -1)}|${KOREAN_NAME.slice(1, -1)}|${NAME_WORD}(?:\\s+${NAME_WORD})?)`

// biome-ignore format: compact table, one entry per line would pass the line ceiling
const MULTILINGUAL_STOP_NAMES = new Set([
  // English
  'a', 'about', 'all', 'also', 'an', 'and', 'anybody', 'anyone', 'are', 'asking', 'at', 'back', 'bad',
  'building', 'busy', 'calling', 'can', 'correct', 'could', 'covering', 'done', 'earlier', 'everybody',
  'everyone', 'fine', 'folks', 'for', 'from', 'glad', 'going', 'good', 'great', 'guys', 'handling',
  'happy', 'helpful', 'here', "here's", 'hey', 'hi', 'hosting', "i'll", "i'm", 'in', 'is', 'it', "it's",
  'joining', 'just', 'late', 'leading', "let's", 'looking', 'managing', 'muted', 'not', 'now', 'of', 'ok',
  'okay', 'on', 'online', 'out', 'plan', 'please', 'presenting', 'ready', 'really', 'right', 'running',
  'saying', 'sharing', 'so', 'sorry', 'speaking', 'still', 'student', 'sure', 'talking', 'team', 'thanks',
  'that', "that's", 'the', 'there', 'thinking', 'this', 'to', 'today', 'tomorrow', 'true', 'trying',
  'update', 'very', 'was', 'we', "we'll", "we're", 'welcome', 'well', "what's", 'will', 'with', 'working', 'would', 'wrong', 'yes', 'yesterday', 'you', 'your',
  // French
  'bonjour', 'salut', 'bonsoir', 'merci', 'tout', 'tous', 'bien', 'ici', 'oui', 'non', 'desole',
  'pret', 'prete', 'content', 'ravi', 'ravie', 'la', 'le', 'les', 'un', 'une', 'des', 'du', 'au',
  'equipe', 'monde', 'en', 'ligne', 'dans', 'sur', 'pour', 'avec', 'etudiant',
  // Spanish
  'hola', 'buenos', 'buenas', 'gracias', 'todos', 'todas', 'bienvenido', 'aqui', 'listo', 'lista',
  'bien', 'equipo', 'si', 'claro', 'bueno', 'perdona', 'disculpa', 'el', 'un', 'una', 'en', 'de',
  // Words that open a sentence after a greeting (English, French, Spanish, Portuguese); none is a first name
  'after', 'aujourd\'hui', 'alors', 'agora', 'ahora', 'antes', 'apres', 'avant', 'before', 'cette', 'ces',
  'comment', 'como', 'cuando', 'depois', 'despues', 'donc', 'elles', 'ellos', 'entao', 'entonces', 'eu',
  'esta', 'este', 'estos', 'estas', 'first', 'hoje', 'hoy', 'how', 'item', 'its', 'je', 'last', 'let', 'leur',
  'leurs', 'meu', 'minha', 'my', 'next', 'nos', 'nosso', 'nossa', 'nossos', 'nossas', 'notre', 'nous',
  'nuestro', 'nuestra', 'nuestros', 'nuestras', 'our', 'ours', 'primeiro', 'primero', 'quand', 'quando',
  'question', 'quick', 'soy', 'sou', 'suis', 'their', 'these', 'they', 'those', 'vamos', 'voces', 'voici',
  'voila', 'votre', 'vous', 'what', 'when', 'where', 'which', 'who', 'why', 'c\'est',
  // German (essential because German capitalizes all nouns)
  'hallo', 'guten', 'danke', 'zusammen', 'alle', 'hier', 'bereit', 'fertig', 'gut', 'ja', 'nein',
  'bitte', 'gerne', 'team', 'leute', 'kollegen', 'kolleginnen', 'freunde', 'herrschaften', 'damen', 'herren', 'neu',
  'lehrer', 'lehrerin', 'entwickler', 'entwicklerin', 'berater', 'beraterin', 'projektleiter', 'projektleiterin',
  'teamleiter', 'teamleiterin', 'praktikant', 'praktikantin', 'studentin', 'kurz', 'mal', 'noch', 'schon', 'wieder', 'dran', 'der', 'die',
  'das', 'den', 'dem', 'ein', 'eine', 'einem', 'einen', 'im', 'am', 'vom', 'zum', 'zur', 'in', 'mit',
  'von', 'aus', 'bei', 'auf', 'meinung', 'buro', 'buero', 'projekt', 'kunde', 'chef', 'kollege',
  // Italian
  'ciao', 'buongiorno', 'buonasera', 'grazie', 'tutti', 'tutte', 'qui', 'pronto', 'pronta', 'bene',
  'si', 'certo', 'prego', 'ragazzi', 'squadra', 'contento', 'felice', 'il', 'lo', 'un', 'una', 'nel',
  // Portuguese
  'ola', 'oi', 'bom', 'boa', 'obrigado', 'obrigada', 'pessoal', 'todos', 'aqui', 'pronto', 'pronta',
  'bem', 'certo', 'claro', 'equipe', 'time', 'sim', 'desculpa', 'um', 'uma', 'no', 'na', 'do', 'da',
  // Dutch
  'allemaal', 'bedankt', 'iedereen', 'klaar', 'goed', 'graag', 'prima', 'jongens', 'mensen', 'de',
  'het', 'een', 'op', 'van', 'voor', 'met', 'aan',
  // Polish
  'czesc', 'dzien', 'dobry', 'dzieki', 'dziekuje', 'wszystkim', 'wszyscy', 'tutaj', 'gotowy', 'gotowa',
  'dobrze', 'tak', 'nie', 'zespol', 'prosze', 'na', 'do', 'od',
  // Nordic (SV/NO/DA)
  'hej', 'hei', 'tack', 'takk', 'tak', 'alla', 'alle', 'har', 'her', 'redo', 'klar', 'bra', 'god',
  'en', 'ett', 'det', 'den', 'pa', 'av',
  // Turkish
  'merhaba', 'selam', 'herkese', 'tesekkurler', 'sagol', 'burada', 'hazir', 'hazirim', 'iyi', 'iyiyim',
  'evet', 'tamam', 'arkadaslar', 'ekip', 'buyur', 'lutfen', 'bir', 'bu', 'cok', 've', 'ile', 'icin',
  // Russian / Ukrainian
  'привет', 'здравствуйте', 'спасибо', 'всем', 'все', 'здесь', 'готов', 'готова', 'хорошо', 'да',
  'привіт', 'дякую', 'всім', 'тут', 'добре', 'команда', 'на', 'не', 'по',
  // Arabic
  'مرحبا', 'اهلا', 'شكرا', 'جميعا', 'الجميع', 'هنا', 'جاهز', 'جاهزة', 'بخير', 'نعم', 'تفضل', 'تفضلي',
  'فريق', 'سلام', 'جماعة', 'شباب', 'اخي', 'اختي', 'ربي', 'الله',
  // Chinese
  '大家', '大家好', '各位', '谢谢', '谢谢大家', '你好', '您好', '好的', '是的', '没有', '准备', '这里',
  '现在', '今天', '我们', '你们', '他们', '一下', '时间', '问题', '这个', '那个',
  // Japanese
  'こんにちは', 'ありがとう', 'ございます', 'よろしく', 'お願い', 'します', 'みんな', '皆さん',
  '大丈夫', 'はい', 'ええ', 'すみません', 'こちら', '今日', 'そう', 'です', 'ます',
  // Korean
  '안녕하세요', '감사합니다', '여러분', '모두', '네', '아니요', '괜찮습니다', '준비', '여기', '오늘',
  '우리', '학생', '회사원', '개발자', '매니저', '선생님',
  // Hindi
  'नमस्ते', 'धन्यवाद', 'सभी', 'तैयार', 'ठीक', 'यहाँ', 'हाँ', 'नहीं', 'हूँ', 'हूं', 'है', 'हैं', 'जी', 'को', 'से', 'और', 'का', 'की',
  // Greek / Czech / Slovak / Romanian / Hungarian / Finnish / Indonesian / Malay / Vietnamese / Hebrew
  'γεια', 'ευχαριστω', 'ολοι', 'εδω', 'ετοιμος', 'καλα', 'ναι', 'οχι',
  'ahoj', 'dobry', 'diky', 'dekuji', 'vsichni', 'tady', 'pripraven',
  'buna', 'multumesc', 'tuturor', 'aici', 'gata', 'bine',
  'sziasztok', 'koszonom', 'mindenki', 'itt', 'kesz', 'jol',
  'moi', 'hei', 'kiitos', 'kaikki', 'taalla', 'valmis', 'hyva',
  'halo', 'terima', 'kasih', 'semuanya', 'semua', 'siap', 'baik', 'sini', 'silakan',
  'xin', 'chao', 'cam', 'on', 'moi', 'nguoi', 'day', 'san', 'sang',
  'שלום', 'תודה', 'לכולם', 'כאן', 'מוכן', 'מוכנה', 'בסדר', 'טוב'
])

/** English / multi-language common verbs/nouns that double as first names (only accept in vocative punctuation or capitalized, never mid-sentence lowercase). */
// biome-ignore format: compact table, one entry per line would pass the line ceiling
const AMBIGUOUS_COMMON_WORD_NAMES = new Set([
  'mark', 'bill', 'will', 'may', 'june', 'april', 'grace', 'hope', 'grant', 'chase', 'art', 'pat', 'rob', 'sue', 'drew', 'max', 'ray', 'joy', 'faith', 'jean', 'guy', 'lane'
])

/** Strip bidi formatting controls and diacritics/tashkeel while preserving composed Hangul/CJK/Arabic/Cyrillic/Indic/Hebrew. */
export function normalizeMultilingualToken(raw: string): string {
  return raw
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/İ/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/ß/g, 'ss')
    .replace(/[łŁ]/g, 'l')
    .replace(/[øØ]/g, 'o')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u064B-\u0652\u0670]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .trim()
}

/**
 * Phonetic skeleton for Latin-script ASR first-name drift (Mark/Marc, Sara/Sarah, Clare/Claire,
 * Sofie/Sophie, Lukas/Lucas, Philipp/Filip, Anna/Ana). Deliberately does NOT fold `ch -> k` or
 * soft `c` (`Chen` != `Ken`, `Celine` != `Keline`).
 */
export function phoneticNameKey(token: string): string {
  const norm = normalizeMultilingualToken(token)
  if (!/^[a-z'-]+$/.test(norm)) return norm
  return norm
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[aou]|$)/g, 'k')
    .replace(/air/g, 'ar')
    .replace(/y/g, 'i')
    .replace(/h$/g, '')
    .replace(/(.)\1+/g, '$1')
}

/**
 * Generate morphological vocative/nominative alternates for Slavic, Greek, and Baltic first names:
 *   Marek <-> Marku, Anna <-> Aniu, Kasia <-> Kasiu, Petros <-> Petre, Nikos <-> Niko,
 *   Πέτρος <-> Πέτρε, Νίκος <-> Νίκο, Piotr <-> Piotrze, Petr <-> Petre, Pawel <-> Pawle,
 *   Giannis <-> Gianni, Tomas <-> Tomai.
 * Deliberately excludes Romance a <-> o so Maria NEVER matches Mario.
 */
export function vocativeAlternates(normToken: string): string[] {
  const out = new Set<string>()
  if (normToken.length < 3) return []
  const add = (v: string): void => {
    if (v.length >= 3 && v !== normToken) out.add(v)
  }
  // Polish / Czech / Slovak
  if (normToken.endsWith('ek') && normToken.length >= 4) add(normToken.slice(0, -2) + 'ku')
  if (normToken.endsWith('ku') && normToken.length >= 4) add(normToken.slice(0, -2) + 'ek')
  if (normToken.endsWith('nna') && normToken.length >= 4) add(normToken.slice(0, -3) + 'niu')
  if (normToken.endsWith('na') && normToken.length >= 4) add(normToken.slice(0, -2) + 'niu')
  if (normToken.endsWith('niu') && normToken.length >= 4) {
    add(normToken.slice(0, -3) + 'na')
    add(normToken.slice(0, -3) + 'nna')
  }
  if (normToken.endsWith('ia') && normToken.length >= 4) add(normToken.slice(0, -2) + 'iu')
  if (normToken.endsWith('iu') && normToken.length >= 4) add(normToken.slice(0, -2) + 'ia')
  if (normToken.endsWith('ze') && normToken.length >= 5 && !/[aeiou]ze$/.test(normToken)) {
    add(normToken.slice(0, -2))
  }
  if (normToken.endsWith('r') && normToken.length >= 4) {
    add(normToken + 'ze')
    add(normToken + 'e')
  }
  if (normToken.endsWith('tre') && normToken.length >= 5) add(normToken.slice(0, -1))
  if (normToken.endsWith('el') && normToken.length >= 4) add(normToken.slice(0, -2) + 'le')
  if (normToken.endsWith('le') && normToken.length >= 4) add(normToken.slice(0, -2) + 'el')
  // Greek (Latin transliteration & native Greek script)
  if (normToken.endsWith('os') && normToken.length >= 5) {
    add(normToken.slice(0, -2) + 'e')
    add(normToken.slice(0, -1))
  }
  if (normToken.endsWith('e') && normToken.length >= 4) add(normToken.slice(0, -1) + 'os')
  if (normToken.endsWith('o') && normToken.length >= 4) add(normToken + 's')
  if (normToken.endsWith('ος') && normToken.length >= 5) {
    add(normToken.slice(0, -2) + 'ε')
    add(normToken.slice(0, -1))
  }
  if (normToken.endsWith('ε') && normToken.length >= 4) add(normToken.slice(0, -1) + 'ος')
  if (normToken.endsWith('ο') && normToken.length >= 4) add(normToken + 'ς')
  // Greek/Lithuanian -is <-> -i, -as <-> -ai
  if (normToken.endsWith('is') && normToken.length >= 5) add(normToken.slice(0, -1))
  if (normToken.endsWith('i') && normToken.length >= 4) add(normToken + 's')
  if (normToken.endsWith('as') && normToken.length >= 5) add(normToken.slice(0, -2) + 'ai')
  if (normToken.endsWith('ai') && normToken.length >= 5) add(normToken.slice(0, -2) + 'as')
  return [...out]
}

export function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let diffs = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
    } else {
      diffs++
      if (diffs > 1) return false
      if (a.length > b.length) i++
      else if (b.length > a.length) j++
      else {
        i++
        j++
      }
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1
}

function stripHonorifics(raw: string): string {
  return raw
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .replace(/[.,!?;:،。！？؟।۔]+$/u, '')
    .replace(/(?:さん|様|さま|くん|ちゃん|先生|氏)$/u, '')
    .replace(/(?:\s*(?:님|씨|선생님|팀장님|대표님))$/u, '')
    .replace(/(?:先生|女士|小姐|老师|经理|总)$/u, '')
    .trim()
}

/** Format an all-lowercase or ALL-CAPS Latin extracted name to clean Title Case when no roster supplies exact casing. */
function normalizeLatinDisplayCase(name: string): string {
  const isAllLower = name === name.toLowerCase() && name !== name.toUpperCase()
  const isAllUpper = name === name.toUpperCase() && name !== name.toLowerCase()
  if (!isAllLower && !isAllUpper) return name
  return name
    .split(/\s+/)
    .map((part) => (part.length > 0 ? part[0].toLocaleUpperCase() + part.slice(1).toLocaleLowerCase() : part))
    .join(' ')
}

function cleanExtractedName(raw: string): string | null {
  const stripped = stripHonorifics(raw)
  if (!stripped) return null
  // CJK names have no spaces (up to 6 chars for katakana / multi-kanji Japanese names)
  if (/^[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+$/u.test(stripped)) {
    if (stripped.length < 2 || stripped.length > 6) return null
    if (MULTILINGUAL_STOP_NAMES.has(stripped)) return null
    if (
      /^(?:准备|正在|已经|非常|有点|刚刚|今天|现在|我们|你们|大家|各位|没有|可以|需要|觉得|知道|你|您|我|这|那|一|下|大|小|们|很|也|都|就|再)/u.test(
        stripped
      )
    ) {
      return null
    }
    if (/[的了吗呢吧]$/u.test(stripped)) return null
    if (isReservedSpeakerName(stripped) || isAnonymousSpeakerName(stripped)) return null
    return stripped
  }
  const parts = stripped.split(/\s+/).filter(Boolean)
  const isArabicOrCjk = /[\u0600-\u06FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/u.test(stripped)
  const maxTokens = isArabicOrCjk ? 3 : 2
  if (parts.length === 0 || parts.length > maxTokens) return null

  const firstNorm = normalizeMultilingualToken(parts[0]).replace(/’/g, "'")
  // "Elle" is a first name; the French pronoun is told apart by its small letter.
  if (firstNorm.length < 2 || parts[0] === 'elle' || MULTILINGUAL_STOP_NAMES.has(firstNorm)) return null

  const firstStartsUpper = /^\p{Lu}/u.test(parts[0])
  const kept: string[] = [parts[0]]
  for (let i = 1; i < parts.length; i++) {
    const pNorm = normalizeMultilingualToken(parts[i])
    if (pNorm.length < 2 || MULTILINGUAL_STOP_NAMES.has(pNorm)) break
    // If ASR produced a Capitalized first name followed by a lowercase word (comma-dropped clause like
    // "Hi I'm Sarah let's review" or "Hi I'm David jump in"), stop before the lowercase verb/clause.
    if (firstStartsUpper && /^\p{Ll}/u.test(parts[i])) break
    kept.push(parts[i])
  }
  const joined = normalizeLatinDisplayCase(kept.join(' '))
  if (isReservedSpeakerName(joined) || isAnonymousSpeakerName(joined)) return null
  return joined
}

/** True when a thanks-style clause continues with past-tense praise ("Thank you, Sarah, that was helpful / for the update / earlier") rather than handing the floor to the next speaker. */
const PAST_THANKS_PRAISE_RE =
  /(?:^|[\s,])(?:that was|it was|for the|for sharing|for sending|for covering|for walking|earlier|so much for)\b/iu

/** High-precision multilingual self-introduction patterns across 24+ languages (Unicode-native, handles Title Case, lowercase ASR & ALL CAPS). */
// biome-ignore format: compact table, one entry per line would pass the line ceiling
const SELF_INTRO_REGEXES: readonly RegExp[] = [
  // English (with greeting or bare self-intro)
  new RegExp(`(?:^|[\\s,!.?])(?:hi|hello|hey)[\\s,]+(?:everyone[\\s,]+|all[\\s,]+|folks[\\s,]+)?(?:i['’]m|i am|this is|my name is)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:my name is|this is)\\s+${ANY_CASE_NAME}\\s+(?:speaking|here|from|at|with|joining)\\b`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:i['’]m|i am|my name is|this is)\\s+${ANY_CASE_NAME}(?=[\\s,!.?]|$)`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(${NAME_WORD})\\s+here[\\s,!.]*(?:i['’]m|from|on|just|let|wanted|quick)`, 'iu'),
  // French
  new RegExp(`(?:^|[\\s,!.?])(?:bonjour|salut|bonsoir)[\\s,]+(?:[àa]\\s+tous[\\s,]+|tous[\\s,]+|tout\\s+le\\s+monde[\\s,]+)?(?:je suis|je m['’]appelle|c['’]est|ici)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:je m['’]appelle|je suis)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Spanish
  new RegExp(`(?:^|[\\s,!.?¡])(?:hola|buenos d[ií]as|buenas(?: tardes| noches)?)[\\s,]+(?:a todos[\\s,]+|todos[\\s,]+)?(?:soy|me llamo|mi nombre es)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:me llamo|mi nombre es|habla)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // German
  new RegExp(`(?:^|[\\s,!.?])(?:hallo|guten morgen|guten tag|servus|moin)[\\s,]+(?:zusammen[\\s,]+|alle[\\s,]+|allerseits[\\s,]+)?(?:ich bin|mein name ist|ich hei(?:ß|ss)e|hier ist)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:mein name ist|ich hei(?:ß|ss)e|hier spricht)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Italian
  new RegExp(`(?:^|[\\s,!.?])(?:ciao|buongiorno|buonasera|salve)[\\s,]+(?:a tutti[\\s,]+|tutti[\\s,]+)?(?:sono|mi chiamo|il mio nome [èe])\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:mi chiamo|il mio nome [èe])\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Portuguese
  new RegExp(`(?:^|[\\s,!.?])(?:ol[áa]|oi|bom dia|boa tarde|boa noite)[\\s,]+(?:pessoal[\\s,]+|a todos[\\s,]+|todos[\\s,]+)?(?:eu sou|sou o|sou a|sou|meu nome [ée]|me chamo|aqui [ée])\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:meu nome [ée]|me chamo|aqui quem fala [ée])\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Dutch
  new RegExp(`(?:^|[\\s,!.?])(?:hallo|hoi|goedemorgen|goedemiddag)[\\s,]+(?:allemaal[\\s,]+|iedereen[\\s,]+)?(?:ik ben|mijn naam is|ik heet|met)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:mijn naam is|ik heet)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Polish
  new RegExp(`(?:^|[\\s,!.?])(?:cze[śs][ćc]|dzie[ńn] dobry|hej)[\\s,]+(?:wszystkim[\\s,]+)?(?:jestem|nazywam si[ęe]|mam na imi[ęe]|tu)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:nazywam si[ęe]|mam na imi[ęe])\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Swedish / Norwegian / Danish
  new RegExp(`(?:^|[\\s,!.?])(?:hej|hei|god morgon|god morgen)[\\s,]+(?:alla[\\s,]+|alle[\\s,]+)?(?:jag heter|jeg heter|jeg hedder|mitt namn [äa]r|mit navn er|jag [äa]r|det [äa]r)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:jag heter|jeg heter|jeg hedder|mitt namn [äa]r|mit navn er)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Turkish
  new RegExp(`(?:^|[\\s,!.?])(?:merhaba|selam|g[üu]nayd[ıi]n)[\\s,]+(?:herkese[\\s,]+|arkada[şs]lar[\\s,]+)?(?:ben|ad[ıi]m|ismim)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:ad[ıi]m|[İi]smim)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Russian & Ukrainian (Cyrillic)
  new RegExp(`(?:^|[\\s,!.?])(?:привет|здравствуйте|добрый день|привіт|вітаю)[\\s,]+(?:всем[\\s,]+|всім[\\s,]+|коллеги[\\s,]+)?(?:меня зовут|мене звати|я|это|це)\\s+${ANY_CASE_NAME}`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:меня зовут|мене звати)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  // Greek
  new RegExp(`(?:^|[\\s,!.?])(?:γεια σας|καλημέρα)[\\s,]+(?:είμαι [οη]\\s+|είμαι\\s+|με λένε\\s+)${ANY_CASE_NAME}`, 'iu'),
  // Czech / Slovak
  new RegExp(`(?:^|[\\s,!.?])(?:ahoj|dobr[ýy] den)[\\s,]+(?:v[šs]ichni[\\s,]+|v[šs]etci[\\s,]+)?(?:jsem|som|jmenuji se|vol[áa]m sa)\\s+${ANY_CASE_NAME}`, 'iu'),
  // Romanian
  new RegExp(`(?:^|[\\s,!.?])(?:bun[ăa]|salut)[\\s,]+(?:tuturor[\\s,]+)?(?:sunt|m[ăa] numesc)\\s+${ANY_CASE_NAME}`, 'iu'),
  // Hungarian (Name-first: "Gábor vagyok" or "A nevem Eszter")
  new RegExp(`(?:^|[\\s,!.?])(?:a nevem)\\s+${ANY_CASE_NAME}(?:[\\s,.!?]|$)`, 'iu'),
  new RegExp(`(?:^|[\\s,!.?])(?:sziasztok|szia|j[óo] napot)[\\s,]+${ANY_CASE_NAME}\\s+vagyok`, 'iu'),
  // Finnish
  new RegExp(`(?:^|[\\s,!.?])(?:moi|hei|terve)[\\s,]+(?:kaikki[\\s,]+)?(?:olen|nimeni on|t[äa][äa]ll[äa] on)\\s+${ANY_CASE_NAME}`, 'iu'),
  // Indonesian / Malay
  new RegExp(`(?:^|[\\s,!.?])(?:halo|hai|selamat (?:pagi|siang|sore))[\\s,]+(?:semuanya[\\s,]+|semua[\\s,]+)?(?:saya|nama saya)\\s+${ANY_CASE_NAME}`, 'iu'),
  // Vietnamese
  new RegExp(`(?:^|[\\s,!.?])(?:xin ch[àa]o|ch[àa]o)[\\s,]+(?:m[ọo]i ng[ườu][ờo]i[\\s,]+|c[ảa] nh[àa][\\s,]+)?(?:t[ôo]i l[àa]|t[êe]n t[ôo]i l[àa]|m[ìi]nh l[àa])\\s+${ANY_CASE_NAME}`, 'iu'),
  // Arabic (uncased, tolerates bidi marks & harakat)
  new RegExp(`(?:^|[\\s\\u200E\\u200F،,.!?])(?:مرحبا|أهلا|اهلا|السلام عليكم)(?:[\\s،,]+(?:جميعا|جميعاً|بالجميع))?[\\s،,]+(?:أنا|انا|اسمي|معكم)\\s+${ARABIC_NAME}`, 'u'),
  new RegExp(`(?:^|[\\s\\u200E\\u200F،,.!?])(?:اسمي|معكم)\\s+${ARABIC_NAME}(?:[\\s،,.!?؟]|$)`, 'u'),
  // Hebrew (uncased)
  new RegExp(`(?:^|[\\s\\u200E\\u200F,.!?])(?:שלום|היי)(?:[\\s,]+לכולם)?[\\s,]+(?:אני|שמי|קוראים לי)\\s+${HEBREW_NAME}`, 'u'),
  // Hindi (Devanagari, both with greeting and bare "मैं NAME हूँ" / "मेरा नाम NAME है")
  new RegExp(`(?:^|[\\s,.!?।])(?:नमस्ते|हेलो)(?:[\\s,]+(?:सभी को|दोस्तों))?[\\s,]+(?:मैं|मेरा नाम)\\s+${DEVANAGARI_NAME}`, 'u'),
  new RegExp(`(?:^|[\\s,.!?।])मेरा नाम\\s+${DEVANAGARI_NAME}\\s+है`, 'u'),
  new RegExp(`(?:^|[\\s,.!?।])मैं\\s+${DEVANAGARI_NAME}\\s+हूँ`, 'u'),
  // Chinese (Mandarin / Cantonese, no spaces)
  new RegExp(`(?:大家好|各位好|你好|您好|嗨)[，,\\s]*(?:我是|我叫|我叫做)${CJK_ZH_NAME}`, 'u'),
  new RegExp(`(?:^|[，,。！？\\s])(?:我是|我叫)${CJK_ZH_NAME}(?:[，,。！？\\s]|$)`, 'u'),
  // Japanese (require at least one kanji/katakana in です form so pure hiragana "そうです" is rejected)
  new RegExp(`(?:こんにちは|おはようございます|こんばんは|お疲れ様です|よろしくお願いします)[、,\\s]*(?:私は|わたくし)?([\\u4E00-\\u9FFF\\u30A0-\\u30FF][\\u4E00-\\u9FFF\\u30A0-\\u30FF\\u3041-\\u3096]{0,5})(?:です|と申します|といいます)`, 'u'),
  new RegExp(`(?:^|[、,。！？\\s])${CJK_JA_NAME}と申します`, 'u'),
  // Korean (explicit 제 이름은, or 저는 NAME + honorific / 3-syllable full name guarded by stopwords)
  new RegExp(`(?:^|[,.\\s])제 이름은\\s*${KOREAN_NAME}(?:입니다|이에요|예요)`, 'u'),
  new RegExp(`(?:안녕하세요|반갑습니다|안녕하십니까)[,.\\s]*(?:저는|제 이름은)\\s*${KOREAN_NAME}(?:님|씨)?(?:입니다|이에요|예요|라고 합니다)`, 'u')
]

/** High-precision multilingual direct-address handoff patterns (names the NEXT speaker to reply). */
// biome-ignore format: compact table, one entry per line would pass the line ceiling
const ADDRESS_HANDOFF_REGEXES: readonly RegExp[] = [
  // Thanks-style cues (checked against PAST_THANKS_PRAISE_RE so "Thank you, Sarah, that was helpful" is not a handoff)
  new RegExp(
    `(?:^|[\\s.!?¡¿])(?:` +
      `thanks|thank you|merci|gracias|danke(?: sch[öo]n)?|vielen dank|grazie|obrigado|obrigada|bedankt|dank je|` +
      `dzi[ęe]ki|dzi[ęe]kuj[ęe]|tack|takk|tak|te[şs]ekk[üu]rler|sa[ğg] ol|спасибо|дякую|ευχαριστ[ώω]|` +
      `d[íi]ky|d[ěe]kuji|mul[țt]umesc|k[öo]sz[öo]n[öo]m|kiitos|terima kasih|c[ảa]m [ơo]n` +
      `)[\\s,]+${CROSS_SCRIPT_NAME}(?:[\\s,?.!]|$)`,
    'giu'
  ),
  // Explicit floor-handoff & greeting cues (cross-script enabled so "thanks 张伟" / "go ahead 张伟" work)
  new RegExp(
    `(?:^|[\\s.!?¡¿])(?:` +
      `over to you|go ahead|what do you think|your turn|take it away|hey|hi|hello|` +
      `[àa] toi|vas-y|bonjour|salut|` +
      `adelante|te paso la palabra|qu[ée] opinas|hola|` +
      `du bist dran|bitte|was meinst du|hallo|` +
      `a te|prego|cosa ne pensi|ciao|` +
      `com voc[êe]|pode ir|ol[áa]|` +
      `aan jou|ga je gang|` +
      `oddaj[ęe] g[łl]os|prosz[ęe]|` +
      `din tur|vars[åa]god|` +
      `s[öo]z sende|buyur|` +
      `тебе слово|твоя черга|прошу|` +
      `σειρ[άα] σου|` +
      `jsi na [řr]ad[ěe]|` +
      `ai cuv[âa]ntul|` +
      `te j[öo]ssz|` +
      `ole hyv[äa]|` +
      `silakan|` +
      `m[ờo]i` +
      `)[\\s,]+${CROSS_SCRIPT_NAME}(?:[\\s,?.!]|$)`,
    'giu'
  ),
  // Name-first handoff ("Sarah, over to you", "Aniu, twoja kolej", "Πέτρε, σειρά σου", "Lukas, was meinst du")
  new RegExp(
    `(?:^|[\\s.!?])(${NAME_WORD})[\\s,]+(?:` +
      `over to you|go ahead|what do you think|your turn|can you|could you|do you|are you|will you|would you|` +
      `[àa] toi|vas-y|tu peux|peux-tu|qu['’]en penses|` +
      `adelante|te toca|qu[ée] opinas|puedes|` +
      `du bist dran|was meinst du|kannst du|bitte|` +
      `a te|cosa ne pensi|puoi|` +
      `com voc[êe]|sua vez|o que voc[êe] acha|pode|` +
      `aan jou|wat denk je|kun je|` +
      `twoja kolej|co my[śs]lisz|mo[żz]esz|` +
      `din tur|vad tycker du|kan du|` +
      `s[öo]z sende|ne d[üu][şs][üu]n[üu]yorsun|` +
      `тебе слово|что думаешь|твоя черга|` +
      `σειρ[άα] σου|τι νομίζεις` +
      `)`,
    'giu'
  ),
  // Arabic handoffs (no bare `يا` so "يا سلام" never matches)
  new RegExp(`(?:^|[\\s\\u200E\\u200F،,.!?؟])(?:شكراً|شكرا|تفضل|تفضلي|ما رأيك يا|شكراً يا|شكرا يا)\\s+${ARABIC_NAME}(?:[\\s،,.!?؟]|$)`, 'gu'),
  // Hebrew handoffs
  new RegExp(`(?:^|[\\s\\u200E\\u200F,.!?])(?:תודה|תורך|מה דעתך)[\\s,]+${HEBREW_NAME}(?:[\\s,.!?]|$)`, 'gu'),
  // Hindi handoffs
  new RegExp(`(?:^|[\\s,.!?।])(?:धन्यवाद|शुक्रिया|आप बताइए)[\\s,]+${DEVANAGARI_NAME}(?:[\\s,.!?।]|$)`, 'gu'),
  // Chinese handoffs (cross-script enabled: "谢谢张伟", "谢谢 Sarah", "下面请王芳", "李娜，你怎么看")
  new RegExp(`(?:谢谢|感谢|下面请|有请|请问|交给)\\s*(${CJK_ZH_NAME.slice(1, -1)}|${NAME_WORD}(?:\\s+${NAME_WORD})?)(?:先生|女士|老师|总)?`, 'gu'),
  new RegExp(`(?:^|[，,。！？\\s])${CJK_ZH_NAME}[，,、\\s]+(?:你怎么看|你觉得|请你|请发言|到你了|你来说)`, 'gu'),
  // Japanese handoffs ("ありがとう、鈴木さん", "鈴木さん、お願いします")
  new RegExp(`(?:ありがとう|ありがとうございます)[、,\\s]*${CJK_JA_NAME}(?:さん|様|くん|ちゃん)`, 'gu'),
  new RegExp(`(?:^|[、,。！？\\s])${CJK_JA_NAME}(?:さん|様|くん|ちゃん)[、,\\s]*(?:お願い|いかがですか|どう思いますか|どうぞ|お願いします)`, 'gu'),
  // Korean handoffs ("감사합니다 민수님", "지영님, 어떻게 생각하세요")
  new RegExp(`(?:감사합니다|고맙습니다|부탁드립니다)[,.\\s]*${KOREAN_NAME}(?:님|씨)`, 'gu'),
  new RegExp(`(?:^|[,.\\s])${KOREAN_NAME}(?:님|씨)[,.\\s]*(?:어떻게 생각|부탁|말씀해|차례)`, 'gu')
]

/** Written text gives a name its capital, so "Hello, our team" and "Hola, soy nuevo" name nobody. A sentence without
 *  any capital cannot tell, and scripts without capitals are not affected. */
function writtenAsName(match: RegExpExecArray, text: string): boolean {
  if (!/^\p{Ll}/u.test(match[1])) return true
  const at = match.index + match[0].indexOf(match[1])
  const before = text.slice(0, at).replace(/^[\s\S]*[.!?…\n]/, '')
  const after = text.slice(at).replace(/[.!?…\n][\s\S]*$/, '')
  return !/\p{Lu}/u.test(before + after)
}

/** Extract a self-introduced speaker name from an utterance in any supported language. */
export function extractMultilingualSelfIntro(text: string): string | null {
  for (const re of SELF_INTRO_REGEXES) {
    const m = re.exec(text)
    if (m?.[1] && writtenAsName(m, text)) {
      const cleaned = cleanExtractedName(m[1])
      if (cleaned) return cleaned
    }
  }
  return null
}

/** Extract direct-address handoff target names from an utterance in any supported language. */
export function extractMultilingualAddressHandoffs(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (let rIdx = 0; rIdx < ADDRESS_HANDOFF_REGEXES.length; rIdx++) {
    const re = ADDRESS_HANDOFF_REGEXES[rIdx]
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      // Index 0 is the thanks-style regex: reject past-tense praise ("Thank you, Sarah, that was helpful")
      if (rIdx === 0) {
        const afterMatch = text.slice(m.index + m[0].length)
        if (PAST_THANKS_PRAISE_RE.test(afterMatch)) continue
      }
      const cleaned = m[1] && writtenAsName(m, text) ? cleanExtractedName(m[1]) : null
      if (!cleaned) continue
      const key = normalizeMultilingualToken(cleaned)
      if (!seen.has(key)) {
        seen.add(key)
        found.push(cleaned)
      }
    }
  }
  return found
}

interface CompiledVocativeMatchers {
  isNonSpaced: boolean
  leading: RegExp
  trailing: RegExp
  commaBounded: RegExp
  ambiguousTrailing: RegExp
  questionInitial: RegExp
}

const VOCATIVE_CACHE_MAX = 512
const vocativeMatcherCache = new Map<string, CompiledVocativeMatchers>()
const NON_SPACED_SCRIPT_RE = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f\u1780-\u17ff]/u
const TRAILING_QUESTION_RE = /[?？؟]\s*$/u

function getVocativeMatchers(needle: string): CompiledVocativeMatchers {
  let cached = vocativeMatcherCache.get(needle)
  if (cached) return cached
  const isNonSpaced = NON_SPACED_SCRIPT_RE.test(needle)
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  cached = {
    isNonSpaced,
    leading: new RegExp(`^\\s*${escaped}\\s*[,:!]`, 'u'),
    trailing: new RegExp(`[,\\s]${escaped}\\s*[?!。！？؟।۔]*$`, 'u'),
    commaBounded: new RegExp(`,\\s*${escaped}\\s*[,?!.]`, 'u'),
    ambiguousTrailing: new RegExp(`,\\s*${escaped}\\s*[?!.]*$`, 'u'),
    questionInitial: new RegExp(`(?:^|[.!?。！？؟।۔]\\s*)(?:[\\p{L}'’-]+\\s+)?${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u')
  }
  if (vocativeMatcherCache.size >= VOCATIVE_CACHE_MAX) {
    const oldest = vocativeMatcherCache.keys().next().value
    if (oldest !== undefined) vocativeMatcherCache.delete(oldest)
  }
  vocativeMatcherCache.set(needle, cached)
  return cached
}

/**
 * True when `needle` appears in a vocative / turn-boundary position inside `normText`
 * (e.g. leading `"Name, ..."`, trailing `", Name?"`, or `"Name!"`), rather than buried as a
 * third-party subject mid-sentence (`"We should ask Sarah about the budget"` or `"mark the date"`).
 */
function containsVocativeToken(rawText: string, normText: string, needle: string): boolean {
  // Fast O(n) native substring pre-check skips regex work completely on >95% of turns.
  if (!needle || !normText.includes(needle)) return false
  const m = getVocativeMatchers(needle)
  if (m.isNonSpaced) {
    // Non-spaced scripts (Thai, CJK, Khmer, Lao, Burmese): allow direct substring match (handles honorific prefixes like Thai คุณสมชาย)
    return true
  }
  // If needle is an ambiguous English verb/noun ("mark", "will", "hope"), require explicit vocative punctuation
  // (leading "Mark, ..." or trailing ", Mark?" / ", Mark!") so "mark the date" NEVER triggers.
  const leadingVocative = m.leading.test(normText)
  const trailingVocative = m.trailing.test(normText)
  const commaBoundedVocative = m.commaBounded.test(normText)
  if (AMBIGUOUS_COMMON_WORD_NAMES.has(needle)) {
    // Also reject lowercase sentence-start verb ("mark the date")
    return leadingVocative || commaBoundedVocative || m.ambiguousTrailing.test(normText)
  }
  if (leadingVocative || trailingVocative || commaBoundedVocative) return true
  // Sentence-initial vocative (optionally preceded by a single greeting word like Swahili "Asante Amina ...?")
  // when the turn asks a direct question. Never fires on mid-sentence mentions like "Should we ask Sarah ...?".
  if (TRAILING_QUESTION_RE.test(rawText)) {
    return m.questionInitial.test(normText)
  }
  return false
}

/**
 * Universal 72-language roster vocative detector:
 * Scans ANY utterance (in any script or language — Thai, Tamil, Catalan, Swahili, Georgian, etc.)
 * for vocative / turn-boundary direct-address mentions of known calendar attendees (including
 * Slavic/Greek/Baltic vocative inflections). Third-party mid-sentence mentions ("We should ask
 * Sarah about the budget") are rejected.
 */
export function isPastThanksPraiseUtterance(text: string): boolean {
  return /\b(?:thanks|thank\s+you|merci|gracias|danke|grazie|obrigad[oa])\b[^.!?]{0,40}(?:that was|it was|for the|for sharing|for sending|for covering|for walking|earlier|so much for)\b/iu.test(
    text
  )
}

export function extractRosterMentions(
  text: string,
  attendees: readonly string[],
  operatorName: string | null = null
): string[] {
  if (!text || attendees.length === 0) return []
  if (isPastThanksPraiseUtterance(text)) return []
  const normText = normalizeMultilingualToken(text)
  const opNorm = operatorName ? normalizeMultilingualToken(operatorName) : null
  const opFirst = opNorm ? opNorm.split(/\s+/)[0] : null

  // Count how many attendees share each first name so we never fire on ambiguous first names
  const firstNameCounts = new Map<string, number>()
  for (const a of attendees) {
    const f = normalizeMultilingualToken(a).split(/\s+/)[0]
    if (f) firstNameCounts.set(f, (firstNameCounts.get(f) ?? 0) + 1)
  }

  const matched: string[] = []
  const seen = new Set<string>()

  for (const attendee of attendees) {
    const clean = attendee.trim()
    if (!clean || isReservedSpeakerName(clean) || isAnonymousSpeakerName(clean)) continue
    const normFull = normalizeMultilingualToken(clean)
    if (!normFull) continue
    if (opNorm && normFull === opNorm) continue
    if (MULTILINGUAL_STOP_NAMES.has(normFull)) continue

    let hit = false
    if (normFull.length >= 2 && containsVocativeToken(text, normText, normFull)) {
      hit = true
    } else {
      const first = normFull.split(/\s+/)[0]
      const isCjk = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/u.test(first)
      const minLen = isCjk ? 2 : 3
      if (
        first &&
        first.length >= minLen &&
        first !== opFirst &&
        !MULTILINGUAL_STOP_NAMES.has(first) &&
        (firstNameCounts.get(first) ?? 0) === 1
      ) {
        if (containsVocativeToken(text, normText, first)) {
          hit = true
        } else {
          for (const alt of vocativeAlternates(first)) {
            if (!MULTILINGUAL_STOP_NAMES.has(alt) && containsVocativeToken(text, normText, alt)) {
              hit = true
              break
            }
          }
        }
      }
    }

    if (hit && !seen.has(normFull)) {
      seen.add(normFull)
      matched.push(clean)
    }
  }

  return matched
}

/** True when a candidate name token matches a self-introduced speaker token-wise (avoids `Ann` dropping `Anna` or `李伟` dropping `李娜`). */
export function isSamePersonTokenMatch(attendeeName: string, selfIntroName: string): boolean {
  const aNorm = normalizeMultilingualToken(attendeeName)
  const sNorm = normalizeMultilingualToken(selfIntroName)
  if (!aNorm || !sNorm) return false
  if (aNorm === sNorm) return true
  const aTokens = aNorm.split(/\s+/).filter(Boolean)
  const sTokens = sNorm.split(/\s+/).filter(Boolean)
  if (aTokens.length > 0 && sTokens.length > 0 && aTokens[0] === sTokens[0]) {
    if (sTokens.length === 1 || aTokens.length === 1) return true
    return aTokens[aTokens.length - 1] === sTokens[sTokens.length - 1]
  }
  // CJK exact containment only when one is strictly shorter than the other (e.g., "佐藤" in "佐藤健二", NOT "李伟" vs "李娜")
  if (/^[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+$/u.test(sNorm) && sNorm.length < aNorm.replace(/\s+/g, '').length) {
    const aCompact = aNorm.replace(/\s+/g, '')
    return aCompact.startsWith(sNorm) || aCompact.endsWith(sNorm)
  }
  return false
}

/**
 * Expand a spoken name candidate against the meeting's calendar attendee list.
 * Supports:
 *   1. Exact full-name match
 *   2. Unambiguous exact first-name match (rejecting conflicting family names: "John Smith" != "John Wu")
 *   3. Slavic/Greek/Baltic morphological vocative match (Marku -> Marek, Aniu -> Anna, Petre -> Petros, Niko -> Nikos)
 *   4. CJK surname/given-name prefix/suffix containment ("佐藤" -> "佐藤健二", "민수" -> "김민수")
 *   5. Safe Latin ASR phonetic match ("Mark" -> "Marc", "Sara" -> "Sarah", "Lukas" -> "Lucas") without `ch->k` or blind edit-1
 */
export function matchCandidateToRoster(
  candidate: string,
  attendees: readonly string[],
  operatorName: string | null
): { resolved: string; rosterMatched: boolean } | null {
  const normCand = normalizeMultilingualToken(candidate)
  if (!normCand) return null
  const candParts = normCand.split(/\s+/).filter(Boolean)
  const candFirst = candParts[0] ?? ''
  const candLast = candParts.length >= 2 ? candParts[candParts.length - 1] : null

  // Never assign the operator's own name to a remote speaker cluster
  if (operatorName) {
    const opNorm = normalizeMultilingualToken(operatorName)
    const opFirst = opNorm.split(/\s+/)[0]
    if (normCand === opNorm || (opFirst && normCand === opFirst)) {
      const otherWithFirst = attendees.filter((a) => {
        const na = normalizeMultilingualToken(a)
        return na !== opNorm && na.split(/\s+/)[0] === normCand
      })
      if (otherWithFirst.length !== 1) return null
      return { resolved: otherWithFirst[0], rosterMatched: true }
    }
  }

  const familyCompatible = (attendee: string): boolean => {
    if (!candLast) return true
    const aParts = normalizeMultilingualToken(attendee).split(/\s+/).filter(Boolean)
    if (aParts.length < 2) return true
    const aLast = aParts[aParts.length - 1]
    return aLast === candLast || phoneticNameKey(aLast) === phoneticNameKey(candLast)
  }

  if (attendees.length === 0) return { resolved: normalizeLatinDisplayCase(candidate), rosterMatched: false }

  // 1. Exact full-name match
  const exact = attendees.find((a) => normalizeMultilingualToken(a) === normCand)
  if (exact) return { resolved: exact, rosterMatched: true }

  // 2. Unambiguous exact first-name match (respecting conflicting family names!)
  const firstMatches = attendees.filter((a) => {
    const aFirst = normalizeMultilingualToken(a).split(/\s+/)[0]
    return aFirst === candFirst && familyCompatible(a)
  })
  if (firstMatches.length === 1) return { resolved: firstMatches[0], rosterMatched: true }
  // If candidate gave a full name ("John Smith") whose first name exists on the roster with a DIFFERENT
  // family name ("John Wu"), do NOT fall through to fuzzy match or mis-bind "John Wu".
  if (candLast) {
    const firstConflict = attendees.some((a) => normalizeMultilingualToken(a).split(/\s+/)[0] === candFirst)
    if (firstConflict) return null
  }

  // 3. Slavic / Greek / Baltic morphological vocative match (Marku -> Marek, Aniu -> Anna, Petre -> Petros, Niko -> Nikos)
  const vocAlts = new Set(vocativeAlternates(candFirst))
  if (vocAlts.size > 0 && firstMatches.length === 0) {
    const vocMatches = attendees.filter((a) => {
      const aFirst = normalizeMultilingualToken(a).split(/\s+/)[0]
      if (!aFirst || !familyCompatible(a)) return false
      return vocAlts.has(aFirst) || vocativeAlternates(aFirst).includes(candFirst)
    })
    if (vocMatches.length === 1) return { resolved: vocMatches[0], rosterMatched: true }
  }

  // 4. CJK containment match ("佐藤" -> "佐藤健二", "민수" -> "김민수", "张伟" -> "张伟")
  if (/^[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]{2,4}$/u.test(normCand)) {
    const cjkMatches = attendees.filter((a) => {
      const na = normalizeMultilingualToken(a).replace(/\s+/g, '')
      return na.startsWith(normCand) || na.endsWith(normCand)
    })
    if (cjkMatches.length === 1) return { resolved: cjkMatches[0], rosterMatched: true }
  }

  // 5. Safe Latin ASR phonetic match (length >= 4, exact phonetic key only — no blind edit-1)
  if (candFirst.length >= 4 && firstMatches.length === 0 && /^[a-z'-]+$/.test(candFirst)) {
    const candPhon = phoneticNameKey(candFirst)
    const fuzzyMatches = attendees.filter((a) => {
      const aFirst = normalizeMultilingualToken(a).split(/\s+/)[0]
      if (!aFirst || aFirst.length < 4 || !/^[a-z'-]+$/.test(aFirst)) return false
      return phoneticNameKey(aFirst) === candPhon && familyCompatible(a)
    })
    if (fuzzyMatches.length === 1) return { resolved: fuzzyMatches[0], rosterMatched: true }
  }

  return { resolved: normalizeLatinDisplayCase(candidate), rosterMatched: false }
}

/** Exported word pattern for extension consumers. */
export const MULTILINGUAL_WORD_PATTERN = NAME_WORD
