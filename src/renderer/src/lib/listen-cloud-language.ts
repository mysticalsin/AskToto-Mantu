import {
  resolveNova3LanguageQueryPinned,
  resolveSonioxLanguageConfigPinned,
  type Nova3LanguageQuery,
  type SonioxLanguageConfig
} from '@shared/cloud-stt-language'

/**
 * Build Nova-3 / Soniox language opts for a Listen cloud STT session from Settings.asrLanguage.
 * Used by session authorize / URL builders; Keep in sync with start()/setLanguage refs.
 */
export function cloudSttLanguageForListen(
  asrLanguage: string | undefined | null,
  pinnedLang?: string | null
): {
  asrLanguage: string
  pinnedLang: string | null
  nova: Nova3LanguageQuery
  soniox: SonioxLanguageConfig
} {
  const lang = (asrLanguage ?? 'auto').trim() || 'auto'
  const pin = (pinnedLang ?? '').trim() || null
  return {
    asrLanguage: lang,
    pinnedLang: pin,
    nova: resolveNova3LanguageQueryPinned(lang, pin),
    soniox: resolveSonioxLanguageConfigPinned(lang, pin)
  }
}
