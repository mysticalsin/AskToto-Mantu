/**
 * model-prices.ts: list prices of the model ladder ids, read on the providers' public pages on 2026-12-22 (base
 * tier where a page has several). NVIDIA and Kimi Code publish no per-token price that could be confirmed, so
 * they have no row. operator.ts puts these first in its price table.
 */
export interface ListPrice {
  test: (model: string) => boolean
  inputPerMTok: number
  outputPerMTok: number
  cachedInPerMTok?: number
  family: string
}

/** Google doubles the Gemini 3 Flash list prices from this date, so the row reads the clock. */
const flashFactor = (): number => (Date.now() < Date.UTC(2027, 0, 1) ? 1 : 2)

export const LADDER_PRICES: readonly ListPrice[] = [
  {
    test: (m) => /claude-haiku-5[-.]5/i.test(m),
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cachedInPerMTok: 0.01,
    family: 'Claude Haiku 5.5'
  },
  {
    test: (m) => /claude-sonnet-5[-.]6/i.test(m),
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInPerMTok: 0.1,
    family: 'Claude Sonnet 5.6'
  },
  {
    test: (m) => /gpt-6-luna/i.test(m),
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cachedInPerMTok: 0.01,
    family: 'GPT-6 Luna'
  },
  {
    test: (m) => /gpt-6\.1-terra/i.test(m),
    inputPerMTok: 1,
    outputPerMTok: 5,
    cachedInPerMTok: 0.05,
    family: 'GPT-6.1 Terra'
  },
  {
    test: (m) => /gpt-6\.3-astra/i.test(m),
    inputPerMTok: 8,
    outputPerMTok: 40,
    cachedInPerMTok: 0.4,
    family: 'GPT-6.3 Astra'
  },
  {
    test: (m) => /gemini-3\.5-flash-lite$/i.test(m),
    inputPerMTok: 0.3,
    outputPerMTok: 2.5,
    cachedInPerMTok: 0.03,
    family: 'Gemini 3.5 Flash-Lite'
  },
  {
    test: (m) => /gemini-3\.1-flash-lite$/i.test(m),
    inputPerMTok: 0.25,
    outputPerMTok: 1.5,
    cachedInPerMTok: 0.025,
    family: 'Gemini 3.1 Flash-Lite'
  },
  {
    test: (m) => /gemini-3\.[68]-flash$/i.test(m),
    get inputPerMTok() {
      return 0.75 * flashFactor()
    },
    get outputPerMTok() {
      return 3.75 * flashFactor()
    },
    get cachedInPerMTok() {
      return 0.075 * flashFactor()
    },
    family: 'Gemini 3 Flash'
  },
  // Off-peak; DeepSeek charges double at peak hours.
  {
    test: (m) => /deepseek-flash/i.test(m),
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    cachedInPerMTok: 0.003,
    family: 'DeepSeek Flash'
  },
  { test: (m) => /grok-4\.3/i.test(m), inputPerMTok: 1.25, outputPerMTok: 2.5, family: 'Grok 4.3' },
  { test: (m) => /grok-4\.7/i.test(m), inputPerMTok: 2, outputPerMTok: 6, family: 'Grok 4.7' },
  { test: (m) => /^openai\/gpt-oss-20b/i.test(m), inputPerMTok: 0.17, outputPerMTok: 0.36, family: 'GPT OSS 20B' },
  { test: (m) => /^openai\/gpt-oss-120b/i.test(m), inputPerMTok: 0.33, outputPerMTok: 0.71, family: 'GPT OSS 120B' },
  { test: (m) => /^qwen\/qwen3\.8-27b/i.test(m), inputPerMTok: 0.8, outputPerMTok: 4, family: 'Qwen 3.8 27B' },
  {
    test: (m) => /mistral-small-(latest|2603)/i.test(m),
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    family: 'Mistral Small 4'
  },
  {
    test: (m) => /mistral-large-(4|latest)/i.test(m),
    inputPerMTok: 0.7,
    outputPerMTok: 2.1,
    cachedInPerMTok: 0.07,
    family: 'Mistral Large 4'
  },
  {
    test: (m) => /MiniMax-M3\.1-Flash/i.test(m),
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    cachedInPerMTok: 0.015,
    family: 'MiniMax M3.1 Flash'
  },
  {
    test: (m) => /MiniMax-M3$/i.test(m),
    inputPerMTok: 0.3,
    outputPerMTok: 1.2,
    cachedInPerMTok: 0.06,
    family: 'MiniMax M3'
  },
  {
    test: (m) => /MiniMax-M4$/i.test(m),
    inputPerMTok: 0.8,
    outputPerMTok: 3.1,
    cachedInPerMTok: 0.05,
    family: 'MiniMax M4'
  }
]
