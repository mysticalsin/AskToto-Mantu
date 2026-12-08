/**
 * R12: Per-App Surface Classification & Polish Levels.
 *
 * Classifies the frontmost application into a semantic writing surface (`code`, `terminal`, `chat`, `email`,
 * `docs`, `default`), resolves the user's configured polish level (`verbatim`, `clean`, `polished`), and
 * applies deterministic surface-appropriate formatting strictly guarded by `verifyNoInvention` plus
 * preservation of every number, URL, currency, and proper token.
 */
import {
  DEFAULT_POLISH_LEVELS,
  type DictationPolishLevel,
  type DictationPolishLevels
} from '@shared/dictation-options'
import { cleanupDictationText, collapseWhitespace, verifyNoInvention } from './dictation-cleanup'

export type AppSurface = 'code' | 'terminal' | 'chat' | 'email' | 'docs' | 'default'

export interface FrontmostAppInfo {
  readonly bundleId?: string
  readonly processName?: string
  readonly windowTitle?: string
}

export interface SurfacePolishOptions {
  readonly surface: AppSurface
  readonly level: DictationPolishLevel
  readonly emailSignOff?: string
  readonly language?: string
}

const CODE_BUNDLE_OR_PROCESS =
  /\b(?:vscode|code|visual studio code|cursor|xcode|intellij|webstorm|pycharm|goland|rider|clion|phpstorm|rubymine|android studio|zed|windsurf|sublime_text|sublime text|neovim|nvim|vim|emacs|nova)\b|com\.microsoft\.vscode|com\.todesktop\.230313mzl4w4u92|com\.apple\.dt\.xcode|com\.jetbrains\./i

const TERMINAL_BUNDLE_OR_PROCESS =
  /\b(?:terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|powershell|pwsh|windowsterminal|wt|cmd|hyper|tabby|konsole)\b|com\.apple\.terminal|dev\.warp\.|com\.googlecode\.iterm2/i

const CHAT_BUNDLE_OR_PROCESS =
  /\b(?:slack|teams|ms-teams|msteams|discord|whatsapp|telegram|messages|signal|mattermost|element|zulip|webex)\b|com\.tinyspeck\.slackmacgap|com\.microsoft\.teams|com\.hnc\.discord|net\.whatsapp\.whatsapp|com\.apple\.mobilesms/i

const EMAIL_BUNDLE_OR_PROCESS =
  /\b(?:outlook|olk|mail|thunderbird|spark|superhuman|front|airmail|postbox|canary mail|proton mail)\b|com\.microsoft\.outlook|com\.apple\.mail/i

const DOCS_BUNDLE_OR_PROCESS =
  /\b(?:notion|winword|word|obsidian|pages|notes|craft|bear|evernote|onenote|powerpnt|powerpoint|keynote|libreoffice|writer|ulysses|ia writer)\b|notion\.id|com\.microsoft\.word|md\.obsidian|com\.apple\.iwork\.pages|com\.apple\.notes/i

const EMAIL_TITLE_HINT = /\b(?:gmail|outlook(?:\s+web|\s+-)?|proton\s*mail|roundcube|fastmail|inbox\s*-|compose\s*-|mail\s+-)\b/i
const CHAT_TITLE_HINT = /\b(?:slack\s*\||microsoft\s+teams|google\s+chat|discord\s*-|whatsapp)\b/i
const DOCS_TITLE_HINT = /\b(?:google\s+docs|notion\s*-|confluence|coda|dropbox\s+paper|sharepoint)\b/i

export function classifyAppSurface(appInfo: FrontmostAppInfo): AppSurface {
  const idAndProcess = `${appInfo.bundleId ?? ''} ${appInfo.processName ?? ''}`.trim()
  const title = (appInfo.windowTitle ?? '').trim()

  if (idAndProcess) {
    if (TERMINAL_BUNDLE_OR_PROCESS.test(idAndProcess)) return 'terminal'
    if (CODE_BUNDLE_OR_PROCESS.test(idAndProcess)) return 'code'
    if (EMAIL_BUNDLE_OR_PROCESS.test(idAndProcess)) return 'email'
    if (CHAT_BUNDLE_OR_PROCESS.test(idAndProcess)) return 'chat'
    if (DOCS_BUNDLE_OR_PROCESS.test(idAndProcess)) return 'docs'
  }

  // Browser or generic shell window titles
  if (title) {
    if (EMAIL_TITLE_HINT.test(title)) return 'email'
    if (CHAT_TITLE_HINT.test(title)) return 'chat'
    if (DOCS_TITLE_HINT.test(title)) return 'docs'
  }

  return 'default'
}

export function resolvePolishLevel(
  surface: AppSurface,
  polishLevels?: Partial<DictationPolishLevels>
): DictationPolishLevel {
  const levels: DictationPolishLevels = {
    chat: polishLevels?.chat ?? DEFAULT_POLISH_LEVELS.chat,
    email: polishLevels?.email ?? DEFAULT_POLISH_LEVELS.email,
    code: polishLevels?.code ?? DEFAULT_POLISH_LEVELS.code,
    default: polishLevels?.default ?? DEFAULT_POLISH_LEVELS.default
  }
  switch (surface) {
    case 'code':
    case 'terminal':
      return levels.code
    case 'chat':
      return levels.chat
    case 'email':
      return levels.email
    case 'docs':
    case 'default':
    default:
      return levels.default
  }
}

const INVARIANT_TOKENS_RE =
  /(?:https?:\/\/[^\s]+|mailto:[^\s]+|[€$£¥]\s?\d[\d.,]*|\d[\d.,]*\s?(?:EUR|USD|GBP|CHF|CAD|%)\b|\b\d+(?:[.,:/-]\d+)*\b)/giu

function preservesCriticalTokens(original: string, candidate: string): boolean {
  const expected = original.match(INVARIANT_TOKENS_RE) ?? []
  if (expected.length === 0) return true
  const lowered = candidate.toLowerCase()
  return expected.every((tok) => lowered.includes(tok.toLowerCase()))
}

/** Preserve line/paragraph structure while cleaning each paragraph cleanly. */
function cleanParagraphs(text: string, language: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!normalized.includes('\n')) {
    const cleaned = cleanupDictationText(normalized, language)
    return verifyNoInvention(normalized, cleaned) ? cleaned : collapseWhitespace(normalized)
  }
  const paragraphs = normalized.split(/\n{2,}/)
  const out = paragraphs
    .map((para) => {
      const cleaned = cleanupDictationText(para, language)
      return verifyNoInvention(para, cleaned) ? cleaned : collapseWhitespace(para)
    })
    .filter((p) => p.length > 0)
  return out.join('\n\n')
}

const GREETING_LEAD_RE =
  /^((?:hi|hello|hey|dear|bonjour|bonsoir|salut)\s+[\p{L}][\p{L}\p{M}'’\-]*(?:\s+[\p{L}][\p{L}\p{M}'’\-]*)?)(?:,\s*|\s+(?=(?:hope|thank|thanks|please|just|quick|we|i|could|can|let|attached|following|merci|je|nous)\b))(.+)$/iu

function polishEmailStructure(body: string): string {
  let out = body
  // Separate a greeting ("Hi Alex, we shipped..." -> "Hi Alex,\n\nWe shipped...") when followed by a full body.
  const greeting = GREETING_LEAD_RE.exec(out)
  if (greeting) {
    const head = greeting[1].trim()
    const restRaw = greeting[2].trim()
    if (restRaw.length > 0) {
      const rest = /^\p{Ll}/u.test(restRaw) ? restRaw.charAt(0).toUpperCase() + restRaw.slice(1) : restRaw
      out = `${head},\n\n${rest}`
    }
  }
  // Ensure terminal punctuation on polished prose when ending with a word/number (and not a URL).
  if (/[\p{L}\p{N}]$/u.test(out) && !/https?:\/\/[^\s]+$/i.test(out)) {
    out = `${out}.`
  }
  return out
}

function polishGeneralStructure(body: string): string {
  if (/[\p{L}\p{N}]$/u.test(body) && !/https?:\/\/[^\s]+$/i.test(body)) {
    return `${body}.`
  }
  return body
}

export function applySurfacePolish(text: string, options: SurfacePolishOptions): string {
  if (!text || text.trim().length === 0) return text
  const language = options.language ?? 'en'

  if (options.level === 'verbatim') {
    // Minimal safe cleanup: strip invisible marks, collapse duplicate horizontal spaces, preserve casing & symbols.
    return text
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
  }

  const cleaned = cleanParagraphs(text, language)
  if (options.level === 'clean') {
    return verifyNoInvention(text, cleaned) && preservesCriticalTokens(text, cleaned)
      ? cleaned
      : collapseWhitespace(text)
  }

  // 'polished'
  const structured =
    options.surface === 'email' ? polishEmailStructure(cleaned) : polishGeneralStructure(cleaned)

  const safeBody =
    verifyNoInvention(text, structured) && preservesCriticalTokens(text, structured)
      ? structured
      : verifyNoInvention(text, cleaned) && preservesCriticalTokens(text, cleaned)
        ? cleaned
        : collapseWhitespace(text)

  const signOff = options.emailSignOff?.trim() ?? ''
  if (options.surface === 'email' && signOff.length > 0) {
    const normalizedEnd = safeBody.replace(/[.!?\s]+$/u, '').toLowerCase()
    const normalizedSignOff = signOff.replace(/[.!?\s]+$/u, '').toLowerCase()
    if (!normalizedEnd.endsWith(normalizedSignOff)) {
      return `${safeBody}\n\n${signOff}`
    }
  }

  return safeBody
}
