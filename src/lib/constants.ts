// src/lib/constants.ts — canonical. Any string touching the DB or an external
// system is defined here once.

// Job statuses (DB check on generation_jobs.status)
export const JOB_STATUS = { QUEUED: 'queued', PROCESSING: 'processing', DONE: 'done', FAILED: 'failed' } as const;

// Ledger reasons (DB check on credits_ledger.reason)
export const LEDGER_REASON = {
  PURCHASE: 'purchase', GENERATION_DEBIT: 'generation_debit', REFUND: 'refund',
  SIGNUP_BONUS: 'signup_bonus', ADMIN_ADJUST: 'admin_adjust',
} as const;

// Model ids: DB value <-> AI Gateway id
export const MODEL_ID = {
  GPT_IMAGE_2: 'gpt_image_2', NANO_BANANA_PRO: 'nano_banana_pro', NANO_BANANA_FLASH: 'nano_banana_flash',
} as const;
export const GATEWAY_MODEL = {
  gpt_image_2: 'openai/gpt-image-2',
  nano_banana_pro: 'google/gemini-3-pro-image',
  nano_banana_flash: 'google/gemini-3.1-flash-image',
} as const;

// Storage buckets (both PRIVATE)
export const BUCKET = { USER_UPLOADS: 'user-uploads', GENERATED: 'generated' } as const;

// Route paths
export const ROUTE = {
  PAYAPP_WEBHOOK: '/api/payapp/webhook', // PayApp feedback; MUST respond 200 body 'SUCCESS'
  QUEUE_WORKER: '/api/queue/generate',   // Fluid push consumer (guarded by QUEUE_CONSUMER_SECRET)
  AUTH_CALLBACK: '/auth/callback',       // OAuth code exchange
  AUTH_SIGNOUT: '/auth/signout',
} as const;

// PayApp
export const PAYAPP = {
  API_URL: 'https://api.payapp.kr/oapi/apiLoad.html',
  CMD_PAYREQUEST: 'payrequest', CMD_PAYCANCEL: 'paycancel',
  FEEDBACK_OK_BODY: 'SUCCESS', MIN_PRICE_KRW: 1000,
} as const;

// Default credit cost per (model, quality). low = free preview (0).
export const CREDIT_COST: Record<string, Record<string, number>> = {
  gpt_image_2:       { low: 0, medium: 1, high: 3 },
  nano_banana_pro:   { low: 0, medium: 2, high: 4 },
  nano_banana_flash: { low: 0, medium: 1, high: 2 },
};

export const DEFAULTS = {
  LOCALE: 'ko', LOCALES: ['ko', 'en'] as const,
  ASPECT_RATIOS: ['1:1', '4:5'] as const,
  HD_BATCH_COUNT: 12,   // scaled down from 20-40 per M0 latency (75-172s/img)
  PREVIEW_COUNT: 3,     // free watermarked preview images
  SIGNUP_BONUS_CREDITS: 0,
} as const;

// Realtime private channel topic per user
export const realtimeJobTopic = (userId: string) => `job:${userId}`;

// ----- Upload / selfie batch (P1) -----
export const UPLOAD = {
  MIN_SELFIES: 10,
  MAX_SELFIES: 15,
  MAX_FILE_BYTES: 15 * 1024 * 1024, // 15 MB per selfie
  ALLOWED_CONTENT_TYPES: ['image/jpeg', 'image/png', 'image/webp'] as const,
  SIGNED_URL_DOWNLOAD_TTL_SEC: 60 * 10, // 10 minutes
} as const;

// ----- Selfie quality thresholds (P1; src/lib/quality-check.ts) -----
export const QUALITY = {
  REQUIRED_FACE_COUNT: 1,
  MIN_BRIGHTNESS: 0.2,   // mean relative luminance 0..1; below = low-light
  MAX_BRIGHTNESS: 0.94,  // above = blown-out / overexposed
  MIN_FRONTAL_SCORE: 0.6, // 0..1; below = non-frontal / turned head
} as const;

// Rejection reason codes surfaced to the UI (map to i18n keys under `upload.reject.*`).
export const QUALITY_REJECTION = {
  NO_FACE: 'no_face',
  MULTI_FACE: 'multi_face',
  LOW_LIGHT: 'low_light',
  OVEREXPOSED: 'overexposed',
  NOT_FRONTAL: 'not_frontal',
  UNSUPPORTED: 'unsupported_browser',
} as const;

// File-level extension mapping for allowed content types.
export const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
