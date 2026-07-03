// src/lib/types.ts — canonical shared types. Plans import, never redefine.

// ----- Enums / unions (mirror DB CHECK constraints and naming constants) -----
export type JobStatus     = 'queued' | 'processing' | 'done' | 'failed';
export type LedgerReason  = 'purchase' | 'generation_debit' | 'refund' | 'signup_bonus' | 'admin_adjust';
export type ModelId       = 'gpt_image_2' | 'nano_banana_pro' | 'nano_banana_flash';
export type Quality       = 'low' | 'medium' | 'high';
export type AspectRatio   = '1:1' | '4:5';
export type OrderStatus   = 'pending' | 'paid' | 'failed' | 'refunded';
export type PaymentProviderId = 'payapp' | 'portone';

// ----- Row shapes (camelCase views of DB rows) -----
export interface Profile {
  id: string; displayName: string | null; avatarUrl: string | null;
  locale: string; creditBalance: number; createdAt: string;
}

export interface StylePreset {
  id: string; slug: string; nameKo: string; nameEn: string | null;
  intent: string | null; promptTemplate: string; previewUrl: string | null;
  defaultModel: ModelId; creditsCost: number; isActive: boolean; sortOrder: number;
}

export interface GenerationJob {
  id: string; userId: string; status: JobStatus; model: ModelId; quality: Quality;
  stylePresetId: string | null; aspectRatio: AspectRatio | null; imageCount: number;
  sourceObjectPaths: string[]; outputObjectPaths: string[]; creditsCost: number;
  isPreview: boolean; error: string | null;
  createdAt: string; startedAt: string | null; completedAt: string | null;
}

export interface Order {
  id: string; userId: string; provider: PaymentProviderId; providerPaymentId: string;
  amountMinor: number; currency: string; creditsGranted: number; status: OrderStatus;
  rawPayload: unknown; createdAt: string;
}

// ----- Payment provider abstraction (adapter; PayApp first, P3) -----
export interface CheckoutRequest {
  userId: string; orderId: string; /* our order id -> PayApp var1 */
  goodName: string; amountMinor: number; /* KRW, >= 1000 */ creditsGranted: number;
}
export interface CheckoutResult { payUrl: string; providerPaymentId: string; /* mul_no */ }
export interface FeedbackResult {
  ok: boolean; /* signature + pay_state + price all valid */
  orderId: string; /* from var1 */ providerPaymentId: string; /* mul_no */
  amountMinor: number; status: OrderStatus; /* 'paid' | 'failed' */
}
export interface RefundResult { ok: boolean; refundedMinor: number; }
export interface PaymentProvider {
  readonly id: PaymentProviderId;
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>;
  /** Parse + verify a raw form-encoded feedback webhook body, server-side. */
  verifyFeedback(rawForm: Record<string, string>): Promise<FeedbackResult>;
  refund(providerPaymentId: string, amountMinor: number): Promise<RefundResult>;
}

// ----- Generation service I/O (impl in src/lib/generation.ts, P2) -----
export interface GenerateBatchInput {
  jobId: string; userId: string; model: ModelId; quality: Quality;
  aspectRatio: AspectRatio; imageCount: number;
  sourceObjectPaths: string[]; /* selfies in user-uploads/{uid}/ */
  promptTemplate: string; isPreview: boolean;
}
export interface GenerateBatchResult {
  outputObjectPaths: string[]; /* in generated/{uid}/ */
  status: Extract<JobStatus, 'done' | 'failed'>; error?: string;
}
