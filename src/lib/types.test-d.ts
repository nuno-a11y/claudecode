import type {
  Profile, StylePreset, GenerationJob, Order,
  PaymentProvider, CheckoutRequest, GenerateBatchInput,
  JobStatus, ModelId, Quality, AspectRatio, OrderStatus,
} from './types';

// Row shapes are camelCase and non-optional where the DB column is NOT NULL.
const profile: Profile = {
  id: 'u1', displayName: null, avatarUrl: null,
  locale: 'ko', creditBalance: 0, createdAt: '2026-07-03T00:00:00Z',
};
void profile;

const job: GenerationJob = {
  id: 'j1', userId: 'u1', status: 'queued' satisfies JobStatus,
  model: 'gpt_image_2' satisfies ModelId, quality: 'medium' satisfies Quality,
  stylePresetId: null, aspectRatio: '1:1' satisfies AspectRatio, imageCount: 1,
  sourceObjectPaths: [], outputObjectPaths: [], creditsCost: 1,
  isPreview: false, error: null,
  createdAt: '', startedAt: null, completedAt: null,
};
void job;

const order: Order = {
  id: 'o1', userId: 'u1', provider: 'payapp', providerPaymentId: 'm1',
  amountMinor: 1000, currency: 'KRW', creditsGranted: 1,
  status: 'pending' satisfies OrderStatus, rawPayload: null, createdAt: '',
};
void order;

const preset: StylePreset = {
  id: 'p1', slug: 'sns', nameKo: '트렌디', nameEn: null, intent: 'trendy',
  promptTemplate: 't', previewUrl: null, defaultModel: 'gpt_image_2',
  creditsCost: 1, isActive: true, sortOrder: 0,
};
void preset;

const checkout: CheckoutRequest = {
  userId: 'u1', orderId: 'o1', goodName: 'pack', amountMinor: 1000, creditsGranted: 1,
};
void checkout;

// PaymentProvider is a structural interface the PayApp adapter (P3) must satisfy.
const provider: PaymentProvider = {
  id: 'payapp',
  async createCheckout() { return { payUrl: '', providerPaymentId: '' }; },
  async verifyFeedback() {
    return { ok: true, orderId: '', providerPaymentId: '', amountMinor: 0, status: 'paid' };
  },
  async refund() { return { ok: true, refundedMinor: 0 }; },
};
void provider;

const batch: GenerateBatchInput = {
  jobId: 'j1', userId: 'u1', model: 'gpt_image_2', quality: 'low',
  aspectRatio: '4:5', imageCount: 3, sourceObjectPaths: ['user-uploads/u1/a.jpg'],
  promptTemplate: 't', isPreview: true,
};
void batch;
