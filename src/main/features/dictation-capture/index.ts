/** Public surface of standalone dictation capture. Other modules reach it only through this file. */
export { createFreshTermSource, type DictationVocabularyEntry } from './term-source'
export { createDictationRefiner } from './refine'
export { createStandaloneDictationCapture, standaloneTurnUsesParakeet } from './standalone-wiring'
export { createDictationRescue } from './rescue'
export { shareCaptureHost, type SharedCapture } from './capture-share'
