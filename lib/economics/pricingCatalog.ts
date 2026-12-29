export const CREATOR_ECONOMICS_PRICING_VERSION = "creator-video-routing-2026-08-22";
export const CREATOR_ECONOMICS_PRICING_AS_OF = "2026-08-22";

export const CREATOR_PROVIDER_PRICING = {
  openaiText: {
    "gpt-4.1-mini": { inputPer1M: 0.4, cachedInputPer1M: 0.1, outputPer1M: 1.6 },
    "gpt-5-mini": { inputPer1M: 0.25, cachedInputPer1M: 0.025, outputPer1M: 2 },
  },
  openaiImage: {
    "gpt-image-2": { textInputPer1M: 5, cachedTextInputPer1M: 1.25, imageInputPer1M: 8, cachedImageInputPer1M: 2, imageOutputPer1M: 30 },
    "gpt-image-2-2026-04-21": { textInputPer1M: 5, cachedTextInputPer1M: 1.25, imageInputPer1M: 8, cachedImageInputPer1M: 2, imageOutputPer1M: 30 },
  },
  elevenLabs: {
    eleven_multilingual_v2: { per1KCharacters: 0.1 },
    eleven_multilingual_v3: { per1KCharacters: 0.1 },
    eleven_flash_v2: { per1KCharacters: 0.05 },
    eleven_flash_v2_5: { per1KCharacters: 0.05 },
    eleven_turbo_v2: { per1KCharacters: 0.05 },
    eleven_turbo_v2_5: { per1KCharacters: 0.05 },
  },
  runway: {
    gen4_turbo: { perGeneratedSecond: 0.05 },
    "gen4.5": { perGeneratedSecond: 0.12 },
    seedance2: { "720p": 0.36, "1080p": 0.4, "4k": 1.5 },
  },
  veo: {
    "veo-3.1-generate-preview": { "720p": 0.4, "1080p": 0.4, "4k": 0.6 },
    "veo-3.1-fast-generate-preview": { "720p": 0.1, "1080p": 0.12, "4k": 0.3 },
    "veo-3.1-lite-generate-preview": { "720p": 0.05, "1080p": 0.08 },
  },
} as const;

// Standard global Responses rates in thousandths of a dollar per million tokens.
// Existing openai-standard-global-responses-2026-12-12 records retain their original tariff.
export const CREATOR_OPENAI_RESPONSES_PRICE_VERSION = "openai-standard-global-responses-2026-12-12-v2";
export const CREATOR_OPENAI_RESPONSES_PRICE_AS_OF = "2026-12-12";

export const CREATOR_OPENAI_RESPONSES_MODELS = {
  "gpt-4.1-mini-2025-04-14": {
    contextTokens: 1_047_576, outputTokens: 32_768, reasoning: false,
    short: { input: 400, cached: 100, write30m: 400, write12h: 400, output: 1_600 },
  },
  "gpt-6-luna": {
    contextTokens: 1_050_000, outputTokens: 128_000, reasoning: true, longAbove: 272_000,
    short: { input: 100, cached: 10, write30m: 125, write12h: 250, output: 500 },
    long: { input: 200, cached: 20, write30m: 250, write12h: 500, output: 750 },
  },
  "gpt-6.1-sol": {
    contextTokens: 1_050_000, outputTokens: 128_000, reasoning: true, longAbove: 272_000,
    short: { input: 2_000, cached: 100, write30m: 2_500, write12h: 5_000, output: 10_000 },
    long: { input: 4_000, cached: 200, write30m: 5_000, write12h: 10_000, output: 15_000 },
  },
} as const;
