/**
 * ask-difficulty.ts: did the person ask for depth? That is the only thing read from the words.
 *
 * Every other question starts on the cheapest model, which hands it over itself when it is not up to it
 * (step-up-signal.ts): word lists could not tell a hard question from an everyday one.
 */
// Written without accents and with single spaces, because the text is folded first. "take your time" or
// "thorough" in passing is not a wish for depth, and "in depth" counts only after a verb that asks for it.
const WISH =
  /\b(?:(?<!\b(?:i|we|they) )think (?:harder|hard(?! work)|carefully|deeply|deeper|(?:it|this) through|step[- ]by[- ]step)|go deep(?:er)?|(?:explain|analy[sz]e|answer|review|look|dig|cover)\b[^.?!]{0,60}\bin depth|reflechi(?:s|ssez|r)?(?:-y)? (?:bien|a fond|en profondeur|etape par etape)|(?:explique[rz]?|analyse[rz]?|reponds|repondez|creuse[rz]?|va|vas|allez)\b[^.?!]{0,60}\ben profondeur)\b/

export function wantsDepth(text: string): boolean {
  // Injected meeting or screen context and pasted code are not the person talking.
  const own = (text || '').replace(/"""[\s\S]*?"""|```[\s\S]*?```/g, ' ')
  return WISH.test(own.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' '))
}
