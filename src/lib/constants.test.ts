import { describe, expect, it } from 'vitest';
import {
  JOB_STATUS, LEDGER_REASON, MODEL_ID, GATEWAY_MODEL, BUCKET,
  ROUTE, PAYAPP, CREDIT_COST, DEFAULTS, realtimeJobTopic,
} from './constants';

describe('constants', () => {
  it('mirrors DB CHECK values for job status and ledger reason', () => {
    expect(Object.values(JOB_STATUS)).toEqual(['queued', 'processing', 'done', 'failed']);
    expect(Object.values(LEDGER_REASON)).toEqual([
      'purchase', 'generation_debit', 'refund', 'signup_bonus', 'admin_adjust',
    ]);
  });
  it('maps model ids to gateway ids', () => {
    expect(MODEL_ID.GPT_IMAGE_2).toBe('gpt_image_2');
    expect(GATEWAY_MODEL.gpt_image_2).toBe('openai/gpt-image-2');
    expect(GATEWAY_MODEL.nano_banana_pro).toBe('google/gemini-3-pro-image');
  });
  it('defines private buckets and canonical routes', () => {
    expect(BUCKET.USER_UPLOADS).toBe('user-uploads');
    expect(BUCKET.GENERATED).toBe('generated');
    expect(ROUTE.AUTH_CALLBACK).toBe('/auth/callback');
    expect(ROUTE.PAYAPP_WEBHOOK).toBe('/api/payapp/webhook');
  });
  it('has ko default locale and a free low-quality preview tier', () => {
    expect(DEFAULTS.LOCALE).toBe('ko');
    expect(DEFAULTS.LOCALES).toEqual(['ko', 'en']);
    expect(CREDIT_COST.gpt_image_2.low).toBe(0);
    expect(PAYAPP.FEEDBACK_OK_BODY).toBe('SUCCESS');
    expect(PAYAPP.MIN_PRICE_KRW).toBe(1000);
  });
  it('builds the per-user realtime topic', () => {
    expect(realtimeJobTopic('abc')).toBe('job:abc');
  });
});
