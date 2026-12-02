// OpenRouter model selection shared by chat (/api/ai) and vision OCR.
//
// Default checked 2026-12-02:
//   OpenRouter GET https://openrouter.ai/api/v1/models
//     google/gemini-4-neon  created 2026-11-18  tools + image input  not a preview id
//   Google model page https://ai.google.dev/gemini-api/docs/models/gemini-4-neon
//     stable model code gemini-4-neon  function calling  image input
// Fallback stays on the previous default, x-ai/grok-4.6.

export const DEFAULT_MODEL = 'google/gemini-4-neon';
export const DEFAULT_VISION_MODEL = 'google/gemini-4-neon';
export const DEFAULT_FALLBACK_MODEL = 'x-ai/grok-4.6';

function envModel(name, fallback) {
  const raw = process.env[name];
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed || fallback;
}

export function textModel() {
  return envModel('OPENROUTER_MODEL', DEFAULT_MODEL);
}

export function visionModel() {
  return envModel('OPENROUTER_VISION_MODEL', DEFAULT_VISION_MODEL);
}

// Unset → x-ai/grok-4.6. "off" or "none" sends no fallback list.
export function fallbackModel() {
  const raw = process.env.OPENROUTER_FALLBACK_MODEL;
  if (typeof raw !== 'string' || raw.trim() === '') return DEFAULT_FALLBACK_MODEL;
  return raw.trim();
}

export function modelRoute(primary) {
  const model = String(primary || '').trim();
  const fallback = fallbackModel();
  const disabled = /^(off|none)$/i.test(fallback);
  const route = { model };
  if (!disabled && fallback && fallback !== model) {
    // `model` is tried first. Each id in `models` is tried, in order, when
    // that attempt errors (downtime, rate limit, moderation, context length).
    // https://openrouter.ai/docs/guides/routing/model-fallbacks
    route.models = [fallback];
  }
  return route;
}
